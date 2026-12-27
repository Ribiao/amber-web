package conversation

import (
	"encoding/json"
	"io"
	"os"
)

type codexMeta struct {
	Type    string
	Ordinal int64
	Payload struct {
		ID, Cwd, Source string
		User            string `json:"creator_user_id"`
		Account         string `json:"creator_account_id"`
		Fork            string `json:"forked_from_id"`
		End             int64  `json:"forked_from_ordinal_exclusive"`
		Base            *struct {
			Thread string `json:"thread_id"`
			End    int64  `json:"end_ordinal_exclusive"`
			Offset int64  `json:"end_byte_offset"`
		} `json:"history_base"`
	}
}

func (m codexMeta) matches(id, cwd string) bool {
	p := m.Payload
	return m.Type == "session_meta" && p.ID == id && (p.Source == "cli" || p.Source == "vscode") && sameDir(p.Cwd, cwd)
}

// Paginated forks reference an immutable prefix of a parent. The live child
// alone supplies the send target and revision. Never accept a parent path
// from metadata, or read past the saved byte boundary to find more context.
func (v *View) inherit(root *os.Root, child *codexMeta, left int64) {
	seen := map[string]bool{child.Payload.ID: true}
	budget := 128 << 10
	for _, m := range v.Messages {
		budget -= len(m.Text)
	}
	for child.Payload.Base != nil && !v.Truncated {
		c := child.Payload
		b := c.Base
		v.Truncated = true
		if len(seen) >= 8 || seen[b.Thread] || !uuid.MatchString(b.Thread) || b.Thread != c.Fork || b.End <= 0 || b.End != c.End || child.Ordinal != b.End || b.Offset <= 0 || left <= 0 || len(v.Messages) >= 100 {
			return
		}
		seen[b.Thread] = true
		name := one(root, "sessions/????/??/??/rollout-*-"+b.Thread+".jsonl")
		if name == "" {
			return
		}
		f, err := regular(root, name)
		if err != nil {
			return
		}
		var parent codexMeta
		ok := json.NewDecoder(io.NewSectionReader(f, 0, min(int64(1<<20), b.Offset))).Decode(&parent) == nil && parent.matches(b.Thread, c.Cwd) && parent.Payload.User == c.User && parent.Payload.Account == c.Account && parent.Ordinal < b.End
		if !ok {
			f.Close()
			return
		}
		items, more, err := readPart(f, b.Offset, "codex", b.Thread, left, b.End)
		f.Close()
		if err != nil {
			return
		}
		left -= b.Offset
		n := len(items)
		for n > 0 && len(v.Messages)+len(items)-n < 100 && budget >= len(items[n-1].Text) {
			n--
			budget -= len(items[n].Text)
		}
		v.Messages = append(items[n:], v.Messages...)
		v.Truncated = more || n > 0
		child = &parent
	}
}
