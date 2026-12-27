package conversation

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const demoID = "12345678-abcd-4321-a456-111111111111"

func TestOnlyVisibleMessages(t *testing.T) {
	for _, c := range []struct{ agent, role, text, record string }{
		{"codex", "user", "你好", `{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"你好"},{"type":"image","text":"secret"}]}}}`},
		{"codex", "assistant", "answer", `{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"answer"}]}}}`},
		{"codex", "", "", `{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"secret"}]}}`},
		{"codex", "", "", `{"type":"event_msg","payload":{"type":"agent_message","thread_id":"foreign","message":"secret"}}`},
		{"codex", "", "", `{"type":"event_msg","payload":{"type":"agent_reasoning","message":"secret"}}`},
		{"kimi", "user", "hello", `{"type":"turn.prompt","origin":{"kind":"user"},"agentId":"main","trigger":"normal","input":[{"type":"text","text":"hello"}]}`},
		{"kimi", "assistant", "reply", `{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","part":{"type":"text","text":"reply"}}}`},
		{"kimi", "", "", `{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","part":{"type":"think","text":"secret"}}}`},
		{"kimi", "", "", `{"type":"context.append_loop_event","agentId":"worker","event":{"type":"content.part","part":{"type":"text","text":"secret"}}}`},
		{"kimi", "", "", `{"type":"context.append_message","agentId":"main","message":{"role":"user","content":"secret"}}`},
		{"claude", "user", "hello", `{"type":"user","sessionId":"test","message":{"role":"user","content":"hello"}}`},
		{"claude", "assistant", "answer", `{"type":"assistant","sessionId":"test","message":{"role":"assistant","content":[{"type":"thinking","text":"secret"},{"type":"text","text":"answer"}]}}`},
		{"claude", "", "", `{"type":"user","sessionId":"test","message":{"role":"user","content":[{"type":"tool_result","content":"secret"}]}}`},
		{"claude", "", "", `{"type":"user","sessionId":"test","isMeta":true,"message":{"role":"user","content":"secret"}}`},
		{"claude", "", "", `{"type":"assistant","sessionId":"test","isSidechain":true,"message":{"role":"assistant","content":"secret"}}`},
		{"claude", "", "", `{"type":"user","sessionId":"other","message":{"role":"user","content":"secret"}}`},
	} {
		got := parse(c.agent, "test", []byte(c.record))
		if got.Role != c.role || got.Text != c.text {
			t.Errorf("unexpected projection %q: %+v", c.record, got)
		}
	}
}
func TestRecentCompleteRecords(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString(strings.Repeat("x", 3<<20) + "\n")
	for i := 0; i < 120; i++ {
		fmt.Fprintf(&buf, "{\"type\":\"event_msg\",\"payload\":{\"type\":\"user_message\",\"message\":\"%d\"}}\n", i)
	}
	buf.WriteString(`{"type":"event_msg","payload":{"type":"user_message","message":"incomplete"}}`)
	got, limited, e := readMessages(bytes.NewReader(buf.Bytes()), int64(buf.Len()), "codex", "")
	if e != nil || !limited || len(got) != 100 || got[0].Text != "20" || got[99].Text != "119" {
		t.Fatal("bad tail", len(got), limited, e)
	}
}
func fixture(t *testing.T) (string, Target) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	return dir, Target{Address: "t1", Created: time.Now().UnixMilli() - 100, PID: os.Getpid(), Cwd: dir}
}
func put(t *testing.T, name string, value any) {
	t.Helper()
	if e := os.MkdirAll(filepath.Dir(name), 0700); e != nil {
		t.Fatal(e)
	}
	b, e := json.Marshal(value)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(name, append(b, '\n'), 0600); e != nil {
		t.Fatal(e)
	}
}
func TestClaudeBoundByPIDCwdAndGeneration(t *testing.T) {
	home, who := fixture(t)
	who.Agent = "claude"
	meta := filepath.Join(home, ".claude", "sessions", fmt.Sprintf("%d.json", who.PID))
	file := filepath.Join(home, ".claude", "projects", "project", demoID+".jsonl")
	put(t, meta, map[string]any{"sessionId": demoID, "cwd": home, "pid": who.PID, "startedAt": who.Created, "status": "idle"})
	put(t, file, map[string]any{"type": "user", "sessionId": demoID, "message": map[string]string{"role": "user", "content": "ok"}})
	v := who.Read("", false)
	if !v.CanSend || len(v.Messages) != 1 || v.Messages[0].Text != "ok" || v.Binding == "" {
		t.Fatalf("%+v", v)
	}
	raw, _ := json.Marshal(v)
	if bytes.Contains(raw, []byte(demoID)) || bytes.Contains(raw, []byte("projects")) {
		t.Fatal("metadata leak")
	}
	if next := who.Read(v.Revision, false); !next.Available || next.Messages != nil {
		t.Fatal("re-read unchanged data")
	}
	stale := who
	stale.Created += 5000
	if stale.Read("", false).Available {
		t.Fatal("stale PID")
	}
	stale = who
	stale.Cwd = filepath.Join(home, "other")
	if stale.Read("", false).Available {
		t.Fatal("wrong workspace")
	}
	put(t, filepath.Join(home, ".claude", "projects", "other", demoID+".jsonl"), map[string]string{})
	if who.Read("", false).Available {
		t.Fatal("ambiguous file")
	}
}
func TestKimiPresenceUnique(t *testing.T) {
	home, who := fixture(t)
	who.Agent = "kimi"
	// Kimi normalizes the directory before hashing, including Windows drive paths.
	normalized := filepath.ToSlash(home)
	sum := sha256.Sum256([]byte(normalized))
	dir := filepath.Join(home, ".kimi-code", "sessions", fmt.Sprintf("wd_test_%x", sum[:6]), "session_"+demoID)
	put(t, filepath.Join(dir, "state.json"), map[string]string{"id": "session_" + demoID, "cwd": normalized})
	put(t, filepath.Join(dir, "agents", "main", "wire.jsonl"), map[string]string{"type": "metadata"})
	if who.Read("", false).Available {
		t.Fatal("guessed latest")
	}
	for _, suffix := range []string{"a", "b"} {
		put(t, filepath.Join(dir, "presence", fmt.Sprintf("%d-%s.json", who.PID, suffix)), map[string]any{"pid": who.PID, "startedAt": who.Created})
		if who.Read("", false).Available != (suffix == "a") {
			t.Fatal("presence count")
		}
	}
}

func TestCodexUniqueLock(t *testing.T) {
	home, who := fixture(t)
	who.Agent = "codex"
	hold := func(id string) {
		file := filepath.Join(home, ".codex", "thread-writer-locks", id+".lock")
		put(t, file, map[string]string{})
		f, err := os.Open(file)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { f.Close() })
	}
	hold(demoID)
	log := filepath.Join(home, ".codex", "sessions", "2026", "02", "14", "rollout-test-"+demoID+".jsonl")
	put(t, log, map[string]any{"type": "session_meta", "payload": map[string]string{"id": demoID, "cwd": home, "source": "cli"}})
	if !who.Read("", false).Available {
		t.Fatal("missing current process lock")
	}
	hold("22222222-abcd-4321-a456-111111111111")
	if who.Read("", false).Available {
		t.Fatal("ambiguous locks after /new")
	}
	marker := func(id string) { put(t, filepath.Join(home, ".codex", "tui-thread-reference-capabilities", id), nil) }
	marker(demoID)
	if !who.Read("", false).Available {
		t.Fatal("auxiliary lock hid the only interactive thread")
	}
	other := "22222222-abcd-4321-a456-111111111111"
	child := strings.Replace(log, demoID, other, 1)
	put(t, child, map[string]any{"type": "session_meta", "payload": map[string]any{"id": other, "source": map[string]any{"subagent": map[string]string{"other": "helper"}}}})
	if !who.Read("", false).Available {
		t.Fatal("background task hid interactive thread")
	}
	put(t, child, map[string]any{"type": "session_meta", "payload": map[string]string{"id": other, "source": "cli"}})
	if who.Read("", false).Available {
		t.Fatal("ignored another interactive writer")
	}
	if err := os.Remove(child); err != nil {
		t.Fatal(err)
	}
	marker(other)
	if who.Read("", false).Available {
		t.Fatal("exposed previous thread after /new before first prompt")
	}
}
