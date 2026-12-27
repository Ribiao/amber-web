package hc

import (
	"amber/internal/sysproxy"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// On Windows the installer adds this directory to the user's future PATH.
// An existing HC service can outlive that change or a per-shell Node manager.
func executable(program string) string {
	if runtime.GOOS == "windows" && program == "kimi" {
		if home, err := os.UserHomeDir(); err == nil {
			exe := filepath.Join(home, ".kimi-code", "bin", "kimi.exe")
			if st, err := os.Stat(exe); err == nil && st.Mode().IsRegular() {
				return exe
			}
		}
	}
	return program
}

// NewTab uses HC's argv and cwd fields. No shell interpolation or shell startup text.
func (c *Client) NewTab(program, folder string) error {
	params := map[string]any{"display": terminalDisplay()}
	if folder != "" {
		if !filepath.IsAbs(folder) || strings.ContainsAny(folder, "\r\n\x00") {
			return errors.New("工作区需要绝对路径")
		}
		params["cwd"] = folder
	}
	switch program {
	case "codex", "codex-chat", "claude-chat", "kimi-chat":
		agent := strings.TrimSuffix(program, "-chat")
		argv := []string{executable(agent)}
		if agent == "codex" {
			argv = append(argv, "--no-daemon")
		}
		params["argv"] = argv
		params["labels"] = map[string]string{"amber.chat": agent}
	case "claude", "kimi", "agy":
		params["argv"] = []string{executable(program)}
	case "shell":
	default:
		return errors.New("未知的程序")
	}
	if program != "shell" && c.probe != nil {
		if env := sysproxy.Agent(c.ctx, c.probe); len(env) > 0 {
			params["env"] = env
		}
	}
	return c.request(3, "terminal.run", params)
}

type terminalState struct {
	Address string
	Created int64 `json:"created_ms"`
	State   string
	Status  *struct{ State string }
}
type watchState struct {
	Created int64
	phase   string
	last    string
}
type watchEvent struct {
	Method string
	Params struct {
		Type, Terminal string
		Data           json.RawMessage
		Terminals      []terminalState
		Seq            uint64
	}
}
type alertFeed struct {
	client    *Client
	id        int64
	remaining []byte
	decoder   *json.Decoder
	tracked   map[string]*watchState
	seq       uint64
}

// Feed HC's credit-controlled notification channel to a streaming JSON decoder:
// records may share a frame or span multiple frames, including split UTF-8.
func (f *alertFeed) Read(p []byte) (int, error) {
	for len(f.remaining) == 0 {
		b, err := f.client.Read()
		if err != nil {
			return 0, err
		}
		if int64(binary.LittleEndian.Uint32(b)) != f.id {
			continue
		}
		if b[4] == 2 {
			return 0, io.EOF
		}
		if b[4] != 0 || len(b) == 9 {
			continue
		}
		if err = f.client.Stream(f.id, 1, b[5:9]); err != nil {
			return 0, err
		}
		f.remaining = b[9:]
	}
	n := copy(p, f.remaining)
	f.remaining = f.remaining[n:]
	return n, nil
}
func (f *alertFeed) seed(t terminalState) {
	if t.Created <= 0 || t.State == "finished" || t.Address == "" {
		return
	}
	w := &watchState{Created: t.Created}
	if t.Status != nil {
		w.phase = t.Status.State
	}
	f.tracked[t.Address] = w
}
func (f *alertFeed) reset(seq uint64, list []terminalState) {
	f.tracked = map[string]*watchState{}
	f.seq = seq
	for _, row := range list {
		f.seed(row)
	}
}

func (c *Client) subscribe() error {
	if err := c.request(8, "events.subscribe", map[string]any{}); err != nil {
		return err
	}
	b, err := c.Read()
	if err != nil {
		return err
	}
	var reply struct {
		ID     int
		Result struct {
			Channel   int64
			Seq       uint64
			Terminals []terminalState
		}
	}
	if binary.LittleEndian.Uint32(b) != 0 || b[4] != 0 || json.Unmarshal(b[9:], &reply) != nil || reply.ID != 8 || reply.Result.Channel <= 0 {
		return errors.New("HC 不支持事件订阅")
	}
	f := &alertFeed{client: c, id: reply.Result.Channel}
	f.reset(reply.Result.Seq, reply.Result.Terminals)
	f.decoder = json.NewDecoder(f)
	c.feed = f
	return nil
}

type activity struct {
	Address string
	Created int64
	Kind    string
}

func (f *alertFeed) apply(msg watchEvent) *activity {
	p := msg.Params
	if msg.Method == "missed" {
		f.reset(p.Seq, p.Terminals)
		return nil
	}
	if msg.Method != "event" || p.Seq <= f.seq {
		return nil
	}
	f.seq = p.Seq
	if p.Type == "created" || p.Type == "restarted" {
		var row terminalState
		if json.Unmarshal(p.Data, &row) == nil {
			f.seed(row)
		}
		return nil
	}
	w := f.tracked[p.Terminal]
	if w == nil {
		return nil
	}
	var kind string
	switch p.Type {
	case "removed":
		delete(f.tracked, p.Terminal)
	case "finished", "lost":
		delete(f.tracked, p.Terminal)
		var exit struct {
			Exit   *int `json:"exit_code"`
			Signal *int
			Reason string
		}
		if json.Unmarshal(p.Data, &exit) != nil {
			return nil
		}
		if p.Type == "lost" || (exit.Reason != "killed" && (exit.Signal != nil || exit.Exit != nil && *exit.Exit != 0)) {
			kind = "error"
		} else {
			kind = "finished"
		}
	case "status", "turn":
		var data struct {
			Status json.RawMessage
			State  string
		}
		if json.Unmarshal(p.Data, &data) != nil {
			return nil
		}
		state := data.State
		if p.Type == "status" {
			if len(data.Status) == 0 {
				return nil
			}
			if bytes.Equal(data.Status, []byte("null")) {
				w.phase = ""
				return nil
			}
			var status struct{ State string }
			if json.Unmarshal(data.Status, &status) != nil {
				return nil
			}
			state = status.State
		}
		prev := w.phase
		w.phase = state
		if state == prev {
			return nil
		}
		switch state {
		case "working":
			w.last = ""
		case "blocked", "error", "done":
			kind = state
		case "idle":
			if prev == "working" {
				kind = "done"
			} else if prev == "blocked" || prev == "error" {
				w.last = ""
			}
		}
	}
	if kind == "" || kind == w.last {
		return nil
	}
	w.last = kind
	return &activity{p.Terminal, w.Created, kind}
}

func (c *Client) KillTerminal(address string) error {
	if address == "" {
		return errors.New("请选择终端")
	}
	return c.request(5, "terminal.kill", map[string]any{"terminal": address})
}

// SendPrompt uses HC's draft and blocked-state checks. Never force input.
func (c *Client) SendPrompt(address, text string) error {
	return c.request(7, "terminal.send", map[string]any{"terminal": address, "text": text})
}
