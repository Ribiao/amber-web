// Package conversation provides a read-only projection of live local CLI sessions.
// The caller supplies an HC snapshot, never a client-provided log path or session ID.
package conversation

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Target struct {
	New                 bool
	Address, Agent, Cwd string
	Created             int64
	PID                 int
}
type View struct {
	Available bool      `json:"available"`
	Binding   string    `json:"binding,omitempty"`
	Revision  string    `json:"revision,omitempty"`
	Unchanged bool      `json:"unchanged,omitempty"`
	Reason    string    `json:"reason,omitempty"`
	Messages  []Message `json:"messages,omitempty"`
	Truncated bool      `json:"truncated,omitempty"`
	CanSend   bool      `json:"canSend"`
	filePath  string
}

// FilePath returns the server-local verified transcript path when available.
// It is never serialized to JSON or exposed to browser clients.
func (v View) FilePath() string { return v.filePath }

type source struct {
	id, file string
	ready    bool
	codex    *codexMeta
}

var uuid = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
var errUnbound = errors.New("unbound")

func unavailable(why string) View { return View{Reason: why} }
func sameDir(a, b string) bool {
	if !filepath.IsAbs(a) || !filepath.IsAbs(b) {
		return false
	}
	a, b = filepath.Clean(a), filepath.Clean(b)
	return a == b || runtime.GOOS == "windows" && strings.EqualFold(a, b)
}
func metadata(root *os.Root, name string, dst any) bool {
	f, err := regular(root, name)
	if err != nil {
		return false
	}
	defer f.Close()
	return json.NewDecoder(io.LimitReader(f, 1<<20)).Decode(dst) == nil
}
func regular(root *os.Root, name string) (*os.File, error) {
	name = filepath.FromSlash(name)
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errUnbound
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	if now, err := f.Stat(); err != nil || !os.SameFile(info, now) {
		f.Close()
		return nil, errUnbound
	}
	return f, nil
}
func one(root *os.Root, pattern string) string {
	matches, err := fs.Glob(root.FS(), pattern)
	if err != nil || len(matches) != 1 {
		return ""
	}
	return matches[0]
}
func (t Target) fresh(start int64) bool {
	return start >= t.Created-3000 && start <= time.Now().UnixMilli()+3000
}

func (t Target) locate(root *os.Root) source {
	switch t.Agent {
	case "claude":
		var m struct {
			PID                    int
			SessionID, Cwd, Status string
			StartedAt              int64
		}
		if !metadata(root, fmt.Sprintf("sessions/%d.json", t.PID), &m) || m.PID != t.PID || !t.fresh(m.StartedAt) || !sameDir(m.Cwd, t.Cwd) || !uuid.MatchString(m.SessionID) {
			return source{}
		}
		return source{m.SessionID, one(root, "projects/*/"+m.SessionID+".jsonl"), m.Status == "idle" || m.Status == "done", nil}
	case "kimi":
		// Kimi scopes sessions to a workspace with a SHA-256 suffix. The name
		// alone is not proof: also verify presence, state and the active PID.
		sum := sha256.Sum256([]byte(filepath.ToSlash(t.Cwd)))
		p := one(root, fmt.Sprintf("sessions/wd_*_%x/session_*/presence/%d-*.json", sum[:6], t.PID))
		var m struct {
			PID       int
			StartedAt int64
		}
		if p == "" || !metadata(root, p, &m) || m.PID != t.PID || !t.fresh(m.StartedAt) {
			return source{}
		}
		dir := path.Dir(path.Dir(p))
		var st struct {
			ID, Cwd  string
			Archived bool
		}
		if !metadata(root, dir+"/state.json", &st) || st.Archived || !sameDir(st.Cwd, t.Cwd) || st.ID != path.Base(dir) || !uuid.MatchString(strings.TrimPrefix(st.ID, "session_")) {
			return source{}
		}
		return source{st.ID, dir + "/agents/main/wire.jsonl", true, nil}
	case "codex":
		id, name := writer(root, t.PID)
		if !uuid.MatchString(id) {
			return source{}
		}
		if name == "" {
			files, err := fs.Glob(root.FS(), "sessions/????/??/??/rollout-*-"+id+".jsonl")
			if err != nil || len(files) > 1 {
				return source{}
			}
			if len(files) == 0 {
				// The first prompt has no rollout yet, but must still target one writer.
				return source{id: id, ready: true}
			}
			name = files[0]
		}
		var m codexMeta
		if !metadata(root, name, &m) || !m.matches(id, t.Cwd) {
			return source{}
		}
		return source{id, name, true, &m}
	}
	return source{}
}

func (t Target) Read(previous string, sendOnly bool) View {
	dir := map[string]string{"codex": ".codex", "claude": ".claude", "kimi": ".kimi-code"}[t.Agent]
	if dir == "" {
		return unavailable("此程序暂用终端查看和回复。")
	}
	if t.PID <= 0 || t.Created <= 0 || !filepath.IsAbs(t.Cwd) {
		return unavailable("等待终端报告当前进程…")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return unavailable("无法定位当前用户目录。")
	}
	root, err := os.OpenRoot(filepath.Join(home, dir))
	if err != nil {
		return unavailable("尚未找到本机的会话记录。")
	}
	defer root.Close()
	s := t.locate(root)
	// Some CLIs create the first transcript only after receiving a prompt.
	// Only HC launches explicitly marked as fresh chat sessions may bootstrap.
	if s.file == "" && t.New && (t.Agent == "kimi" || s.ready) {
		key := fmt.Sprintf("start-%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%d/%s/%s", t.Address, t.Created, t.PID, t.Agent, s.id))))
		return View{Available: true, Binding: key, Revision: key, CanSend: true}
	}
	if s.file == "" {
		if t.Agent == "codex" {
			return unavailable("无法唯一确认 Codex 会话。请回终端，或新建独立的 Codex 对话。")
		}
		if t.Agent == "kimi" {
			return unavailable("没有匹配的 Kimi 在线记录。请先在终端发一条消息，旧版 Kimi 可能需要升级。")
		}
		return unavailable("尚未确认当前会话。请先在终端发送第一条消息。")
	}
	f, err := regular(root, s.file)
	if err != nil {
		return unavailable("等待首条对话记录…")
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return unavailable("会话记录暂不可用。")
	}
	binding := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%d/%s/%s", t.Address, t.Created, t.PID, t.Agent, s.id))))
	completeEnd, anchor := completeTailAnchor(f, st.Size())
	v := View{
		Available: true,
		Binding:   binding,
		CanSend:   s.ready,
		Revision:  fmt.Sprintf("%s-%x-%x-%x-%x", binding, st.Size(), st.ModTime().UnixNano(), completeEnd, anchor),
		filePath:  filepath.Join(root.Name(), filepath.FromSlash(s.file)),
	}
	if sendOnly || previous == v.Revision {
		return v
	}
	if tailHasNoVisible(f, st.Size(), completeEnd, previous, binding, t.Agent, s.id) {
		v.Unchanged = true
		return v
	}
	v.Messages, v.Truncated, err = readMessages(f, st.Size(), t.Agent, s.id)
	if err == nil && s.codex != nil && !v.Truncated {
		v.inherit(root, s.codex, window-st.Size())
	}
	if err != nil {
		return unavailable("记录正在变化，请稍后重试。")
	}
	return v
}

// Work from the end. Never parse a torn first/last JSON record, and put
// independent bounds on bytes read, visible text and rendered messages.
const window = 2 << 20

var readBufPool = sync.Pool{
	New: func() any {
		b := make([]byte, window)
		return &b
	},
}

// completeTailAnchor locates the end of the last complete newline-terminated
// record (up to 4 KiB back from size) and hashes the 64 bytes ending there.
// Used solely for stateless append verification; any ambiguity returns 0.
func completeTailAnchor(f io.ReaderAt, size int64) (int64, uint64) {
	if size <= 0 {
		return 0, 0
	}
	probe := min(size, int64(4096))
	var buf [4096]byte
	if _, err := f.ReadAt(buf[:probe], size-probe); err != nil {
		return 0, 0
	}
	idx := bytes.LastIndexByte(buf[:probe], '\n')
	if idx < 0 {
		return 0, 0
	}
	completeEnd := size - probe + int64(idx) + 1
	anchorLen := min(completeEnd, int64(64))
	var anchorBuf [64]byte
	if _, err := f.ReadAt(anchorBuf[:anchorLen], completeEnd-anchorLen); err != nil {
		return 0, 0
	}
	sum := sha256.Sum256(anchorBuf[:anchorLen])
	return completeEnd, binary.LittleEndian.Uint64(sum[:8])
}

// tailHasNoVisible proves without server-side state that the file grew
// monotonically from previous completeEnd (verified by its 64-byte anchor)
// and that the appended complete records contain zero displayable messages.
func tailHasNoVisible(f io.ReaderAt, size, completeEnd int64, previous, binding, agent, id string) bool {
	rest, ok := strings.CutPrefix(previous, binding+"-")
	if !ok {
		return false
	}
	parts := strings.Split(rest, "-")
	if len(parts) != 4 {
		return false
	}
	prevEnd, err1 := strconv.ParseInt(parts[2], 16, 64)
	prevAnchor, err2 := strconv.ParseUint(parts[3], 16, 64)
	if err1 != nil || err2 != nil || prevEnd <= 0 || prevEnd > completeEnd || completeEnd > size {
		return false
	}
	delta := completeEnd - prevEnd
	if delta > window {
		return false
	}
	anchorLen := min(prevEnd, int64(64))
	var anchorBuf [64]byte
	if _, err := f.ReadAt(anchorBuf[:anchorLen], prevEnd-anchorLen); err != nil {
		return false
	}
	if anchorBuf[anchorLen-1] != '\n' {
		return false
	}
	sum := sha256.Sum256(anchorBuf[:anchorLen])
	if binary.LittleEndian.Uint64(sum[:8]) != prevAnchor {
		return false
	}
	if delta == 0 {
		// Only an incomplete trailing line was appended; visible tail is unchanged.
		return true
	}
	var tail []byte
	var pooled *[]byte
	if delta <= 4096 {
		var stack [4096]byte
		tail = stack[:delta]
	} else {
		pooled = readBufPool.Get().(*[]byte)
		defer readBufPool.Put(pooled)
		tail = (*pooled)[:delta]
	}
	if _, err := f.ReadAt(tail, prevEnd); err != nil {
		return false
	}
	for len(tail) > 0 {
		i := bytes.IndexByte(tail, '\n')
		if i < 0 {
			return false
		}
		if parse(agent, id, tail[:i]).Text != "" {
			return false
		}
		tail = tail[i+1:]
	}
	return true
}

func readMessages(f io.ReaderAt, size int64, agent, id string) ([]Message, bool, error) {
	return readPart(f, size, agent, id, window, 0)
}

func readPart(f io.ReaderAt, size int64, agent, id string, limit, exclusive int64) ([]Message, bool, error) {
	start := max(int64(0), size-limit)
	n := size - start
	var buf []byte
	if n <= window {
		pooled := readBufPool.Get().(*[]byte)
		defer readBufPool.Put(pooled)
		buf = (*pooled)[:n]
	} else {
		buf = make([]byte, n)
	}
	if _, err := f.ReadAt(buf, start); err != nil {
		return nil, false, err
	}
	if start > 0 {
		_, buf, _ = bytes.Cut(buf, []byte{'\n'})
	}
	end := bytes.LastIndexByte(buf, '\n')
	if exclusive > 0 && (end <= 0 || end != len(buf)-1) {
		return nil, true, errUnbound
	}
	messages := []Message{}
	budget := 128 << 10
	for end > 0 {
		i := bytes.LastIndexByte(buf[:end], '\n')
		line := buf[i+1 : end]
		end = i
		if exclusive > 0 {
			var position struct{ Ordinal *int64 }
			if json.Unmarshal(line, &position) != nil || position.Ordinal == nil || *position.Ordinal != exclusive-1 {
				return nil, true, errUnbound
			}
			exclusive--
		}
		m := parse(agent, id, line)
		if m.Text == "" {
			continue
		}
		if len(messages) >= 100 || len(m.Text) > budget {
			if len(messages) == 0 {
				messages = append(messages, Message{Role: m.Role, Text: "（消息过长，请在终端查看）"})
			}
			start = 1
			break
		}
		budget -= len(m.Text)
		messages = append(messages, m)
	}
	for i, j := 0, len(messages)-1; i < j; i, j = i+1, j-1 {
		messages[i], messages[j] = messages[j], messages[i]
	}
	return messages, start > 0, nil
}

// Codex can keep non-interactive subagent locks, even before transcripts exist.
// A /new creates another TUI marker before its first message. Never prefer
// the only populated log, the newest file, or a directory match alone.
func primaryWriter(root *os.Root, held map[string]bool) string {
	if len(held) > 16 {
		return ""
	}
	primary := ""
	for id := range held {
		if len(held) == 1 {
			return id
		}
		info, err := root.Lstat(filepath.Join("tui-thread-reference-capabilities", id))
		if errors.Is(err, fs.ErrNotExist) {
			// Ignore another transcript only when explicitly identified as a subagent.
			files, e := fs.Glob(root.FS(), "sessions/????/??/??/rollout-*-"+id+".jsonl")
			if e != nil || len(files) > 1 {
				return ""
			}
			if len(files) == 1 {
				var m struct {
					Type    string
					Payload struct {
						ID     string
						Source struct{ Subagent any }
					}
				}
				if !metadata(root, files[0], &m) || m.Type != "session_meta" || m.Payload.ID != id || m.Payload.Source.Subagent == nil {
					return ""
				}
			}
			continue
		}
		if err != nil || !info.Mode().IsRegular() || primary != "" {
			return ""
		}
		primary = id
	}
	return primary
}
