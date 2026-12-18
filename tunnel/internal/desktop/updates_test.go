package desktop

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"amber/internal/update"
)

func TestUpdatesAccess(t *testing.T) {
	// Test binaries are not installed releases. Neither requests nor the
	// deployment manager may start a network check or replace the test binary.
	manager := Updates(t.Context(), "/not/a/config")
	const host = "127.0.0.1:1469"
	const origin = "http://" + host
	s := server{host: host, allow: func(ip string) bool { return ip == "127.0.0.1" }, updates: manager}
	for _, x := range []struct {
		host, origin, ip, method, body string
		code                           int
	}{
		{host, origin, "127.0.0.1", "POST", `{"op":"status"}`, 200},
		{host, origin, "127.0.0.1", "GET", "", 405},
		{host, "", "127.0.0.1", "POST", `{"op":"status"}`, 403},
		{host, "http://example.test", "127.0.0.1", "POST", `{"op":"auto","enabled":true}`, 403},
		{host, "http://localhost:1469", "127.0.0.1", "POST", `{"op":"status"}`, 403},
		{"other.test", "http://other.test", "127.0.0.1", "POST", `{"op":"status"}`, 403},
		{host, origin, "192.0.2.10", "POST", `{"op":"status"}`, 403},
		{host, origin, "127.0.0.1", "POST", `{"op":"auto","enabled":true}`, 409},
		{host, origin, "127.0.0.1", "POST", `{"op":"install","id":"1","url":"file:///tmp/test"}`, 400},
	} {
		req := httptest.NewRequest(x.method, "http://"+x.host+"/updates", strings.NewReader(x.body))
		req.RemoteAddr = x.ip + ":9999"
		req.Header.Set("Origin", x.origin)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if w.Code != x.code || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(x, w.Code, w.Body)
		}
		if w.Code == http.StatusOK {
			var state update.Status
			if json.Unmarshal(w.Body.Bytes(), &state) != nil || state.Current != releaseVersion || state.Phase != "idle" || state.Auto || state.Disabled == "" || strings.Contains(w.Body.String(), "/not/a/config") {
				t.Fatal(w.Body)
			}
		}
	}
}
