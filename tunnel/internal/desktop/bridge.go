package desktop

import (
	"amber/hc"
	"amber/internal/access"
	"amber/internal/conversation"
	"amber/internal/projectfs"
	"amber/internal/update"
	"amber/internal/workspacefs"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type server struct {
	auth                            *access.Manager
	external                        bool
	allow                           func(string) bool
	host, bin, session, share, apps string
	folders                         workspacefs.Browser
	projects                        *projectfs.Registry
	control                         control
	updates                         *update.Manager
	events                          eventHub
	panes                           *PaneGroups
	workspaces                      *Workspaces
}
type action struct {
	Op, Address, Program, Folder, Text string
	Binding, Revision                  string
	Created                            int64
	Cols, Rows, Count                  int
	Output                             string
	DeferOutput                        bool
}
type foreground struct {
	PID       int
	Name, Cwd string
	Argv      []string
}
type terminal struct {
	Turn                             uint64
	Address, Name, Title, Cwd, State string
	PID                              int
	Created                          int64 `json:"created_ms"`
	Labels                           map[string]string
	Status                           *struct{ App, State string }
	Foreground                       *foreground
	Argv                             []string
}
type tab struct {
	Address, Title, Group, Folder, Program, State string
	Agent                                         string
	StartFolder                                   string `json:",omitempty"`
	Created                                       int64
}

var identifier = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$")

func first(options ...string) string {
	for _, s := range options {
		if s != "" {
			return s
		}
	}
	return ""
}
func executableName(name string, args []string) string {
	if name == "" && len(args) > 0 {
		name = args[0]
	}
	base := func(s string) string {
		name := strings.TrimPrefix(filepath.Base(s), "-")
		switch strings.ToLower(filepath.Ext(name)) {
		case ".exe", ".cmd", ".bat", ".js":
			name = strings.TrimSuffix(name, filepath.Ext(name))
		}
		return name
	}
	tool := base(name)
	if (tool == "node" || tool == "nodejs" || tool == "bun") && len(args) > 1 {
		tool = base(args[1])
	}
	return tool
}

func program(name, app string, args []string) string {
	tool := executableName(name, args)
	switch tool {
	case "codex", "claude", "gemini", "opencode", "aider":
		for i, s := range args {
			if s == "--" {
				break
			}
			value := ""
			if (s == "--model" || s == "-m") && i+1 < len(args) {
				value = args[i+1]
			}
			if strings.HasPrefix(s, "--model=") {
				value = strings.TrimPrefix(s, "--model=")
			}
			if identifier.MatchString(value) && !strings.HasPrefix(strings.ToLower(value), "sk-") {
				return value
			}
		}
	default:
		if identifier.MatchString(app) {
			return app
		}
	}
	if identifier.MatchString(tool) {
		return tool
	}
	return "Shell"
}

func agentName(name string) string {
	switch strings.ToLower(strings.TrimSuffix(strings.TrimSpace(name), ".js")) {
	case "kimi-code", "kimi":
		return "kimi"
	case "claude-code", "claude":
		return "claude"
	case "codex":
		return "codex"
	case "gemini":
		return "gemini"
	case "opencode":
		return "opencode"
	case "aider":
		return "aider"
	case "agy", "antigravity", "antigravity-cli":
		return "antigravity"
	}
	return ""
}

// The browser never receives raw argv, environment, screen text or arbitrary labels from a list.
func (t terminal) tab() tab {
	start := t.Cwd
	var name, app string
	if t.Foreground != nil {
		name = t.Foreground.Name
		t.Argv = t.Foreground.Argv
		t.Cwd = first(t.Foreground.Cwd, t.Cwd)
	}
	if t.Status != nil {
		app = t.Status.App
		t.State = first(t.Status.State, t.State)
	}
	title := first(t.Labels["ovis.pane"], t.Labels["ovis.tab"], t.Name, t.Title)
	tool := program(name, app, t.Argv)
	agent := agentName(app)
	if agent == "" {
		agent = agentName(executableName(name, t.Argv))
	}
	return tab{Address: t.Address, Title: title, Group: first(t.Labels["ovis.workspace"], t.Labels["herdr.space"]), Folder: t.Cwd, StartFolder: start, Program: tool, State: t.State, Created: t.Created, Agent: agent}
}
func (a action) matches(t terminal) bool {
	return a.Address != "" && a.Address == t.Address && a.Created > 0 && a.Created == t.Created && t.State != "finished"
}

func call(c *hc.Client, request error, id int, dest any) error {
	if request != nil {
		return request
	}
	p, err := c.Read()
	if err != nil {
		return err
	}
	var reply struct {
		ID     int
		Result json.RawMessage
		Error  *struct {
			Message string
			Data    struct{ Kind string }
		}
	}
	if binary.LittleEndian.Uint32(p) != 0 || p[4] != 0 || json.Unmarshal(p[9:], &reply) != nil || reply.ID != id {
		return errors.New("HC 响应不匹配")
	}
	if reply.Error != nil {
		if id == 3 && (reply.Error.Data.Kind == "spawn_failed" || strings.Contains(reply.Error.Message, "program not found")) {
			return errors.New("HC 无法启动程序，请检查是否安装并可由后台服务直接运行")
		}
		return errors.New("HC 请求失败，请检查终端、目录或程序")
	}
	return json.Unmarshal(reply.Result, dest)
}
func list(c *hc.Client) ([]terminal, error) {
	var result struct{ Terminals []terminal }
	err := call(c, c.List(), 2, &result)
	return result.Terminals, err
}
func verify(c *hc.Client, a action) error {
	rows, err := list(c)
	if err != nil {
		return err
	}
	for _, t := range rows {
		if a.matches(t) {
			return nil
		}
	}
	return errors.New("原终端已结束或发生变更")
}
func run(c *hc.Client, a action) (any, error) {
	switch a.Op {
	case "list":
		rows, err := list(c)
		if err != nil {
			return nil, err
		}
		out := make([]tab, 0, len(rows))
		for _, t := range rows {
			if t.State != "finished" {
				out = append(out, t.tab())
			}
		}
		return out, nil
	case "chat":
		return lookupChat(c, a)
	case "new":
		var t terminal
		if err := call(c, c.NewTab(a.Program, a.Folder), 3, &t); err != nil {
			return nil, err
		}
		return t.tab(), nil
	case "kill":
		if err := verify(c, a); err != nil {
			return nil, err
		}
		var t terminal
		return true, call(c, c.KillTerminal(a.Address), 5, &t)
	}
	return nil, errors.New("不支持此操作")
}
func (s *server) api(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST only", 405)
		return
	}
	var req struct {
		action
		IncludePanes bool
		Change       *paneChange
		Edit         *workspaceEdit
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxWorkspaceBytes)).Decode(&req) != nil {
		http.Error(w, "请求格式错误", 400)
		return
	}
	a := req.action
	if a.Op == "workspaces" {
		if s.workspaces == nil || req.Edit == nil {
			http.Error(w, "不支持工作区操作", 400)
			return
		}
		a = action{Op: "list"}
	} else if a.Op == "panes" {
		if s.panes == nil || req.Change == nil {
			http.Error(w, "不支持此分屏操作", 400)
			return
		}
		// Use the normal HC listing for generation checks. Layout changes
		// are Amber-only and must never become HC control messages.
		a = action{Op: "list"}
	}
	var result any
	var err error
	if a.Op == "chat" || a.Op == "chat-send" {
		result, err = s.chat(r.Context(), a)
	} else {
		result, err = s.request(r.Context(), a)
	}
	if err != nil && (req.Op == "list" || req.Op == "chat" && !errors.Is(err, errChatTargetChanged)) {
		// Failed reads can retry unless the terminal generation changed. Conflicts on
		// mutations use 409 and are never blindly replayed.
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	if err == nil && req.Op == "workspaces" {
		result, err = s.workspaces.snapshot(result.([]tab), req.Edit)
	} else if err == nil && a.Op == "list" && (req.Op == "panes" || req.IncludePanes) {
		var change *paneChange
		if req.Op == "panes" {
			change = req.Change
		}
		var groups [][]string
		if s.panes != nil {
			groups, err = s.panes.snapshot(result.([]tab), change)
		}
		if change != nil {
			result = true
		} else if s.panes != nil || s.workspaces != nil {
			snapshot := map[string]any{"tabs": result, "groups": groups}
			if s.workspaces != nil && err == nil {
				state, readErr := s.workspaces.snapshot(result.([]tab), nil)
				if readErr != nil {
					snapshot["workspaceError"] = readErr.Error()
				} else {
					snapshot["workspaces"] = state
				}
			}
			result = snapshot
		}
	}
	if err != nil {
		http.Error(w, err.Error(), 409)
		return
	}
	if a.Op == "list" {
		// Older servers close unknown control messages. Advertise support
		// on the list request that precedes both kinds of WebSocket.
		w.Header().Set("Amber-Resume", "1")
		w.Header().Set("Amber-Resources", "1")
		w.Header().Set("Amber-Surface-Preload", "1")
		if runtime.GOOS == "darwin" || runtime.GOOS == "linux" {
			w.Header().Set("Amber-Chat-Watch", "1")
		}
	}
	writeJSON(w, r, http.StatusOK, result)
}

// A single, client-initiated liveness check after a network change or
// resume. This message never reaches HC or the terminal byte stream.
func replyProbe(ctx context.Context, ws *websocket.Conn) error {
	write, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	return ws.Write(write, websocket.MessageText, []byte(`"alive"`))
}

func (s *server) socket(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(16 << 10)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if r.URL.Path == "/events" {
		// The event channel still accepts no workspace or terminal actions.
		ws.SetReadLimit(256)
		chatSignals := make(chan signal, 4)
		go func() {
			defer cancel()
			var stopChat context.CancelFunc
			defer func() {
				if stopChat != nil {
					stopChat()
				}
			}()
			for {
				kind, data, err := ws.Read(ctx)
				var msg struct {
					Op      string
					Address string
					Created int64
				}
				if err != nil || kind != websocket.MessageText || json.Unmarshal(data, &msg) != nil {
					return
				}
				switch msg.Op {
				case "probe":
					err = replyProbe(ctx, ws)
				case "resources":
					sample := hostResources.sample(time.Now(), readResources)
					write, stop := context.WithTimeout(ctx, 5*time.Second)
					err = wsjson.Write(write, ws, map[string]resources{"resources": sample})
					stop()
				case "watch-chat":
					if stopChat != nil {
						stopChat()
						stopChat = nil
					}
					if msg.Address != "" && msg.Created > 0 {
						wctx, wcancel := context.WithCancel(ctx)
						stopChat = wcancel
						addr, created := msg.Address, msg.Created
						go func() {
							path := s.chatFile(wctx, addr, created)
							if path == "" || wctx.Err() != nil {
								return
							}
							conversation.WatchFile(wctx, path, func() {
								select {
								case chatSignals <- signal{addr, "chat"}:
								default:
								}
							})
						}()
					}
				default:
					return
				}
				if err != nil {
					return
				}
			}
		}()
		spacesChanged := s.workspaces.watch()
		events, unsub := s.subscribe()
		defer unsub()
		changed := s.panes.watch()
		for {
			var msg signal
			var ok bool
			select {
			case <-ctx.Done():
				return
			case msg = <-chatSignals:
			case <-spacesChanged:
				spacesChanged = s.workspaces.watch()
				msg = signal{"", "workspaces"}
			case <-changed:
				changed = s.panes.watch()
				msg = signal{"", "panes"}
			case msg, ok = <-events:
				if !ok {
					return
				}
			}
			write, stop := context.WithTimeout(ctx, 5*time.Second)
			err := wsjson.Write(write, ws, msg)
			stop()
			if err != nil {
				return
			}
		}
	}
	// Only terminal attachments need an initial message. Events subscribe
	// immediately after the common NetBird and same-origin checks.
	var a action
	initial, done := context.WithTimeout(ctx, 5*time.Second)
	err = wsjson.Read(initial, ws, &a)
	done()
	if err != nil || a.Address == "" || a.Created <= 0 || a.Cols < 2 || a.Cols > 1024 || a.Rows < 1 || a.Rows > 1024 {
		ws.Close(websocket.StatusPolicyViolation, "invalid terminal")
		return
	}
	c := hc.NewClient()
	defer c.Close()
	timeout := time.AfterFunc(15*time.Second, c.Close)
	defer timeout.Stop()
	if c.ConnectLocal(s.bin, s.session) != nil {
		return
	}

	if verify(c, a) != nil {
		ws.Close(4004, "terminal changed")
		return
	}
	var result struct {
		Channel   int64
		Automatic bool `json:"automatic_input"`
		Terminal  terminal
	}
	if call(c, c.Attach(a.Address, a.Cols, a.Rows), 4, &result) != nil || result.Channel <= 0 || !a.matches(result.Terminal) {
		ws.Close(4004, "attach failed")
		return
	}
	timeout.Stop()
	output, ready := negotiateOutput(a)
	defer output.close()
	if wsjson.Write(ctx, ws, ready) != nil {
		return
	}
	ws.SetReadLimit(256 << 10)
	var pending atomic.Int64
	channel := result.Channel
	go func() {
		defer cancel()
		defer c.Close()
		for {
			typ, b, err := ws.Read(ctx)
			if err != nil {
				return
			}
			if typ == websocket.MessageBinary {
				if c.Stream(channel, 0, b) != nil {
					return
				}
				continue
			}
			var msg action
			if len(b) > 1024 || json.Unmarshal(b, &msg) != nil {
				return
			}
			var frame [4]byte
			switch msg.Op {
			case "probe":
				if replyProbe(ctx, ws) != nil {
					return
				}
			case "enableOutput":
				if output == nil || !a.DeferOutput || msg.Output != outputZstd || output.enabled.Swap(true) {
					return
				}
			case "automatic":
				if c.AutomaticInput(channel, result.Automatic, []byte(msg.Text)) != nil {
					return
				}
			case "credit":
				if msg.Count <= 0 || pending.Add(-int64(msg.Count)) < 0 {
					return
				}
				binary.LittleEndian.PutUint32(frame[:], uint32(msg.Count))
				if c.Stream(channel, 1, frame[:]) != nil {
					return
				}
			case "size":
				if msg.Cols < 2 || msg.Cols > 1024 || msg.Rows < 1 || msg.Rows > 1024 {
					return
				}
				binary.LittleEndian.PutUint16(frame[:], uint16(msg.Cols))
				binary.LittleEndian.PutUint16(frame[2:], uint16(msg.Rows))
				if c.Stream(channel, 3, frame[:]) != nil {
					return
				}
			default:
				return
			}
		}
	}()
	var joined []byte
	for {
		p, err := c.Read()
		if err != nil {
			return
		}
		if int64(binary.LittleEndian.Uint32(p)) != channel {
			continue
		}
		if p[4] == 2 {
			ws.Close(4001, "terminal closed")
			return
		}
		if p[4] != 0 || len(p) == 9 {
			continue
		}
		data := p[9:]
		// The local adapter often delivers many ~1 KiB fragments from one
		// write. Drain only data already in its reader, never hold a small
		// interactive reply or introduce a batching timer.
		const fragment = 512
		if len(data) >= fragment && len(data) <= outputChunk-fragment {
			if joined == nil {
				joined = make([]byte, outputChunk)
			}
			if n := c.DrainBufferedOutput(channel, joined[len(data):], fragment); n > 0 {
				copy(joined, data)
				data = joined[:len(data)+n]
			}
		}
		for len(data) > 0 {
			n := min(len(data), outputChunk)
			// HC credit and the unread cap are always in original bytes.
			if pending.Add(int64(n)) > 2<<20 {
				return
			}
			if ws.Write(ctx, websocket.MessageBinary, output.pack(data[:n])) != nil {
				return
			}
			data = data[n:]
		}
	}
}
