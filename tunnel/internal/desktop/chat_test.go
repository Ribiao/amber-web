package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChatGuards(t *testing.T) {
	limit := strings.Repeat("界", 5461) + "a"
	if !validPrompt(limit) || validPrompt(limit+"b") {
		t.Fatal("prompt limit must be 16 KiB of UTF-8")
	}
	for _, s := range []string{"", "\r", " \n /new", "!echo", "test\x1b[200~", "x\x00", "test\n\r", strings.Repeat("a", 16385)} {
		if validPrompt(s) {
			t.Fatal("accepted command, empty or unsafe input")
		}
	}
	if !validPrompt("请检查以下示例：\n\tprint(1)") {
		t.Fatal("rejected multiline text")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if err := os.Mkdir(filepath.Join(home, ".kimi-code"), 0700); err != nil {
		t.Fatal(err)
	}
	f := &foreground{Name: "kimi", Cwd: home, PID: 100}
	s := chatSnapshot{terminal{Address: "t1", Created: 1000, PID: f.PID, Argv: []string{"kimi"}, Labels: map[string]string{"amber.chat": "kimi"},
		Foreground: f, Status: &struct{ App, State string }{"kimi-code", "idle"}}}
	if v := s.view("", false); !v.CanSend || !strings.HasPrefix(v.Binding, "start-") {
		t.Fatal("first prompt unavailable")
	}
	s.terminal.Argv = []string{"bash"}
	if s.view("", false).CanSend {
		t.Fatal("shell accepted input")
	}
	s.terminal.Argv = []string{"kimi"}
	for _, state := range []string{"working", "blocked", "done"} {
		s.terminal.Status.State = state
		if s.view("", false).CanSend {
			t.Fatal("unexpected bootstrap", state)
		}
	}
	s.terminal.Status.State = "idle"
	s.terminal.Turn = 2
	if s.view("", false).CanSend {
		t.Fatal("bootstrapped an old turn")
	}
}

func TestChatAPITargetAndPrivacy(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("AMBER_FIXTURE_DIR", dir)
	t.Setenv("AMBER_CHAT_FIXTURE", "1")
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	s := server{bin: bin}
	defer s.control.release()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req := func(op string, created int, binding string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(action{Op: op, Address: "t7", Created: int64(created), Binding: binding, Revision: binding, Text: "demo"})
		r := httptest.NewRequest("POST", "http://localhost/api", bytes.NewReader(body))
		w := httptest.NewRecorder()
		s.api(w, r.WithContext(ctx))
		return w
	}
	if w := req("chat", 101, ""); w.Code != 200 || strings.Contains(w.Body.String(), "SECRET") || !strings.Contains(w.Body.String(), `"available":false`) {
		t.Fatal("invalid projection", w.Code, w.Body)
	}
	if req("chat", 102, "").Code != 409 {
		t.Fatal("stale terminal")
	}
	if req("chat-send", 101, "").Code != 409 {
		t.Fatal("missing binding")
	}
	if _, err := s.chat(context.Background(), action{Op: "chat-send", Address: "t7", Created: 101, Binding: "stale", Revision: "old", Text: "demo"}); err == nil {
		t.Fatal("stale binding")
	}
	if _, err := os.Stat(filepath.Join(dir, "send")); !os.IsNotExist(err) {
		t.Fatal("unexpected send")
	}
	cancel()
	if w := req("chat", 101, ""); w.Code != 503 {
		t.Fatal("interrupted lookup must be retryable", w.Code)
	}
}

func TestNativeCommands(t *testing.T) {
	for _, command := range []string{"/fork", "/resume", "/new", "/model", "/status", "/compact"} {
		if !nativeCommand("codex", command) || nativeCommand("shell", command) {
			t.Fatalf("unexpected target for %q", command)
		}
	}
	for _, bad := range []string{"/res", "/resume 123", "/resume\nother", "!sh", "/exit", "/model\x00"} {
		if nativeCommand("codex", bad) {
			t.Fatal("accepted unsafe action")
		}
	}
}
