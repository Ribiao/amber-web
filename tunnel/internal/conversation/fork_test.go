package conversation

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestCodexParentBoundary(t *testing.T) {
	home, _ := fixture(t)
	root, err := os.OpenRoot(home)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	const childID = "22222222-abcd-4321-a456-111111111111"
	name := filepath.Join(home, "sessions", "2026", "04", "10", "rollout-demo-"+demoID+".jsonl")
	put(t, name, map[string]any{"type": "session_meta", "ordinal": 0, "payload": map[string]string{"id": demoID, "cwd": home, "source": "vscode", "creator_user_id": "demo"}})
	appendEvent := func(i int, msg string) int64 {
		file, e := os.OpenFile(name, os.O_WRONLY|os.O_APPEND, 0600)
		if e != nil {
			t.Fatal(e)
		}
		defer file.Close()
		if err := json.NewEncoder(file).Encode(map[string]any{"type": "event_msg", "ordinal": i, "payload": map[string]string{"type": "user_message", "thread_id": demoID, "message": msg}}); err != nil {
			t.Fatal(err)
		}
		st, _ := file.Stat()
		return st.Size()
	}
	cut := appendEvent(1, "before")
	end := appendEvent(2, "after")
	data, _ := json.Marshal(map[string]any{"ordinal": 2, "payload": map[string]any{"id": childID, "creator_user_id": "demo", "cwd": home, "forked_from_id": demoID, "forked_from_ordinal_exclusive": 2, "history_base": map[string]any{"thread_id": demoID, "end_ordinal_exclusive": 2, "end_byte_offset": cut}}})
	for _, test := range []string{"valid", "torn", "later", "other-user", "other-cwd", "missing", "another-parent", "wrong-ordinal"} {
		var m codexMeta
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		switch test {
		case "torn":
			m.Payload.Base.Offset--
		case "later":
			m.Payload.Base.Offset = end
		case "other-user":
			m.Payload.User = "someone"
		case "other-cwd":
			m.Payload.Cwd = filepath.Dir(home)
		case "missing":
			m.Payload.Base.Offset = end + 1
		case "another-parent":
			m.Payload.Base.Thread = childID
		case "wrong-ordinal":
			m.Ordinal++
		}
		v := View{Messages: []Message{{"assistant", "child"}}}
		v.inherit(root, &m, window)
		if test == "valid" {
			if v.Truncated || len(v.Messages) != 2 || v.Messages[0].Text != "before" || v.Messages[1].Text != "child" {
				t.Fatal("parent prefix missing")
			}
		} else if !v.Truncated || len(v.Messages) != 1 || v.Messages[0].Text != "child" {
			t.Fatal("unexpected inherited history", test)
		}
	}
}
