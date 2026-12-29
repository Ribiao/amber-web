package conversation

import (
	"bytes"
	"encoding/json"
	"strings"
)

type Message struct {
	Role string `json:"role"`
	Text string `json:"text"`
}
type part struct{ Type, Text string }
type origin struct{ Kind string }

var (
	codexEventNeedle   = []byte(`"event_msg"`)
	codexUserNeedle    = []byte(`"user_message"`)
	codexAgentNeedle   = []byte(`"agent_message"`)
	codexItemNeedle    = []byte(`"item_completed"`)
	claudeUserNeedle   = []byte(`"user"`)
	claudeAssistNeedle = []byte(`"assistant"`)
	kimiPromptNeedle   = []byte(`"turn.prompt"`)
	kimiLoopNeedle     = []byte(`"context.append_loop_event"`)
)

func text(parts []part, kind string) string {
	var lines []string
	for _, p := range parts {
		if p.Type == kind && p.Text != "" {
			lines = append(lines, p.Text)
		}
	}
	return strings.Join(lines, "\n")
}

// Project only the native display events. In particular, never expose raw
// response_item input (which includes system context), thinking or tool I/O.
func parse(agent, id string, line []byte) Message {
	switch agent {
	case "codex":
		if !bytes.Contains(line, codexEventNeedle) ||
			(!bytes.Contains(line, codexUserNeedle) && !bytes.Contains(line, codexAgentNeedle) && !bytes.Contains(line, codexItemNeedle)) {
			break
		}
		var e struct {
			Type    string
			Payload struct {
				Type, Message string
				Thread        string `json:"thread_id"`
				Item          struct {
					Type    string
					Content []part
				}
			}
		}
		if json.Unmarshal(line, &e) != nil || e.Type != "event_msg" {
			break
		}
		p := e.Payload
		if p.Thread != "" && p.Thread != id {
			break
		}
		switch p.Type {
		case "user_message":
			return Message{"user", p.Message}
		case "agent_message":
			return Message{"assistant", p.Message}
		case "item_completed":
			switch p.Item.Type {
			case "UserMessage":
				return Message{"user", text(p.Item.Content, "text")}
			case "AgentMessage":
				return Message{"assistant", text(p.Item.Content, "Text")}
			}
		}
	case "claude":
		if !bytes.Contains(line, claudeUserNeedle) && !bytes.Contains(line, claudeAssistNeedle) {
			break
		}
		var e struct {
			Type, SessionID                       string
			IsSidechain, IsMeta, IsCompactSummary bool
			Origin                                origin
			Message                               struct {
				Role    string
				Content json.RawMessage
			}
		}
		if json.Unmarshal(line, &e) != nil || e.SessionID != id || e.IsSidechain || e.IsMeta || e.IsCompactSummary || e.Type != e.Message.Role {
			break
		}
		if e.Type == "user" {
			if e.Origin.Kind != "human" && e.Origin.Kind != "" {
				break
			}
		} else if e.Type != "assistant" {
			break
		}
		var s string
		if json.Unmarshal(e.Message.Content, &s) != nil {
			var parts []part
			if json.Unmarshal(e.Message.Content, &parts) != nil {
				return Message{}
			}
			s = text(parts, "text")
		}
		if s == "" || e.Type == "user" && strings.HasPrefix(strings.TrimSpace(s), "<") {
			break
		}
		return Message{e.Type, s}
	case "kimi":
		if !bytes.Contains(line, kimiPromptNeedle) && !bytes.Contains(line, kimiLoopNeedle) {
			break
		}
		var e struct {
			Type, AgentID, Trigger string
			Origin                 origin
			Input                  []part
			Event                  struct {
				Type string
				Part part
			}
		}
		if json.Unmarshal(line, &e) != nil || e.AgentID != "main" {
			break
		}
		switch e.Type {
		case "turn.prompt":
			if e.Origin.Kind == "user" && e.Trigger == "normal" {
				return Message{"user", text(e.Input, "text")}
			}
		case "context.append_loop_event":
			if e.Event.Type == "content.part" && e.Event.Part.Type == "text" {
				return Message{"assistant", e.Event.Part.Text}
			}
		}
	}
	return Message{}
}
