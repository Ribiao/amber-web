package desktop

import (
	"archive/zip"
	"bytes"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestReviewScope(t *testing.T) {
	s := projectFixture(t)
	root := filepath.Join(s.folders.Home, "Projects", "Alpha")
	scope, err := s.projects.Bind(root)
	if err != nil {
		t.Fatal(err)
	}
	get := func(folder, name, mode string) *httptest.ResponseRecorder {
		q := url.Values{"folder": {folder}, "name": {name}, "project": {scope.Token}, "review": {mode}}
		r := httptest.NewRequest("GET", "http://"+s.host+"/download?"+q.Encode(), nil)
		r.RemoteAddr = "100.64.0.2:12345"
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	if w := get("Notes", "data.txt", "file"); w.Code != 200 || w.Body.String() != "keep this" {
		t.Fatal(w.Code, w.Body)
	}
	for _, q := range [][2]string{{"../Beta", "README.md"}, {"", "Linked.md"}, {"Docs", "data.txt"}, {"", ".editorconfig"}, {"Notes", "../README.md"}} {
		if get(q[0], q[1], "file").Code == 200 {
			t.Fatal(q)
		}
	}
	for file, data := range map[string]string{"Board.eprj3": "{}", "pcb/top.epcb2": "pcb", "sch/Main/P1.esch2": "sch", "pcb/unrelated.txt": "private"} {
		p := filepath.Join(root, file)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	w := get("", "Board.eprj3", "eda")
	z, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatal(err, w.Code)
	}
	if len(z.File) != 3 {
		t.Fatal(z.File)
	}
	for _, entry := range z.File {
		if strings.Contains(entry.Name, "unrelated") {
			t.Fatal(entry.Name)
		}
	}
}

func TestTerminalReviewBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("opt-in browser test")
	}
	s := projectFixture(t)
	s.allow = func(ip string) bool { return ip == "127.0.0.1" }
	srv := httptest.NewUnstartedServer(s)
	s.host = srv.Listener.Addr().String()
	srv.Start()
	defer srv.Close()
	cmd := exec.Command("node", "../../../web-terminal/review-check.cjs", srv.URL, filepath.Join(s.folders.Home, "Projects", "Alpha"))
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s: %s", err, output)
	}
	fmt.Print(string(output))
}
