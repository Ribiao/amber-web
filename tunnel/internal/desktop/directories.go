package desktop

import (
	"amber/internal/workspacefs"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"os"
	"syscall"
)

type folderRequest struct {
	Op     string `json:"op"`
	Path   string `json:"path"`
	Name   string `json:"name"`
	Hidden bool   `json:"hidden"`
}

func (s *server) workspaceDirectories(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", 405)
		return
	}
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); kind != "application/json" {
		http.Error(w, "需要 JSON 请求", 415)
		return
	}
	var req folderRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "目录请求格式错误", 400)
		return
	}
	var result workspacefs.Listing
	var err error
	switch req.Op {
	case "list":
		result, err = s.folders.List(r.Context(), req.Path, req.Hidden)
	case "create":
		result, err = s.folders.Create(r.Context(), req.Path, req.Name)
	case "check":
		result, err = s.folders.Check(req.Path)
	default:
		http.Error(w, "未知目录操作", 400)
		return
	}
	if err != nil {
		switch {
		case errors.Is(err, os.ErrInvalid), errors.Is(err, syscall.EINVAL), errors.Is(err, syscall.ENAMETOOLONG):
			http.Error(w, "路径或名称无效。新文件夹只需填写一级名称。", 400)
		case errors.Is(err, os.ErrExist):
			http.Error(w, "已有同名文件或文件夹，请换个名字。", 409)
		case errors.Is(err, os.ErrPermission), errors.Is(err, syscall.EROFS):
			http.Error(w, "当前账号没有此操作的权限，或目录只读。", 403)
		default:
			http.Error(w, "目录不可用，请检查路径或链接目标。", 404)
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if req.Op == "create" {
		w.WriteHeader(http.StatusCreated)
	}
	json.NewEncoder(w).Encode(result)
}
