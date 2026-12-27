package desktop

import (
	"amber/internal/projectfs"
	"amber/internal/sharefs"
	"amber/internal/transferfs"
	"bufio"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"time"
)

// The standalone app may opt into a local release tree. It never needs to
// look up an Agent or use its listener. Only versioned APKs are visible.
func releaseRoot(configDir string) string {
	if data, err := os.ReadFile(filepath.Join(configDir, "dist.path")); err == nil {
		path := strings.TrimSuffix(string(data), "\n")
		if filepath.IsAbs(path) && filepath.Base(path) == "dist" {
			return path
		}
		return ""
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(filepath.Dir(exe))
		if filepath.Base(dir) == "dist" {
			return dir
		}
	}
	return ""
}

func fileError(w http.ResponseWriter, err error) {
	status := http.StatusNotFound
	switch {
	case errors.Is(err, projectfs.ErrOutside), errors.Is(err, projectfs.ErrTarget):
		status = 403
	case errors.Is(err, projectfs.ErrExpired):
		status = 410
	case errors.Is(err, transferfs.ErrName):
		status = 400
	case errors.Is(err, transferfs.ErrReadOnly):
		status = 403
	case errors.Is(err, transferfs.ErrExists):
		status = 409
	}
	http.Error(w, err.Error(), status)
}

// Only a same-origin POST can bind a permitted project. Subsequent file
// URLs carry an opaque handle and a relative path, never an arbitrary root.
func (s *server) bindProject(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", 405)
		return
	}
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); kind != "application/json" {
		http.Error(w, "需要 JSON 请求", 415)
		return
	}
	var choice struct {
		Path        string `json:"path"`
		List        bool   `json:"list"`
		Screenshots bool   `json:"screenshots"`
		Hidden      bool   `json:"hidden"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	dec.DisallowUnknownFields()
	if dec.Decode(&choice) != nil || dec.Decode(&struct{}{}) != io.EOF || choice.Path == "" {
		http.Error(w, "请选择工作区目录", 400)
		return
	}
	scope, err := s.projects.Bind(choice.Path)
	if err != nil {
		fileError(w, err)
		return
	}
	// Return the initial listing in the same round trip. A screenshot
	// paste can bind its own folder without enumerating any files.
	result := struct {
		projectfs.Scope
		Files []transferfs.File `json:"files"`
	}{Scope: scope}
	if choice.List {
		folder := ""
		if choice.Screenshots {
			folder = projectfs.Screenshots
		}
		dir, err := s.projects.Open(scope.Token, folder, false, "")
		if errors.Is(err, projectfs.ErrNoImages) {
			result.Files = []transferfs.File{}
		} else if err != nil {
			fileError(w, err)
			return
		} else {
			defer dir.Close()
			if !choice.Hidden {
				visible := dir.Visible
				dir.Visible = func(name string, folder bool) bool {
					return !strings.HasPrefix(name, ".") && visible(name, folder)
				}
			}
			result.Files, err = dir.List()
			if err != nil {
				fileError(w, err)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

func (s *server) files(w http.ResponseWriter, r *http.Request) {
	download := r.URL.Path == "/download" || r.URL.Path == "/pdf"
	if download {
		// A browser download navigation or Range retry may omit Origin.
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "GET only", 405)
			return
		}
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
			http.Error(w, "invalid site", 403)
			return
		}
	} else if r.Method != "POST" {
		http.Error(w, "POST only", 405)
		return
	}
	if origin := r.Header.Get("Origin"); (!download || origin != "") && origin != s.origin(r.Host) {
		http.Error(w, "invalid origin", 403)
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(q["review"]) > 1 || len(q["folder"]) > 1 || len(q["name"]) > 1 || len(q["project"]) > 1 || (q.Has("project") && q.Get("project") == "") {
		fileError(w, transferfs.ErrName)
		return
	}
	var dir *transferfs.Dir
	write := r.URL.Path == "/upload"
	mode := r.Header.Get("X-Amber-Upload")
	review := q.Get("review")
	if review != "" {
		if !download || q.Get("project") == "" || (review != "file" && review != "eda") {
			fileError(w, transferfs.ErrName)
			return
		}
		dir, err = s.projects.Review(q.Get("project"), q.Get("folder"))
	} else if token := q.Get("project"); token != "" {
		dir, err = s.projects.Open(token, q.Get("folder"), write, mode)
	} else if mode != "" {
		err = projectfs.ErrTarget
	} else {
		dir, err = sharefs.Open(s.share, s.apps, q.Get("folder"), write)
	}
	if err != nil {
		fileError(w, err)
		return
	}
	defer dir.Close()
	name := q.Get("name")
	if review == "eda" {
		reviewEDA(w, r, dir, name)
		return
	}
	switch r.URL.Path {
	case "/files":
		entries, err := dir.List()
		if err != nil {
			fileError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(struct {
			Path     string
			ReadOnly bool
			Files    []transferfs.File
		}{dir.Path, dir.ReadOnly, entries})
	case "/upload":
		upload(w, r, dir, name)
	case "/download", "/pdf":
		downloadFile(w, r, dir, name)
	}
}

func upload(w http.ResponseWriter, r *http.Request, dir *transferfs.Dir, name string) {
	if r.ContentLength > transferfs.MaxUpload {
		http.Error(w, "文件超过 512 MiB", 413)
		return
	}
	ctrl := http.NewResponseController(w)
	ctrl.SetReadDeadline(time.Now().Add(30 * time.Minute))
	var body io.Reader = http.MaxBytesReader(w, r.Body, transferfs.MaxUpload)
	if r.Header.Get("X-Amber-Upload") == "screenshot" {
		// Do not let a clipboard filename, terminal output or the file
		// panel choose a path in the private screenshot folder.
		stream := bufio.NewReader(body)
		first, _ := stream.Peek(512)
		ext := map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}[http.DetectContentType(first)]
		if ext == "" {
			http.Error(w, "仅支持 PNG、JPEG、GIF 或 WebP 截图", 415)
			return
		}
		name = "screenshot-" + time.Now().Format("20060102-150405") + "-" + rand.Text()[:12] + "." + ext
		body = stream
	}
	f, err := dir.CreateUpload(name)
	if err != nil {
		fileError(w, err)
		return
	}
	defer f.Cleanup()
	n, err := io.Copy(f, body)
	if err != nil || (r.ContentLength >= 0 && n != r.ContentLength) || r.Context().Err() != nil {
		http.Error(w, "上传未完成，请检查连接与大小", 400)
		return
	}
	// A long upload must not publish after the chosen directory moved.
	if r.URL.Query().Has("project") {
		here, a := dir.Stat(".")
		named, b := os.Lstat(dir.Path)
		if a != nil || b != nil || !os.SameFile(here, named) {
			fileError(w, projectfs.ErrExpired)
			return
		}
	}
	path, err := f.Publish()
	if err != nil {
		fileError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"path": path})
}

func downloadFile(w http.ResponseWriter, r *http.Request, dir *transferfs.Dir, name string) {
	f, fi, err := dir.Read(name)
	if err != nil {
		fileError(w, err)
		return
	}
	defer f.Close()
	h := w.Header()
	disposition, typ := "attachment", "application/octet-stream"
	if r.URL.Path == "/pdf" {
		var prefix [5]byte
		if !strings.EqualFold(filepath.Ext(name), ".pdf") {
			http.Error(w, "仅支持 PDF", 415)
			return
		}
		if _, err = f.ReadAt(prefix[:], 0); err != nil || string(prefix[:]) != "%PDF-" {
			http.Error(w, "PDF 格式无效", 415)
			return
		}
		disposition, typ = "inline", "application/pdf"
		h.Set("Content-Security-Policy", "default-src 'none'; object-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	}
	h.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": name}))
	h.Set("Content-Type", typ)
	// Allow resuming only the same revision. ServeContent handles HEAD,
	// If-Range and byte ranges without buffering the entire file.
	if index, ok := fileIdentity(f, fi); ok {
		h.Set("ETag", fmt.Sprintf(`"%x-%x-%x"`, index, fi.ModTime().UnixNano(), fi.Size()))
	}
	http.ServeContent(w, r, name, fi.ModTime(), f)
}
