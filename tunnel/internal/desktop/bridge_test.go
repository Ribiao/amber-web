package desktop

import (
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestFailClosedWithoutSourceCheck(t *testing.T) {
	s := server{host: "100.64.0.1:7823"}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest("GET", "http://"+s.host+"/", nil))
	if w.Code != 403 {
		t.Fatal("missing peer check")
	}
}

func TestRejectInvalidAttach(t *testing.T) {
	srv := httptest.NewUnstartedServer(nil)
	host := srv.Listener.Addr().String()
	srv.Config.Handler = &server{host: host, allow: func(string) bool { return true }}
	srv.Start()
	defer srv.Close()
	for _, path := range []string{"/attach"} {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		ws, _, err := websocket.Dial(ctx, "ws://"+host+path, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://" + host}}})
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		if err = wsjson.Write(ctx, ws, map[string]string{"address": "t1"}); err != nil {
			cancel()
			t.Fatal(err)
		}
		_, _, err = ws.Read(ctx)
		cancel()
		if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Fatal(err)
		}
	}
}

func TestAgentIcons(t *testing.T) {
	s := server{host: "127.0.0.1:7823", allow: func(string) bool { return true }}
	for _, name := range []string{"antigravity", "claude", "codex", "gemini", "kimi", "opencode"} {
		r := httptest.NewRequest("GET", "http://"+s.host+"/agent-"+name+".png", nil)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Content-Type") != "image/png" {
			t.Fatal(name, w.Code, w.Header().Get("Content-Type"))
		}
		img, err := png.Decode(w.Body)
		if err != nil || img.Bounds().Dx() < 32 || img.Bounds().Dx() != img.Bounds().Dy() {
			t.Fatal(name, "invalid icon", err)
		}
	}
}

func TestSurfaceAndAssets(t *testing.T) {
	s := server{host: "127.0.0.1:7823", allow: func(string) bool { return true }}
	for _, path := range []string{"/", "/app.js", "/app.css", "/keys.js", "/keys.css", "/key-editor.js", "/settings.js", "/settings.css", "/images.js", "/file-client.js", "/workspaces.js", "/folders.js", "/folders.css", "/files.js", "/files.css", "/surface", "/surface.js", "/screen.js", "/kitty-layout.js", "/kitty.js", "/ghostty-web.js", "/amber.svg", "/../main.go", "/hc", "/7823.key"} {
		r := httptest.NewRequest("GET", "http://"+s.host+path, nil)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if path == "/../main.go" || path == "/hc" || path == "/7823.key" {
			if w.Code != 404 {
				t.Fatal("unexpected local file access", path)
			}
			continue
		}
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code)
		}
		if path == "/surface" {
			csp := w.Header().Get("Content-Security-Policy")
			if !strings.Contains(csp, "connect-src http://"+s.host+"/ghostty-vt.wasm;") {
				t.Fatal("renderer must only fetch its own terminal module", csp)
			}
			b := w.Body.String()
			if !strings.Contains(b, "surface-core.js") {
				t.Fatal("missing bundled surface script")
			}
			bw := httptest.NewRecorder()
			s.ServeHTTP(bw, httptest.NewRequest("GET", "http://"+s.host+"/surface-core.js", nil))
			bundle := bw.Body.String()
			if !strings.Contains(bundle, "window.amberTerminal") || strings.Index(bundle, "window.amberTerminal") >= strings.Index(bundle, "installCodexContrast") {
				t.Fatal("bridge must precede screen")
			}
		} else if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatal("framing allowed")
		}
	}
}

func TestTabProjectionAndIdentity(t *testing.T) {
	var t1 terminal
	if err := json.Unmarshal([]byte("{\"address\":\"t1\",\"created_ms\":89,\"labels\":{\"ovis.workspace\":\"dev\",\"ovis.pane\":\"build\",\"private\":\"do-not-send\"},\"argv\":[\"codex\",\"-m\",\"gpt-5.4\",\"do-not-send\"]}"), &t1); err != nil {
		t.Fatal(err)
	}
	view := t1.tab()
	data, _ := json.Marshal(view)
	if view.Agent != "codex" || view.Group != "dev" || view.Program != "gpt-5.4" || view.Title != "build" || strings.Contains(string(data), "do-not-send") {
		t.Fatal(view)
	}
	if program("codex", "", []string{"--model", "sk-secret"}) != "codex" {
		t.Fatal("unsafe model")
	}
	a := action{Address: "t1", Created: 89}
	if !a.matches(t1) {
		t.Fatal("live tab")
	}
	t1.Created++
	if a.matches(t1) {
		t.Fatal("reused address")
	}
	t1.Created--
	t1.State = "finished"
	if a.matches(t1) {
		t.Fatal("ended tab")
	}
}

func TestAgentClassification(t *testing.T) {
	tests := []struct{ name, want string }{
		{"kimi-code", "kimi"}, {"kimi", "kimi"}, {"KIMI-CODE", "kimi"},
		{"claude-code", "claude"}, {"claude", "claude"},
		{"codex", "codex"}, {"gemini", "gemini"}, {"opencode", "opencode"}, {"aider", "aider"},
		{"agy", "antigravity"}, {"AGY", "antigravity"}, {"antigravity", "antigravity"},
		{"antigravity-cli", "antigravity"}, {"agyclone", ""}, {"not-an-agent", ""},
	}
	for _, test := range tests {
		row := terminal{Status: &struct{ App, State string }{App: test.name}}
		if got := row.tab().Agent; got != test.want {
			t.Errorf("status.app %q: got %q, want %q", test.name, got, test.want)
		}
		row = terminal{Foreground: &foreground{Name: "/opt/" + test.name + ".exe"}}
		if got := row.tab().Agent; got != test.want {
			t.Errorf("executable %q: got %q, want %q", test.name, got, test.want)
		}
	}
	priority := terminal{
		Status:     &struct{ App, State string }{App: "kimi-code"},
		Foreground: &foreground{Name: "codex"},
	}
	if got := priority.tab().Agent; got != "kimi" {
		t.Errorf("known status.app was replaced by process: %q", got)
	}
	fallback := terminal{
		Status:     &struct{ App, State string }{App: "unknown"},
		Foreground: &foreground{Name: "claude-code"},
	}
	if got := fallback.tab().Agent; got != "claude" {
		t.Errorf("known executable was not used as fallback: %q", got)
	}
}
