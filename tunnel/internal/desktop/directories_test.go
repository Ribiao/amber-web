package desktop

import (
	"amber/internal/workspacefs"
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

func dirFixture(t *testing.T) *server {
	t.Helper()
	s := fileFixture(t)
	root, err := filepath.EvalSymlinks(filepath.Dir(s.share))
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "home")
	for _, p := range []string{"Projects/Explorer", "Projects/.private", "Projects/.ssh", "Projects/测试 #2", "Downloads"} {
		if err := os.MkdirAll(filepath.Join(home, p), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(home, "Projects/note.txt"), []byte("project data"), 0600); err != nil {
		t.Fatal(err)
	}
	s.folders = workspacefs.Browser{Home: home, Root: root}
	return s
}

func TestWorkspaceDirectoryAPI(t *testing.T) {
	s := dirFixture(t)
	origin := "http://" + s.host
	const path = "/workspace/directories"
	const create = `{"op":"create","path":"~/Projects","name":"新项目"}`
	send := func(method, route, peer, from, kind, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, origin+route, strings.NewReader(body))
		r.RemoteAddr = peer + ":12345"
		r.Header.Set("Content-Type", kind)
		r.Header.Set("Origin", from)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(body, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const peer = "100.64.0.2"
	const media = "application/json"
	send("POST", path, "100.64.0.3", origin, media, create, 403)
	send("POST", path, peer, "", media, create, 403)
	send("POST", path, peer, "http://other", media, create, 403)
	send("GET", path, peer, origin, media, create, 405)
	send("POST", path, peer, origin, "text/plain", create, 415)
	call := func(body string, code int) string { return send("POST", path, peer, origin, media, body, code) }
	for _, bad := range []string{create + "{}", "", `{"op":"delete"}`, `{"op":"list","fields":"files"}`, strings.Repeat(" ", 16385) + create} {
		call(bad, 400)
	}
	call(`{"op":"list","path":"~/Projects/.ssh","hidden":true}`, 200)
	call(`{"op":"create","path":"~/Projects","name":"dir/folder"}`, 400)
	call(`{"op":"check","path":"~/missing"}`, 404)
	data := call(`{"op":"list","path":"~/Projects"}`, 200)
	if strings.Contains(data, "note.txt") || strings.Contains(data, ".ssh") || !strings.Contains(data, "Explorer") {
		t.Fatal(data)
	}
	var result workspacefs.Listing
	if json.Unmarshal([]byte(call(create, 201)), &result) != nil || result.Path != filepath.Join(s.folders.Home, "Projects/新项目") {
		t.Fatal(result)
	}
	call(create, 409)
	call(`{"op":"check","path":"~/Projects/新项目"}`, 200)
	// Selecting a workspace must never grant access to its files via /download or /upload.
	query := "?folder=" + url.QueryEscape(filepath.Join(s.folders.Home, "Projects")) + "&name=note.txt"
	send("GET", "/download"+query, peer, origin, "", "", 400)
	send("POST", "/upload"+query, peer, origin, "application/octet-stream", "not written", 400)
	if data, err := os.ReadFile(filepath.Join(s.folders.Home, "Projects/note.txt")); err != nil || string(data) != "project data" {
		t.Fatal(err)
	}
}

func TestWorkspacePickerBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("opt-in browser test")
	}
	s := dirFixture(t)
	s.allow = func(ip string) bool { return ip == "127.0.0.1" }
	srv := httptest.NewUnstartedServer(s)
	s.host = srv.Listener.Addr().String()
	srv.Start()
	defer srv.Close()
	cmd := exec.Command("node", "../../../web-terminal/folders-check.cjs", srv.URL, s.folders.Home)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %s", err, out)
	} else {
		fmt.Print(string(out))
	}
}
