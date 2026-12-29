package desktop

import (
	"amber/hc"
	"amber/internal/conversation"
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
)

// Never serialize HC records as a chat response. Only the projection leaves
// this process. The launch argv and status must agree for direct input.
type chatSnapshot struct{ terminal terminal }

var errChatTargetChanged = errors.New("终端已变化，请重新打开对话")

func lookupChat(c *hc.Client, a action) (chatSnapshot, error) {
	rows, err := list(c)
	if err != nil {
		return chatSnapshot{}, err
	}
	for _, t := range rows {
		if a.matches(t) && t.State == "live" {
			return chatSnapshot{t}, nil
		}
	}
	return chatSnapshot{}, errChatTargetChanged
}

func (s chatSnapshot) view(previous string, sendOnly bool) conversation.View {
	t := s.terminal
	if t.Foreground == nil || t.Foreground.PID <= 0 {
		return conversation.View{Reason: "正在确认终端前台进程…"}
	}
	tab := t.tab()
	target := conversation.Target{Address: t.Address, Agent: tab.Agent, Cwd: tab.Folder, Created: t.Created, PID: t.Foreground.PID}
	target.New = t.Turn == 0 && tab.Agent != "" && t.Labels["amber.chat"] == tab.Agent && (tab.Agent == "claude" || t.Status != nil && t.Status.State == "idle")
	v := target.Read(previous, sendOnly)
	// A shell that launched an agent can return to a prompt. Allow reading
	// there, but never submit chat text to a shell or a background task.
	direct := t.PID == t.Foreground.PID && agentName(executableName("", t.Argv)) == tab.Agent
	ready := tab.Agent == "claude" && t.Status == nil // native Claude session status also checked
	if t.Status != nil {
		ready = agentName(t.Status.App) == tab.Agent && (t.Status.State == "idle" || t.Status.State == "done")
	}
	v.CanSend = v.CanSend && direct && ready
	if v.Available && !v.CanSend {
		v.Reason = "请在终端中继续操作"
		if tab.State == "working" {
			v.Reason = "正在回复…"
		}
		if tab.State == "blocked" {
			v.Reason = "需要确认，请回到终端处理"
		}
	}
	return v
}

// Only exact, parameterless native actions. Keep shell input and free-form
// command arguments out of the chat endpoint.
func nativeCommand(agent, text string) bool {
	switch text {
	case "/resume", "/model", "/compact":
		return agent == "codex" || agent == "claude" || agent == "kimi"
	case "/status":
		return agent == "codex" || agent == "claude"
	case "/new", "/fork":
		return agent == "codex"
	}
	return false
}

func validPrompt(s string) bool {
	t := strings.TrimSpace(s)
	if t == "" || len(s) > 16<<10 || strings.HasPrefix(t, "/") || strings.HasPrefix(t, "!") {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return false
		}
	}
	return true
}

func (s *server) chat(parent context.Context, a action) (any, error) {
	if a.Op == "chat" {
		snapshot, err := s.request(parent, a)
		if err != nil {
			return nil, err
		}
		return snapshot.(chatSnapshot).view(a.Revision, false), nil
	}
	if !validPrompt(a.Text) && !strings.HasPrefix(a.Text, "/") {
		return nil, errors.New("请发送普通文本，命令请在终端中执行")
	}
	if a.Binding == "" || a.Revision == "" {
		return nil, errors.New("请先刷新对话")
	}
	// HC may wait for an unfinished draft. Never block the workspace control
	// connection or retry a delivery whose result is unknown.
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	c := hc.NewClient()
	defer c.Close()
	stop := context.AfterFunc(ctx, c.Close)
	defer stop()
	if err := c.ConnectLocal(s.bin, s.session); err != nil {
		return nil, errors.New("无法连接本机 HC")
	}
	snapshot, err := lookupChat(c, a)
	if err != nil {
		return nil, err
	}
	if !validPrompt(a.Text) && !nativeCommand(snapshot.terminal.tab().Agent, a.Text) {
		return nil, errors.New("请在终端中执行此命令")
	}
	v := snapshot.view("", true)
	if !v.CanSend || v.Binding != a.Binding || v.Revision != a.Revision {
		return nil, errors.New("会话或状态已变化，请核对后再发送")
	}
	var reply struct{ Turn uint64 }
	if ctx.Err() != nil || call(c, c.SendPrompt(a.Address, a.Text), 7, &reply) != nil {
		return nil, errors.New("未确认送达，请先在终端核对，避免重复发送")
	}
	return true, nil
}

func (s *server) chatFile(ctx context.Context, address string, created int64) string {
	if address == "" || created <= 0 {
		return ""
	}
	snapshot, err := s.request(ctx, action{Op: "chat", Address: address, Created: created})
	if err != nil {
		return ""
	}
	v := snapshot.(chatSnapshot).view("", true)
	if !v.Available {
		return ""
	}
	return v.FilePath()
}
