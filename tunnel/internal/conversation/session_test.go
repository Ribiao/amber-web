package conversation

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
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

func codexSessionLine(t testing.TB, home string) string {
	t.Helper()
	data, err := json.Marshal(map[string]any{
		"type":    "session_meta",
		"payload": map[string]string{"id": demoID, "cwd": home, "source": "cli"},
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(data) + "\n"
}

func TestIncrementalUnchangedAndFallback(t *testing.T) {
	home, who := fixture(t)
	who.Agent = "codex"
	lockFile := filepath.Join(home, ".codex", "thread-writer-locks", demoID+".lock")
	put(t, lockFile, map[string]string{})
	lf, err := os.Open(lockFile)
	if err != nil {
		t.Fatal(err)
	}
	defer lf.Close()

	logFile := filepath.Join(home, ".codex", "sessions", "2026", "12", "29", "rollout-inc-"+demoID+".jsonl")
	put(t, logFile, map[string]any{"type": "session_meta", "payload": map[string]string{"id": demoID, "cwd": home, "source": "cli"}})
	appendRaw := func(raw string) {
		f, err := os.OpenFile(logFile, os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.WriteString(raw); err != nil {
			f.Close()
			t.Fatal(err)
		}
		f.Close()
	}
	appendRaw(`{"type":"event_msg","payload":{"type":"user_message","thread_id":"` + demoID + `","message":"first"}}` + "\n")

	v1 := who.Read("", false)
	if !v1.Available || v1.Unchanged || len(v1.Messages) != 1 || v1.Messages[0].Text != "first" {
		t.Fatalf("v1 unexpected: %+v", v1)
	}

	// 1. Append non-display record -> must prove unchanged without returning messages.
	appendRaw(`{"type":"response_item","payload":{"type":"function_call_output","output":"tool noise"}}` + "\n")
	v2 := who.Read(v1.Revision, false)
	if !v2.Available || !v2.Unchanged || v2.Messages != nil || v2.Revision == v1.Revision {
		t.Fatalf("v2 expected unchanged fast path: %+v", v2)
	}

	// 2. Append torn partial line -> still unchanged.
	partial := `{"type":"event_msg","payload":{"type":"agent_message","thread_id":"` + demoID + `","message":"second"}}`
	appendRaw(partial[:30])
	v3 := who.Read(v2.Revision, false)
	if !v3.Available || !v3.Unchanged || v3.Messages != nil {
		t.Fatalf("v3 expected unchanged on torn line: %+v", v3)
	}

	// 3. Complete the torn line into a visible message -> must fall back and return both messages.
	appendRaw(partial[30:] + "\n")
	v4 := who.Read(v3.Revision, false)
	if !v4.Available || v4.Unchanged || len(v4.Messages) != 2 || v4.Messages[1].Text != "second" {
		t.Fatalf("v4 expected full update with new message: %+v", v4)
	}

	// 4. Rewrite file in place (same/larger size, altered prefix) -> anchor mismatch must force full read.
	rewritten := codexSessionLine(t, home) +
		`{"type":"event_msg","payload":{"type":"user_message","thread_id":"` + demoID + `","message":"rewritten-long-content-1"}}` + "\n" +
		`{"type":"event_msg","payload":{"type":"agent_message","thread_id":"` + demoID + `","message":"rewritten-long-content-2"}}` + "\n" +
		`{"type":"response_item","payload":{"type":"function_call_output","output":"padding-to-exceed-previous-length-1234567890"}}` + "\n"
	if err := os.WriteFile(logFile, []byte(rewritten), 0600); err != nil {
		t.Fatal(err)
	}
	v5 := who.Read(v4.Revision, false)
	if !v5.Available || v5.Unchanged || len(v5.Messages) != 2 || v5.Messages[0].Text != "rewritten-long-content-1" {
		t.Fatalf("v5 expected fallback after rewrite: %+v", v5)
	}
}

func BenchmarkCodexReadUnchangedNonDisplayAppend(b *testing.B) {
	home := b.TempDir()
	b.Setenv("HOME", home)
	b.Setenv("USERPROFILE", home)
	who := Target{Address: "t1", Created: time.Now().UnixMilli() - 100, PID: os.Getpid(), Cwd: home, Agent: "codex"}
	lockFile := filepath.Join(home, ".codex", "thread-writer-locks", demoID+".lock")
	_ = os.MkdirAll(filepath.Dir(lockFile), 0700)
	_ = os.WriteFile(lockFile, []byte("{}\n"), 0600)
	lf, err := os.Open(lockFile)
	if err != nil {
		b.Fatal(err)
	}
	defer lf.Close()
	logFile := filepath.Join(home, ".codex", "sessions", "2026", "12", "29", "rollout-bench-"+demoID+".jsonl")
	_ = os.MkdirAll(filepath.Dir(logFile), 0700)
	var buf bytes.Buffer
	buf.WriteString(codexSessionLine(b, home))
	tool := strings.Repeat("source line for benchmark test ", 30)
	for i := 0; i < 1800; i++ {
		if i%18 == 0 {
			fmt.Fprintf(&buf, `{"type":"event_msg","payload":{"type":"agent_message","thread_id":"%s","message":"msg-%d"}}`+"\n", demoID, i)
		} else {
			fmt.Fprintf(&buf, `{"type":"response_item","payload":{"type":"function_call_output","output":"%s"}}`+"\n", tool)
		}
	}
	_ = os.WriteFile(logFile, buf.Bytes(), 0600)
	initial := who.Read("", false)
	if !initial.Available || len(initial.Messages) != 100 {
		b.Fatalf("setup failed: avail=%v msgs=%d", initial.Available, len(initial.Messages))
	}
	f, _ := os.OpenFile(logFile, os.O_WRONLY|os.O_APPEND, 0600)
	_, _ = f.WriteString(`{"type":"event_msg","payload":{"type":"token_count","input_tokens":100}}` + "\n")
	f.Close()

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		v := who.Read(initial.Revision, false)
		if !v.Unchanged {
			b.Fatal("expected unchanged fast path")
		}
	}
}

func TestWatchFileNotifiesAndCancels(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("OS file watch only on darwin/linux")
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "chat.jsonl")
	if err := os.WriteFile(file, []byte("init\n"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hits := make(chan struct{}, 4)
	done := make(chan struct{})
	go func() {
		defer close(done)
		WatchFile(ctx, file, func() {
			select {
			case hits <- struct{}{}:
			default:
			}
		})
	}()
	time.Sleep(30 * time.Millisecond)
	start := time.Now()
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString("{\"msg\":1}\n")
	f.Close()

	select {
	case <-hits:
		if dt := time.Since(start); dt > 500*time.Millisecond {
			t.Fatalf("watch notification too slow: %v", dt)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for WatchFile notification")
	}

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("WatchFile did not exit promptly after cancel")
	}
}
