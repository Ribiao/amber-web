package desktop

import (
	"amber/internal/projectfs"
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func projectFixture(t *testing.T) *server {
	t.Helper()
	s := dirFixture(t)
	s.projects = projectfs.New(s.folders)
	for _, path := range []string{"home/Projects/Alpha/Notes", "home/Projects/Beta/Notes", "home/Projects/空白 项目", "Volumes/Example Disk", "home/Downloads"} {
		if err := os.MkdirAll(filepath.Join(s.folders.Root, path), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, content := range map[string]string{
		"home/Projects/Alpha/README.md":      "# Alpha",
		"home/Projects/Alpha/.editorconfig":  "root = true",
		"home/Projects/Alpha/Notes/data.txt": "keep this",
		"home/Projects/Beta/README.md":       "# Beta",
		"home/Projects/空白 项目/计划.txt":         "hello",
		"Volumes/Example Disk/外接盘.txt":       "disk",
	} {
		if err := os.WriteFile(filepath.Join(s.folders.Root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for name, target := range map[string]string{"Docs": "Notes", "Linked.md": "../Beta/README.md"} {
		if err := os.Symlink(target, filepath.Join(s.folders.Home, "Projects/Alpha", name)); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func TestProjectFiles(t *testing.T) {
	s := projectFixture(t)
	base := "http://" + s.host
	send := func(method, path string, body io.Reader, mode string, status int, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, base+path, body)
		r.RemoteAddr = "100.64.0.2:12345"
		r.Header.Set("Origin", base)
		if mode != "" {
			r.Header.Set("X-Amber-Upload", mode)
		}
		if path == "/workspace/files" {
			r.Header.Set("Content-Type", "application/json")
		}
		for i := 0; i < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, expected %d %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	bind := func(path string, hidden bool) projectfs.Scope {
		t.Helper()
		data, _ := json.Marshal(map[string]any{"path": path, "list": true, "hidden": hidden})
		w := send("POST", "/workspace/files", bytes.NewReader(data), "", 200)
		var scope projectfs.Scope
		if err := json.Unmarshal(w.Body.Bytes(), &scope); err != nil || scope.Token == "" {
			t.Fatalf("invalid scope: %s", w.Body.String())
		}
		if path == "~/Projects/Alpha" && strings.Contains(w.Body.String(), ".editorconfig") != hidden {
			t.Fatal(w.Body.String())
		}
		return scope
	}
	send("POST", "/workspace/files", strings.NewReader(`{"path":"~"}`), "", 403, "Origin", "http://outside")
	send("POST", "/workspace/files", strings.NewReader(`{"path":"~","unknown":true}`), "", 400)
	send("POST", "/workspace/files", strings.NewReader(`{"path":"/"}`), "", 403)
	send("POST", "/workspace/files", strings.NewReader(`{"path":"~/Projects/../Downloads"}`), "", 403)
	a := bind("~/Projects/Alpha", false)
	b := bind("~/Projects/Beta", false)
	// A developer build larger than the legacy share limit stays visible.
	big := filepath.Join(a.Path, "artifact.bin")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.WriteAt([]byte("end"), 513<<20); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	listing := send("POST", "/workspace/files", strings.NewReader(`{"path":"~/Projects/Alpha","list":true}`), "", 200)
	if !strings.Contains(listing.Body.String(), "artifact.bin") {
		t.Fatal("large artifact absent")
	}
	if tail := send("GET", "/download"+"?project="+a.Token+"&name=artifact.bin", nil, "", 206, "Range", "bytes=-3"); tail.Body.String() != "end" {
		t.Fatal("large range read")
	}
	if a.Token == b.Token || a.Token != bind("~/Projects/Alpha", true).Token {
		t.Fatal("directory identities")
	}
	if a.Path != filepath.Join(s.folders.Home, "Projects/Alpha") || a.Parent != filepath.Join(s.folders.Home, "Projects") || a.Crumbs[len(a.Crumbs)-1].Path != a.Path {
		t.Fatal(a)
	}
	if bind("@volumes", false).Path != filepath.Join(s.folders.Root, "Volumes") || bind(s.folders.Root, false).Parent != "" {
		t.Fatal("volume and root navigation")
	}
	if bind("~", false).Path != s.folders.Home {
		t.Fatal("home navigation")
	}
	link := func(token, folder, name string) string {
		return "?project=" + token + "&name=" + url.QueryEscape(name) + "&folder=" + url.QueryEscape(folder)
	}
	for _, test := range []struct {
		scope projectfs.Scope
		want  string
	}{{a, "# Alpha"}, {b, "# Beta"}} {
		if w := send("GET", "/download"+link(test.scope.Token, "", "README.md"), nil, "", 200); w.Body.String() != test.want {
			t.Fatal(w.Body.String())
		}
	}
	if w := send("GET", "/download"+link(a.Token, "", ".editorconfig"), nil, "", 206, "Range", "bytes=0-3"); w.Body.String() != "root" {
		t.Fatal(w.Body.String())
	}
	for name, target := range map[string]string{
		"to-beta": "../Beta", "link.md": b.Path + "/README.md",
		"broken": "missing", "cycle": "cycle", "outside": filepath.Dir(s.folders.Root),
	} {
		if err := os.Symlink(target, filepath.Join(a.Path, name)); err != nil {
			t.Fatal(err)
		}
	}
	if got := bind("~/Projects/Alpha/to-beta", false); got.Token != b.Token || got.Path != b.Path {
		t.Fatal("the visible location and upload target must both be the resolved directory")
	}
	files := send("POST", "/workspace/files", strings.NewReader(`{"path":"~/Projects/Alpha","list":true}`), "", 200).Body.String()
	for name, want := range map[string]bool{"to-beta": true, "link.md": true, "broken": false, "cycle": false, "outside": false} {
		if strings.Contains(files, `"Name":"`+name+`"`) != want {
			t.Fatal(files)
		}
	}
	send("POST", "/upload"+link(a.Token, "", "link.md"), strings.NewReader("overwrite"), "selected", 409)
	if w := send("GET", "/download"+link(a.Token, "", "link.md"), nil, "", 200); w.Body.String() != "# Beta" {
		t.Fatal(w.Body.String())
	}
	send("GET", "/download"+link(a.Token, "", "cycle"), nil, "", 404)
	send("GET", "/download"+link(a.Token, "", "outside"), nil, "", 404)
	send("GET", "/download"+link(a.Token, "", "README.md"), nil, "", 403, "Sec-Fetch-Site", "cross-site")
	send("GET", "/download"+link("unknown", "", "README.md"), nil, "", 410)
	send("GET", "/download"+link("", "", "README.md"), nil, "", 400)
	send("GET", "/download"+link(a.Token, "", "README.md")+"&project="+b.Token, nil, "", 400)
	for _, name := range []string{"..", ".", "../../etc/file", "/absolute", "sub/file", "file\x00", "file\n"} {
		send("GET", "/download"+link(a.Token, "", name), nil, "", 400)
	}
	send("POST", "/upload"+link(a.Token, "", "new.txt"), strings.NewReader("hello"), "", 403)
	send("POST", "/upload"+link(a.Token, "", "new.txt"), strings.NewReader("hello"), "selected", 200)
	send("POST", "/upload"+link(a.Token, "", "new.txt"), strings.NewReader("changed"), "selected", 409)
	if data, _ := os.ReadFile(filepath.Join(a.Path, "new.txt")); string(data) != "hello" {
		t.Fatal("file overwritten")
	}
	const shots = projectfs.Screenshots
	send("POST", "/workspace/files", strings.NewReader(`{"path":"~/Projects/Alpha","list":true,"screenshots":true}`), "", 200)
	if _, err := os.Stat(filepath.Join(a.Path, ".amber")); !os.IsNotExist(err) {
		t.Fatal("view created a directory")
	}
	send("POST", "/upload"+link(a.Token, shots, "photo.png"), strings.NewReader("text"), "selected", 403)
	send("POST", "/upload"+link(a.Token, "", "photo.png"), strings.NewReader("text"), "screenshot", 403)
	send("POST", "/upload"+link(a.Token, shots, "photo.png"), strings.NewReader("text"), "screenshot", 415)
	var pic bytes.Buffer
	if err := png.Encode(&pic, image.NewRGBA(image.Rect(0, 0, 3, 4))); err != nil {
		t.Fatal(err)
	}
	var first string
	for i := 0; i < 2; i++ {
		w := send("POST", "/upload"+link(a.Token, shots, "photo.png"), bytes.NewReader(pic.Bytes()), "screenshot", 200)
		var v struct{ Path string }
		if json.Unmarshal(w.Body.Bytes(), &v) != nil || filepath.Dir(v.Path) != filepath.Join(a.Path, shots) || first == v.Path {
			t.Fatal(w.Body.String())
		}
		first = v.Path
		if actual := send("GET", "/download"+link(a.Token, shots, filepath.Base(v.Path)), nil, "", 200).Body.Bytes(); !bytes.Equal(actual, pic.Bytes()) {
			t.Fatal("screenshot changed")
		}
		send("GET", "/download"+link(b.Token, shots, filepath.Base(v.Path)), nil, "", 404)
	}
	if err := os.Symlink(a.Path, filepath.Join(b.Path, ".amber")); err != nil {
		t.Fatal(err)
	}
	send("POST", "/upload"+link(b.Token, shots, "photo.png"), bytes.NewReader(pic.Bytes()), "screenshot", 404)
	if err := os.Rename(a.Path, a.Path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(a.Path, 0700); err != nil {
		t.Fatal(err)
	}
	send("GET", "/download"+link(a.Token, "", "README.md"), nil, "", 410)
	send("POST", "/upload"+link(a.Token, "", "stale.txt"), strings.NewReader("new"), "selected", 410)
	if bind(a.Path, false).Token == a.Token {
		t.Fatal("replaced folder reused an old handle")
	}
}

// Exercise the actual HTTP file service. HC data and all disk paths are
// synthetic and the browser never needs a user's credentials or clipboard.
func TestProjectFilesBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("opt-in browser test")
	}
	s := projectFixture(t)
	s.allow = func(ip string) bool { return ip == "127.0.0.1" }
	srv := httptest.NewUnstartedServer(s)
	s.host = srv.Listener.Addr().String()
	srv.Start()
	defer srv.Close()
	cmd := exec.Command("node", "../../../web-terminal/project-files-check.cjs", srv.URL, s.folders.Home, s.folders.Root)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %s", err, output)
	} else {
		fmt.Print(string(output))
	}
}
