package desktop

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func workspaceFixture(t *testing.T) *Workspaces {
	t.Helper()
	return &Workspaces{file: filepath.Join(t.TempDir(), "workspaces.json"), changed: make(chan struct{})}
}

func TestWorkspaceEditsAndRestart(t *testing.T) {
	w := workspaceFixture(t)
	_, tabs, keys := paneFixture(t)
	a, b := w.watch(), w.watch()
	var version uint64
	apply := func(e workspaceEdit) workspaceState {
		t.Helper()
		e.Version = &version
		next, err := w.snapshot(tabs, &e)
		if err != nil || next.Version != version+1 {
			t.Fatal(next, err)
		}
		version = next.Version
		return next
	}
	apply(workspaceEdit{Kind: "machine", Name: "Test site"})
	for _, ch := range []<-chan struct{}{a, b} {
		select {
		case <-ch:
		default:
			t.Fatal("missed listener notification")
		}
	}
	apply(workspaceEdit{Kind: "create", Key: keys[0], Name: "Alpha"})
	s := apply(workspaceEdit{Kind: "import", Names: []string{"Beta", "Empty"}, Members: map[string]string{keys[0]: "Beta", keys[1]: "Beta"}})
	if s.Members[keys[0]] != "Alpha" || s.Members[keys[1]] != "Beta" {
		t.Fatal("import replaced existing group")
	}
	s = apply(workspaceEdit{Kind: "rename", Old: "Beta", Name: "Renamed"})
	if s.Members[keys[1]] != "Renamed" {
		t.Fatal(s)
	}
	saved, err := os.ReadFile(w.file)
	if err != nil || bytes.Contains(saved, []byte("private-")) {
		t.Fatal("unexpected workspace data")
	}
	if info, err := os.Stat(w.file); err != nil || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		t.Fatal("workspace file not private")
	}
	w = &Workspaces{file: w.file, changed: make(chan struct{})}
	if got, err := w.snapshot(tabs, nil); err != nil || !reflect.DeepEqual(s, got) {
		t.Fatal(got, err)
	}
	tabs[1].Created++
	got, err := w.snapshot(tabs, nil)
	if err != nil || got.Members[keys[1]] != "" {
		t.Fatal("reused terminal inherited previous workspace")
	}
	for _, edit := range []workspaceEdit{
		{Kind: "move", Name: "Alpha", Key: keys[1]},
		{Kind: "move", Name: "Missing", Key: keys[0]},
		{Kind: "machine", Name: "bad\nvalue"},
		{Kind: "machine", Name: strings.Repeat("x", 61)},
		{Kind: "create", Name: "默认"},
		{Kind: "rename", Old: "Alpha", Name: "Empty"},
		{Kind: "import", Names: []string{"ok", "bad\u202e"}},
	} {
		edit.Version = &version
		if _, err := w.snapshot(tabs, &edit); err == nil {
			t.Fatal("accepted invalid edit", edit)
		}
	}
	if after, err := os.ReadFile(w.file); err != nil || !bytes.Equal(saved, after) {
		t.Fatal("failed mutation touched existing state")
	}
	s = apply(workspaceEdit{Kind: "remove", Old: "Alpha"})
	if s.Members[keys[0]] != "默认" || s.Machine != "Test site" {
		t.Fatal(s)
	}
}

func TestWorkspaceIdentityMigration(t *testing.T) {
	w := workspaceFixture(t)
	legacy := []byte(`{"version":4,"names":["Alpha"],"members":{}}`)
	if err := os.WriteFile(w.file, legacy, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := w.snapshot(nil, nil)
	if err != nil || s.IDs["Alpha"] == "" {
		t.Fatal(s, err)
	}
	original := s.IDs["Alpha"]
	if data, err := os.ReadFile(w.file); err != nil || !bytes.Equal(data, legacy) {
		t.Fatal("reading a legacy file must not rewrite it")
	}
	w = &Workspaces{file: w.file, changed: make(chan struct{})}
	for _, edit := range []workspaceEdit{
		{Kind: "rename", Old: "Alpha", Name: "Beta"},
		{Kind: "create", Name: "Alpha"},
	} {
		version := s.Version
		edit.Version = &version
		s, err = w.snapshot(nil, &edit)
		if err != nil {
			t.Fatal(err)
		}
	}
	if s.IDs["Beta"] != original || s.IDs["Alpha"] == original || s.IDs["Alpha"] == "" {
		t.Fatal("rename or name reuse reassigned the original ID")
	}
}

func TestWorkspaceConcurrentEdits(t *testing.T) {
	w := workspaceFixture(t)
	_, tabs, _ := paneFixture(t)
	var wg sync.WaitGroup
	var v uint64
	for i := range 12 {
		wg.Go(func() { w.snapshot(tabs, &workspaceEdit{Version: &v, Kind: "create", Name: fmt.Sprint(i)}) })
	}
	wg.Wait()
	s, err := w.snapshot(tabs, nil)
	if err != nil || len(s.Names) != 1 || s.Version != 1 {
		t.Fatal("stale write overwritten", s, err)
	}
	w.file = filepath.Join(t.TempDir(), "absent", "state")
	if _, err := w.snapshot(tabs, &workspaceEdit{Version: &s.Version, Kind: "remove", Old: s.Names[0]}); err == nil {
		t.Fatal("unwritable state accepted")
	}
	if got, _ := w.snapshot(tabs, nil); !reflect.DeepEqual(got, s) {
		t.Fatal("failed write modified memory")
	}
}

func workspaceListener(t *testing.T, w *Workspaces) *server {
	t.Helper()
	s, _ := fixture(t)
	s.allow = func(src string) bool { return src == "127.0.0.1" }
	s.workspaces = w
	s.panes, _, _ = paneFixture(t)
	return s
}

func TestWorkspaceAPIScope(t *testing.T) {
	s := workspaceListener(t, workspaceFixture(t))
	s.host = "127.0.0.1:23456"
	send := func(body, origin string, code int) string {
		t.Helper()
		req := httptest.NewRequest("POST", "http://"+s.host+"/api", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:45678"
		req.Header.Set("Origin", origin)
		res := httptest.NewRecorder()
		s.ServeHTTP(res, req)
		if res.Code != code {
			t.Fatalf("unexpected response %d: %s", res.Code, res.Body)
		}
		return res.Body.String()
	}
	edit := `{"op":"workspaces","edit":{"kind":"create","name":"shared","version":0,"key":"t7#101"}}`
	origin := "http://" + s.host
	send(edit, "https://untrusted.invalid", http.StatusForbidden)
	send(edit, origin, 200)
	send(edit, origin, 409)
	if !strings.Contains(send(`{"op":"list","includePanes":true}`, origin, 200), `"t7#101":"shared"`) {
		t.Fatal("missing workspace")
	}
	if strings.Contains(send(`{"op":"list"}`, origin, 200), "shared") {
		t.Fatal("legacy list changed")
	}
}

func TestSharedWorkspaceBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("opt-in browser test")
	}
	w := workspaceFixture(t)
	t.Setenv("AMBER_ECHO_FIXTURE", "1")
	serve := func() string {
		s := workspaceListener(t, w)
		srv := httptest.NewUnstartedServer(s)
		s.host = srv.Listener.Addr().String()
		srv.Start()
		t.Cleanup(srv.Close)
		return srv.URL
	}
	cmd := exec.CommandContext(t.Context(), "node", "../../../web-terminal/workspaces-check.cjs", serve(), serve())
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %s", err, out)
	} else {
		fmt.Print(string(out))
	}
}
