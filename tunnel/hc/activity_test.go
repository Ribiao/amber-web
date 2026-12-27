package hc

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestWatchTransitions(t *testing.T) {
	var feed alertFeed
	var w watchEvent
	process := func(line, kind string) {
		t.Helper()
		w = watchEvent{}
		if err := json.Unmarshal([]byte(line), &w); err != nil {
			t.Fatal(err)
		}
		a := feed.apply(w)
		if kind == "" {
			if a != nil {
				t.Fatal("unexpected notice", a)
			}
			return
		}
		if a == nil || a.Kind != kind || a.Address != "t1" || a.Created != 100 {
			t.Fatal("wrong notice", a, kind)
		}
	}
	process(`{"method":"missed","params":{"seq":1,"terminals":[{"address":"t1","created_ms":100,"status":{"state":"blocked"}}]}}`, "")
	process(`{"method":"event","params":{"seq":2,"terminal":"t1","type":"status","data":{"status":{"state":"blocked"}}}}`, "")
	process(`{"method":"event","params":{"seq":3,"terminal":"t1","type":"status","data":{"status":{"state":"working"}}}}`, "")
	process(`{"method":"event","params":{"seq":4,"terminal":"t1","type":"status","data":{"status":{"state":"blocked"}}}}`, "blocked")
	process(`{"method":"event","params":{"seq":5,"terminal":"t1","type":"turn","data":{"state":"blocked"}}}`, "")
	process(`{"method":"event","params":{"seq":6,"terminal":"t1","type":"status","data":{"status":{"state":"working"}}}}`, "")
	process(`{"method":"event","params":{"seq":7,"terminal":"t1","type":"turn","data":{"state":"idle"}}}`, "done")
	process(`{"method":"event","params":{"seq":8,"terminal":"t1","type":"status","data":{"status":{"state":"done"}}}}`, "")
	process(`{"method":"event","params":{"seq":9,"terminal":"t1","type":"status","data":{"status":{"state":"error"}}}}`, "error")
	process(`{"method":"event","params":{"seq":10,"terminal":"t1","type":"finished","data":{"exit_code":1}}}`, "")
	process(`{"method":"event","params":{"seq":11,"terminal":"t1","type":"created","data":{"address":"t1","created_ms":100}}}`, "")
	process(`{"method":"event","params":{"seq":12,"terminal":"t1","type":"finished","data":{"exit_code":0}}}`, "finished")
}
func TestWatchFrames(t *testing.T) {
	c := NewClient()
	defer c.Close()
	var incoming, credits bytes.Buffer
	c.writer = &credits
	c.reader = bufio.NewReader(&incoming)
	msg := `{"method":"heartbeat","params":{"seq":0}} {"method":"event","params":{"seq":1,"terminal":"t1","type":"status","data":{"status":{"state":"blocked","msg":"隐私内容"}}}}`
	cut := strings.Index(msg, "隐") + 1
	for _, s := range []string{msg[:cut], msg[cut:]} {
		binary.Write(&incoming, binary.LittleEndian, uint32(6))
		incoming.WriteByte(0)
		binary.Write(&incoming, binary.LittleEndian, uint32(len(s)))
		incoming.WriteString(s)
	}
	f := &alertFeed{client: c, id: 6}
	f.reset(0, []terminalState{{Address: "t1", Created: 1}})
	dec := json.NewDecoder(f)
	for range 2 {
		var m watchEvent
		if err := dec.Decode(&m); err != nil {
			t.Fatal(err)
		}
		a := f.apply(m)
		if m.Method == "event" {
			b, _ := json.Marshal(a)
			if string(b) != `{"Address":"t1","Created":1,"Kind":"blocked"}` {
				t.Fatal(string(b))
			}
		}
	}
	if credits.Len() != 26 {
		t.Fatal("credit not returned")
	}
}
func TestNewTab(t *testing.T) {
	c := NewClient()
	defer c.Close()
	var buf bytes.Buffer
	c.writer = &buf
	if c.NewTab("sh -c arbitrary", "/tmp") == nil || c.NewTab("shell", "../folder") == nil {
		t.Fatal("invalid program/path accepted")
	}
	cwd := filepath.Join(t.TempDir(), "My Project", "$HOME")
	if err := c.NewTab("codex", cwd); err != nil {
		t.Fatal(err)
	}
	literal, _ := json.Marshal(cwd)
	if !bytes.Contains(buf.Bytes(), []byte(`"argv":["codex","--no-daemon"]`)) || !bytes.Contains(buf.Bytes(), append([]byte(`"cwd":`), literal...)) {
		t.Fatal("expected literal argv and cwd")
	}
}
