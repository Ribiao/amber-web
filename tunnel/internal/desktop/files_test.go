package desktop

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func fileFixture(t *testing.T) *server {
	t.Helper()
	dir := t.TempDir()
	s := &server{host: "100.64.0.1:7823", share: filepath.Join(dir, "Amber"), apps: filepath.Join(dir, "dist"), allow: func(ip string) bool { return ip == "100.64.0.2" }}
	for _, p := range []string{s.share + "/文档", s.apps + "/0.9.0", s.apps + "/0.17.5", s.apps + "/0.17.5/updates"} {
		if err := os.MkdirAll(p, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, value := range map[string]string{
		s.share + "/README.md":                      "# Amber\n<script>alert(1)</script>",
		s.share + "/.secret":                        "hidden",
		s.share + "/季度小结.pdf":                       "%PDF-1.7\n",
		s.share + "/文档/测试 & #1.txt":                 "0123456789",
		s.apps + "/0.17.5/Amber-0.17.5.apk":         "release",
		s.apps + "/0.17.5/updates/Amber-0.17.5.apk": "debug",
		s.apps + "/0.17.5/RELEASE.md":               "notes",
	} {
		if err := os.WriteFile(name, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for name, dest := range map[string]string{"symlink": s.apps, "leak": s.share + "/.secret"} {
		if err := os.Symlink(dest, filepath.Join(s.share, name)); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func TestStandaloneFiles(t *testing.T) {
	s := fileFixture(t)
	origin := "http://" + s.host
	send := func(method, path, body string, h map[string]string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		r.RemoteAddr = "100.64.0.2:1234"
		if method == "POST" {
			r.Header.Set("Origin", origin)
		}
		for k, v := range h {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w
	}
	send("GET", "/files", "", nil, 405)
	send("POST", "/files", "", map[string]string{"Origin": "http://other"}, 403)
	send("POST", "/files?folder=symlink", "", nil, 404)
	send("POST", "/files?folder=..", "", nil, 400)
	send("POST", "/files?folder=%2Fetc", "", nil, 400)
	send("POST", "/files?folder=a%2F%2Fb", "", nil, 400)
	send("POST", "/upload?folder=symlink&name=x", "a", nil, 404)
	send("POST", "/upload?folder=文档&name=..%2Fx", "x", nil, 400)
	send("POST", "/upload?folder=文档&name=a", "a", nil, 200)
	send("POST", "/upload?folder=文档&name=a", "b", nil, 409)
	send("GET", "/download?name=leak", "", nil, 404)
	send("GET", "/download?name=.secret", "", nil, 400)
	send("GET", "/download?name=README.md", "", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403)
	send("GET", "/download?name=README.md", "", map[string]string{"Origin": "http://other"}, 403)
	send("GET", "/pdf?name=README.md", "", nil, 415)
	w := send("GET", "/pdf?name=季度小结.pdf", "", nil, 200)
	if w.Header().Get("Content-Type") != "application/pdf" {
		t.Fatal(w.Header())
	}
	w = send("POST", "/files", "", nil, 200)
	for _, hidden := range []string{"symlink", "leak", ".secret", ".upload-"} {
		if strings.Contains(w.Body.String(), hidden) {
			t.Fatal("exposed", hidden)
		}
	}
	if !strings.Contains(w.Body.String(), "Amber 安装包") {
		t.Fatal(w.Body.String())
	}
	dir := "?folder=" + url.QueryEscape("Amber 安装包/0.17.5")
	w = send("POST", "/files"+dir, "", nil, 200)
	var listing struct {
		ReadOnly bool
		Files    []struct{ Name string }
	}
	if json.Unmarshal(w.Body.Bytes(), &listing) != nil || !listing.ReadOnly || len(listing.Files) != 1 || listing.Files[0].Name != "Amber-0.17.5.apk" {
		t.Fatal(w.Body.String())
	}
	send("POST", "/upload"+dir+"&name=a.apk", "x", nil, 403)
	send("GET", "/download"+dir+"&name=RELEASE.md", "", nil, 400)
	send("GET", "/download"+dir+"&name=Amber-0.17.5.apk", "", nil, 200)
	send("GET", "/download"+dir+"%2Fupdates&name=Amber-0.17.5.apk", "", nil, 403)
	path := "/download?folder=文档&name=" + url.QueryEscape("测试 & #1.txt")
	w = send("HEAD", path, "", nil, 200)
	etag := w.Header().Get("ETag")
	if etag == "" || w.Body.Len() != 0 || w.Header().Get("Accept-Ranges") != "bytes" || w.Header().Get("Content-Length") != "10" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal(w.Header())
	}
	w = send("GET", path, "", map[string]string{"Range": "bytes=3-6", "If-Range": etag}, 206)
	if !bytes.Equal(w.Body.Bytes(), []byte("3456")) || w.Header().Get("Content-Range") != "bytes 3-6/10" {
		t.Fatal(w.Body, w.Header())
	}
	send("GET", path, "", map[string]string{"Range": "bytes=99-"}, 416)
	send("GET", path, "", map[string]string{"Range": "bytes=1-", "If-Range": `"different"`}, 200)
}

// Run via AMBER_BROWSER_TEST=1 with Playwright available to Node. The server
// binds a random loopback port. Its only HC peer is the test binary.
func TestFileBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("opt-in browser test")
	}
	s := fileFixture(t)
	core, _ := fixture(t)
	s.bin = core.bin
	s.allow = func(ip string) bool { return ip == "127.0.0.1" }
	srv := httptest.NewUnstartedServer(s)
	s.host = srv.Listener.Addr().String()
	srv.Start()
	defer srv.Close()
	defer func() { s.control.mu.Lock(); defer s.control.mu.Unlock(); s.control.release() }()
	cmd := exec.Command("node", "../../../web-terminal/files-check.cjs", srv.URL, s.share)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %s", err, out)
	} else {
		fmt.Print(string(out))
	}
}

func TestFileReleaseConfiguration(t *testing.T) {
	cfg := t.TempDir()
	dist := filepath.Join(cfg, "dist")
	pointer := filepath.Join(cfg, "dist.path")
	if err := os.WriteFile(pointer, []byte("../dist\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if releaseRoot(cfg) != "" {
		t.Fatal("relative release directory")
	}
	if err := os.WriteFile(pointer, []byte(dist+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if releaseRoot(cfg) != dist {
		t.Fatal("standalone release path")
	}
}

func TestInterruptedWebUpload(t *testing.T) {
	s := fileFixture(t)
	origin := "http://" + s.host
	r := httptest.NewRequest("POST", origin+"/upload?name=partial", strings.NewReader("incomplete"))
	r.Header.Set("Origin", origin)
	r.RemoteAddr = "100.64.0.2:1234"
	r.ContentLength = 500
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 400 {
		t.Fatal(w.Code)
	}
	entries, err := os.ReadDir(s.share)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".upload-") || entry.Name() == "partial" {
			t.Fatal("published incomplete upload")
		}
	}
}
