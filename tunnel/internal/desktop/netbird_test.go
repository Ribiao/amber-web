package desktop

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNetBirdBoundary(t *testing.T) {
	s := server{host: "100.64.0.1:7823", allow: func(ip string) bool { return ip == "100.64.0.2" }}
	origin := "http://" + s.host
	for _, path := range []string{"/", "/app.js", "/surface", "/api", "/events", "/attach", "/files", "/upload", "/download", "/pdf"} {
		for _, addr := range []string{"127.0.0.1:5678", "192.168.0.2:5678", "100.64.0.3:5678", "bad"} {
			r := httptest.NewRequest("GET", origin+path, nil)
			r.RemoteAddr = addr
			r.Header.Set("X-Forwarded-For", "100.64.0.2")
			r.Header.Set("Origin", origin)

			w := httptest.NewRecorder()
			s.ServeHTTP(w, r)
			if w.Code != 403 {
				t.Fatalf("%s from %s: %d", path, addr, w.Code)
			}
		}
	}
	for _, tc := range []struct {
		path, host, origin string
		want               int
	}{
		{"/", s.host, "", 200},
		{"/", "127.0.0.1:7823", "", 403},
		{"/api", s.host, "http://127.0.0.1:7823", 403},

		{"/api", s.host, origin, 400},
		{"/events", s.host, "http://example.com", 403},
		{"/attach", s.host, "null", 403},
	} {
		method := "GET"
		if tc.path == "/api" {
			method = "POST"
		}
		r := httptest.NewRequest(method, origin+tc.path, nil)
		r.RemoteAddr = "100.64.0.2:1234"
		r.Host = tc.host
		r.Header.Set("Origin", tc.origin)

		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatal(tc.path, tc.host, tc.origin, w.Code)
		}
		policy := w.Header().Get("Content-Security-Policy")
		if tc.path == "/api" {
			if policy != "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" {
				t.Fatal("unexpected API permissions", policy)
			}
		} else if !strings.Contains(policy, "ws://"+s.host+";") {
			t.Fatal("unexpected socket address")
		}
	}
}
func TestListenerLease(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lease")
	f, err := hold(path)
	if err != nil {
		t.Fatal(err)
	}
	if !running(path) {
		t.Fatal("listener not detected")
	}
	f.Close()
	if running(path) {
		t.Fatal("stale lease accepted")
	}
}

func TestLoopbackBoundary(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	s, path, err := localConfig(bin, "", 7823)
	if err != nil {
		t.Fatal(err)
	}
	if s.host != "127.0.0.1:7823" || filepath.Base(path) != "127.0.0.1-7823.lock" {
		t.Fatal(s.host, path)
	}
	local, mesh := "http://"+s.host, "http://100.64.0.1:7823"
	for _, tc := range []struct {
		src, host, origin string
		want              int
	}{
		{"127.0.0.1", s.host, local, 200},
		{"127.0.0.1", "localhost:7823", "http://localhost:7823", 200},
		{"127.0.0.1", "localhost:7823", local, 403},
		{"127.0.0.1", s.host, "http://localhost:7823", 403},
		{"127.0.0.1", "localhost:1469", "http://localhost:1469", 403},
		{"127.0.0.1", "localhost.example:7823", "http://localhost.example:7823", 403},
		{"127.0.0.2", "localhost:7823", "http://localhost:7823", 403},
		{"100.64.0.2", s.host, local, 403},
		{"127.0.0.1", "100.64.0.1:7823", local, 403},
		{"127.0.0.1", s.host, mesh, 403},
		{"127.0.0.1", s.host, "null", 403},
		{"127.0.0.1", s.host, "", 403},
	} {
		r := httptest.NewRequest("POST", local+"/files", nil)
		r.RemoteAddr = tc.src + ":1234"
		r.Host = tc.host
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("%+v: %d", tc, w.Code)
		}
	}
	if _, _, err := config(bin, "", 7823, nil, ""); err == nil {
		t.Fatal("missing mesh must not enable loopback")
	}
}
