package desktop

import (
	"amber/internal/access"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExternalBoundaries(t *testing.T) {
	m, err := access.Open(t.TempDir()+"/test", "https://amber.example.com", 4)
	if err != nil {
		t.Fatal(err)
	}
	s := server{auth: m, external: true, host: "amber.example.com", allow: func(ip string) bool { return ip == loopback }}
	request := func(path, host, source, origin, proto string) int {
		method := "GET"
		if strings.HasPrefix(path, "/auth/") {
			method = "POST"
		}
		r := httptest.NewRequest(method, "http://"+host+path, strings.NewReader(`{"op":"reset"}`))
		r.RemoteAddr = source + ":1234"
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		r.Header.Set("X-Forwarded-Proto", proto)
		r.Header.Set("X-Forwarded-For", loopback)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w.Code
	}
	for _, path := range []string{"/login.js", "/auth-flow.js", "/amber.svg"} {
		if request(path, s.host, loopback, "", "https") != 200 {
			t.Errorf("missing login resource %s", path)
		}
	}
	for _, path := range []string{"/agent-antigravity.png", "/agent-codex.png", "/access.js", "/terminal-copy.js", "/events", "/attach", "/updates", "/api", "/files", "/upload", "/download", "/pdf", "/workspace/files", "/workspace/directories", "/version.json", "/surface", "/app.js", "/appearance.js", "/vt-client.js", "/vt-worker.js", "/vt-worker-bundle.js", "/core.css", "/core.js", "/extras.js", "/surface-core.js"} {
		if status := request(path, s.host, loopback, m.Origin, "https"); status != 401 {
			t.Errorf("%s %d", path, status)
		}
	}
	if request("/", s.host, loopback, "", "https") != 200 || request("/", "localhost:1469", loopback, "", "https") != 403 || request("/", s.host, "10.0.0.1", "", "https") != 403 || request("/", s.host, loopback, "", "http") != 403 {
		t.Fatal("host or TLS policy")
	}
	if request("/auth/start", s.host, loopback, "https://other.example.com", "https") != 403 || request("/auth/manage", s.host, loopback, m.Origin, "https") != 401 || request("/auth/control", s.host, loopback, "", "https") != 403 {
		t.Fatal("unauthorized management")
	}
}
