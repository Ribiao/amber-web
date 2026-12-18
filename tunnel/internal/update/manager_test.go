package update

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func testManager(t *testing.T) *Manager {
	t.Helper()
	d := &deployment{work: t.TempDir()}
	m := &Manager{ctx: t.Context(), install: d, phase: "idle", source: feed{current: "1.0.0", name: packageName("linux", "arm64")}, wake: make(chan struct{}, 1), idle: time.Now(), next: time.Now().Add(interval)}
	return m
}

func doRequest(m *Manager, req string) (int, Status) {
	r := httptest.NewRequest("POST", "http://localhost/updates", strings.NewReader(req))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	var s Status
	json.Unmarshal(w.Body.Bytes(), &s)
	return w.Code, s
}
func waitFor(t *testing.T, m *Manager, phase string) Status {
	t.Helper()
	limit := time.Now().Add(5 * time.Second)
	for {
		_, s := doRequest(m, `{"op":"status"}`)
		if s.Phase == phase {
			return s
		}
		if time.Now().After(limit) {
			t.Fatalf("expected %s, got %#v", phase, s)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestDefaultOffAndStorage(t *testing.T) {
	m := testManager(t)
	if code, s := doRequest(m, `{"op":"status"}`); code != 200 || s.Auto || s.Phase != "idle" {
		t.Fatal(code, s)
	}
	m.onTimer(time.Now().Add(7 * interval))
	if m.cancel != nil {
		t.Fatal("default manager started an external check")
	}
	m.checked = time.Now() // A recent result needs no additional request.
	if code, s := doRequest(m, `{"op":"auto","enabled":true}`); code != 200 || !s.Auto || s.Phase != "idle" {
		t.Fatal(code, s)
	}
	saved, err := m.install.read()
	if err != nil || !saved.Auto {
		t.Fatal(saved, err)
	}
	_, s := doRequest(m, `{"op":"auto","enabled":false}`)
	if s.Auto {
		t.Fatal(s)
	}
	saved, err = m.install.read()
	if err != nil || saved.Auto {
		t.Fatal(saved, err)
	}
	if err = os.WriteFile(filepath.Join(m.install.work, "state.json"), []byte(`{"auto":true,`), 0600); err != nil {
		t.Fatal(err)
	}
	saved, err = m.install.read()
	if err == nil || saved.Auto {
		t.Fatal("corrupt policy failed open")
	}
}
func TestOnlyTypedCommands(t *testing.T) {
	m := testManager(t)
	for _, bad := range []string{
		`{"op":"install","url":"https://example.org/a"}`,
		`{"op":"auto"}`, `{"op":"auto","enabled":"true"}`,
		`{"op":"status","enabled":false}`, `{"op":"check","id":"custom"}`,
		`{"op":"status"}{"op":"auto"}`, `{"op":"install","id":"stale"}`,
		`{"op":"install"}`, `{"op":"unknown"}`, `{"op":"cancel"}`,
		strings.Repeat(" ", 1025) + `{"op":"status"}`,
	} {
		if c, _ := doRequest(m, bad); c < 400 {
			t.Fatal("accepted", bad)
		}
	}
	for _, tc := range []struct{ verb, path, mime string }{
		{"GET", "/updates", "application/json"}, {"POST", "/updates", "text/plain"}, {"POST", "/updates?auto=1", "application/json"},
	} {
		req := httptest.NewRequest(tc.verb, tc.path, strings.NewReader(`{"op":"status"}`))
		req.Header.Set("Content-Type", tc.mime)
		w := httptest.NewRecorder()
		m.ServeHTTP(w, req)
		if w.Code < 400 {
			t.Fatal(tc)
		}
	}
	if m.cancel != nil || m.saved.Auto {
		t.Fatal("invalid request changed policy")
	}
	m.install = nil
	m.disabled = errUnmanaged.Error()
	if c, _ := doRequest(m, `{"op":"auto","enabled":true}`); c != 409 {
		t.Fatal(c)
	}
}
func TestConcurrentControlsAndChangedRelease(t *testing.T) {
	m := testManager(t)
	r, metadata, _ := fixture("1.1.0", []byte("approved release"))
	_, other, _ := fixture("1.1.0", []byte("changed release"))
	m.source.name = r.Package.Name
	block := make(chan struct{})
	var hits atomic.Int32
	m.source.client = &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != latestURL {
			t.Error("unexpected download after substitution")
		}
		n := hits.Add(1)
		if n == 1 {
			select {
			case <-block:
			case <-req.Context().Done():
				return nil, req.Context().Err()
			}
			return response(200, metadata), nil
		}
		return response(200, other), nil
	})}
	var group sync.WaitGroup
	for i := 0; i < 32; i++ {
		group.Go(func() { doRequest(m, `{"op":"check"}`) })
	}
	group.Wait()
	close(block)
	s := waitFor(t, m, "available")
	if hits.Load() != 1 || s.ID != r.id() || s.Scheduled {
		t.Fatal(hits.Load(), s)
	}
	install := `{"op":"install","id":"` + s.ID + `"}`
	done, ok := m.Begin(false)
	if !ok {
		t.Fatal("transfer rejected")
	}
	if code, _ := doRequest(m, install); code != 409 {
		t.Fatal("upgraded during file transfer")
	}
	done()
	for i := 0; i < 20; i++ {
		group.Go(func() { doRequest(m, install) })
	}
	group.Wait()
	s = waitFor(t, m, "error")
	if s.Message != errStale.Error() || s.ID != "" || hits.Load() != 2 {
		t.Fatal(hits.Load(), s)
	}
}

func TestAutomaticGateAndCancellation(t *testing.T) {
	m := testManager(t)
	r, metadata, sums := fixture("1.1.0", []byte("package"))
	m.source.name = r.Package.Name
	m.candidate = r
	m.saved.Auto = true
	m.phase = "available"
	start := make(chan struct{})
	m.source.client = &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
		switch req.URL.String() {
		case latestURL:
			return response(200, metadata), nil
		case r.url(r.Sums):
			return response(200, sums), nil
		case r.url(r.Package):
			close(start)
			<-req.Context().Done()
			return nil, req.Context().Err()
		}
		t.Error("unexpected request")
		return nil, io.EOF
	})}
	after := time.Now().Add(2 * quiet)
	endSocket, _ := m.Begin(true)
	endTransfer, _ := m.Begin(false)
	m.onTimer(after)
	if m.cancel != nil {
		t.Fatal("started with active users")
	}
	endSocket()
	m.onTimer(after)
	if m.cancel != nil {
		t.Fatal("started during upload")
	}
	endTransfer()
	m.onTimer(time.Now().Add(quiet - time.Minute))
	if m.cancel != nil {
		t.Fatal("started before quiet period elapsed")
	}
	m.mu.Lock()
	m.onTimer(after)
	m.mu.Unlock()
	select {
	case <-start:
	case <-time.After(5 * time.Second):
		t.Fatal("did not download")
	}
	if code, s := doRequest(m, `{"op":"auto","enabled":false}`); code != 200 || s.Auto {
		t.Fatal(code, s)
	}
	s := waitFor(t, m, "available")
	if s.Scheduled || s.Auto || !strings.Contains(s.Message, "取消") {
		t.Fatal(s)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.saved.Pending != nil || m.cancel != nil {
		t.Fatal("activation after cancellation")
	}
}

func TestRateLimitDefersAutomaticDownload(t *testing.T) {
	for _, code := range []int{http.StatusForbidden, http.StatusTooManyRequests} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			m := testManager(t)
			r, metadata, sums := fixture("1.1.0", []byte("package"))
			m.saved.Auto, m.candidate, m.source.name = true, r, r.Package.Name
			m.idle = time.Now().Add(-2 * quiet)
			var downloads atomic.Int32
			m.source.client = &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
				switch req.URL.String() {
				case latestURL:
					return response(200, metadata), nil
				case r.url(r.Sums):
					return response(200, sums), nil
				case r.url(r.Package):
					downloads.Add(1)
					return response(code, nil), nil
				}
				t.Error("unexpected request")
				return nil, io.EOF
			})}
			now := time.Now()
			m.mu.Lock()
			m.onTimer(now)
			m.mu.Unlock()
			s := waitFor(t, m, "error")
			stored, err := m.install.read()
			if err != nil || stored.Failed != "" || !stored.Auto || downloads.Load() != 1 ||
				s.Message != errThrottled.Error() || s.ID != "" || s.Scheduled {
				t.Fatal(s, stored, err, downloads.Load())
			}
			m.mu.Lock()
			m.onTimer(now.Add(30 * time.Minute))
			if m.cancel != nil {
				m.mu.Unlock()
				t.Fatal("retried while throttled")
			}
			m.onTimer(now.Add(61 * time.Minute))
			m.mu.Unlock()
			if s := waitFor(t, m, "available"); !s.Scheduled || s.ID != r.id() {
				t.Fatal("release was incorrectly blocked", s)
			}
		})
	}
}

func TestHandoffJournal(t *testing.T) {
	for _, v := range []string{"1.1.0", "1.0.0"} {
		m := testManager(t)
		m.source.current = v
		m.saved.Auto = true
		m.saved.Pending = &pending{Version: "1.1.0", ID: "attempt"}
		m.confirm()
		stored, err := m.install.read()
		if err != nil || stored.Pending != nil || !stored.Auto {
			t.Fatal(stored, err)
		}
		_, s := doRequest(m, `{"op":"status"}`)
		if v == "1.0.0" {
			if s.Phase != "rollback" || stored.Failed != "attempt" {
				t.Fatal(s, stored)
			}
		} else if s.Phase != "updated" || stored.Failed != "" {
			t.Fatal(s, stored)
		}
	}
}
func TestPendingStopsNewTransfers(t *testing.T) {
	m := testManager(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	m.ctx = ctx
	m.cancel = cancel
	m.phase = "restarting"
	if _, ok := m.Begin(false); ok {
		t.Fatal("accepted transfer after handoff")
	}
	if _, ok := m.Begin(true); ok {
		t.Fatal("accepted socket after handoff")
	}
	if c, _ := doRequest(m, `{"op":"cancel"}`); c != 409 {
		t.Fatal(c)
	}
	if !errors.Is(m.policy(true), errUnmanaged) {
		t.Fatal("mutated policy during handoff")
	}
}

func TestAutoChecksWithoutBrowser(t *testing.T) {
	m := testManager(t)
	r, metadata, _ := fixture("1.0.0", []byte("same"))
	m.source.name = r.Package.Name
	var hits atomic.Int32
	m.source.client = &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
		hits.Add(1)
		return response(200, metadata), nil
	})}
	m.confirm()
	if code, s := doRequest(m, `{"op":"auto","enabled":true}`); code != 200 || !s.Auto {
		t.Fatal(code, s)
	}
	s := waitFor(t, m, "current")
	if s.Checked == 0 || hits.Load() != 1 {
		t.Fatal(s, hits.Load())
	}
	m.mu.Lock()
	m.onTimer(time.Now().Add(time.Hour))
	if m.cancel != nil {
		t.Error("checked twice in one hour")
	}
	m.mu.Unlock()
	if code, s := doRequest(m, `{"op":"auto","enabled":false}`); code != 200 || s.Auto {
		t.Fatal(code, s)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onTimer(time.Now().Add(48 * time.Hour))
	if m.cancel != nil || hits.Load() != 1 {
		t.Error("checked after disabling updates")
	}
}

func TestBootFailureDoesNotLoop(t *testing.T) {
	m := testManager(t)
	r, metadata, _ := fixture("1.1.0", []byte("failed package"))
	m.source.name = r.Package.Name
	m.saved = state{Auto: true, Pending: &pending{ID: r.id(), Version: r.Version}}
	m.source.client = &http.Client{Transport: trip(func(req *http.Request) (*http.Response, error) {
		return response(200, metadata), nil
	})}
	m.confirm()
	if code, _ := doRequest(m, `{"op":"check"}`); code != 200 {
		t.Fatal(code)
	}
	s := waitFor(t, m, "available")
	if s.Scheduled || s.ID != r.id() || s.Message == "" {
		t.Fatal(s)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onTimer(time.Now().Add(2 * quiet))
	if m.cancel != nil {
		t.Fatal("immediately reinstalled the failing version")
	}
}

func TestSwitchRechecksActivity(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		auto, socket, allowed bool
	}{
		{"auto during newly active terminal", true, true, false},
		{"manual with attached terminal", false, true, true},
		{"auto during late download", true, false, false},
		{"manual during late download", false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := testManager(t)
			m.idle = time.Now().Add(-2 * quiet)
			m.saved.Auto = tc.auto
			ctx := m.begin("verifying", tc.auto)
			defer m.end()
			release, _ := m.Begin(tc.socket)
			err := m.beginSwitch(ctx, &pending{Version: "1.2.3"}, tc.auto)
			if (err == nil) != tc.allowed {
				t.Fatal(err)
			}
			saved, e := m.install.read()
			if e != nil || (saved.Pending != nil) != tc.allowed {
				t.Fatal(e, saved)
			}
			release()
			if tc.allowed {
				if _, ok := m.Begin(false); ok {
					t.Fatal("race admitted a transfer")
				}
			} else if tc.auto && m.available(time.Now()) {
				t.Fatal("failed to restart idle period")
			}
		})
	}
}
func TestWindowsManagerPreservesScope(t *testing.T) {
	dir := t.TempDir()
	config := filepath.Join(dir, "Amber Web", "amber-web.toml")
	if !managedWindowsArgs([]string{"--config", config}, config, dir) {
		t.Fatal("ordinary installation rejected")
	}
	if managedWindowsArgs([]string{"--local-only"}, config, dir) || managedWindowsArgs([]string{"--config", config, "--port", "1234"}, config, dir) || managedWindowsArgs(nil, "demo.toml", dir) {
		t.Fatal("would discard a runtime override")
	}
}
