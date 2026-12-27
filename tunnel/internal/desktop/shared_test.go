package desktop

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// The test binary acts as a tiny framed HC server. It records process
// starts and deliberately closes mid-mutation to test non-replay.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "connect" && os.Getenv("AMBER_FIXTURE_DIR") != "" {
		mockCore()
		os.Exit(0)
	}
	os.Exit(m.Run())
}
func mockCore() {
	record := func(name string) {
		file, _ := os.OpenFile(filepath.Join(os.Getenv("AMBER_FIXTURE_DIR"), name), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		file.WriteString("x")
		file.Close()
	}
	record("started")
	in := bufio.NewReader(os.Stdin)
	if _, err := in.ReadString('\n'); err != nil {
		return
	}
	fmt.Println(`{"id":1,"result":{"generation":1,"framed":true}}`)
	for {
		var hdr [9]byte
		if _, err := io.ReadFull(in, hdr[:]); err != nil {
			return
		}
		p := make([]byte, binary.LittleEndian.Uint32(hdr[5:]))
		if _, err := io.ReadFull(in, p); err != nil {
			return
		}
		var rpc struct{ Method string }
		if json.Unmarshal(p, &rpc) != nil {
			return
		}
		var out string
		switch rpc.Method {
		case "terminal.list":
			out = `{"id":2,"result":{"terminals":[{"address":"t7","created_ms":101}]}}`
			if os.Getenv("AMBER_CHAT_FIXTURE") == "1" {
				out = `{"id":2,"result":{"terminals":[{"address":"t7","created_ms":101,"state":"live","pid":90,"argv":["shell","SECRET"],"foreground":{"name":"shell","pid":90,"cwd":"/SECRET"},"labels":{"private":"SECRET"}}]}}`
			}
			if os.Getenv("AMBER_ECHO_FIXTURE") == "1" {
				out = `{"id":2,"result":{"terminals":[{"address":"t7","created_ms":101},{"address":"t8","created_ms":102}]}}`
			}
		case "terminal.send":
			record("send")
			return
		case "terminal.attach":
			if os.Getenv("AMBER_ECHO_FIXTURE") == "1" {
				echoTerminal(in, p)
			}
			return
		case "terminal.run":
			record("new")
			return
		case "events.subscribe":
			out = `{"id":8,"result":{"channel":1,"seq":0,"terminals":[]}}`
		default:
			return
		}
		binary.LittleEndian.PutUint32(hdr[5:], uint32(len(out)))
		os.Stdout.Write(hdr[:])
		io.WriteString(os.Stdout, out)
	}
}

func fixture(t *testing.T) (*server, func(string) int) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("AMBER_FIXTURE_DIR", dir)
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	s := &server{bin: bin}
	t.Cleanup(func() { s.control.mu.Lock(); defer s.control.mu.Unlock(); s.control.release() })
	return s, func(name string) int { b, _ := os.ReadFile(filepath.Join(dir, name)); return len(b) }
}

func TestSharedControl(t *testing.T) {
	s, count := fixture(t)
	var wg sync.WaitGroup
	for range 40 {
		wg.Go(func() {
			v, err := s.request(context.Background(), action{Op: "list"})
			if err != nil || v.([]tab)[0].Address != "t7" {
				t.Errorf("bad response %v", err)
			}
		})
	}
	wg.Wait()
	if count("started") != 1 {
		t.Fatal("should use one process")
	}
	s.control.client.Close()
	if _, err := s.request(context.Background(), action{Op: "list"}); err != nil || count("started") != 2 {
		t.Fatal("read did not recover", err)
	}
	if _, err := s.request(context.Background(), action{Op: "new", Program: "shell"}); err == nil || count("new") != 1 || count("started") != 2 {
		t.Fatal("mutation replayed")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := s.request(ctx, action{Op: "new", Program: "shell"}); err == nil || count("started") != 2 {
		t.Fatal("cancelled call ran")
	}
}

func TestOneEventSubscription(t *testing.T) {
	s, count := fixture(t)
	a, endA := s.subscribe()
	b, endB := s.subscribe()
	for _, q := range []chan signal{a, b} {
		select {
		case msg := <-q:
			if msg[1] != "ready" {
				t.Fatal(msg)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("subscription startup timeout")
		}
	}
	if count("started") != 1 {
		t.Fatal("duplicate event readers")
	}
	endA()
	if s.events.active == nil {
		t.Fatal("other window lost subscription")
	}
	endB()
	if s.events.active != nil {
		t.Fatal("subscription leaked")
	}
}

func TestSlowSubscriber(t *testing.T) {
	slow, fast := make(chan signal, 1), make(chan signal, 2)
	f := &stream{listeners: map[chan signal]bool{slow: true, fast: true}}
	h := &eventHub{active: f}
	h.publish(f, signal{"", "ready"})
	h.publish(f, signal{"t1", "done"})
	<-slow
	if _, ok := <-slow; ok {
		t.Fatal("unbounded listener")
	}
	<-fast
	if msg := <-fast; msg[1] != "done" {
		t.Fatal("slow listener blocked fast listener")
	}
}
