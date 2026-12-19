package hc

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

func TestDrainBufferedOutput(t *testing.T) {
	frame := func(channel uint32, kind byte, text string) []byte {
		p := make([]byte, 9+len(text))
		binary.LittleEndian.PutUint32(p, channel)
		p[4] = kind
		binary.LittleEndian.PutUint32(p[5:], uint32(len(text)))
		copy(p[9:], text)
		return p
	}
	first, second := frame(3, 0, "abc"), frame(3, 0, "def")
	for name, stop := range map[string][]byte{
		"channel": frame(4, 0, "other"),
		"end":     frame(3, 2, "end"),
		"reply":   frame(3, 0, "x"),
		"empty":   frame(3, 0, ""),
		"header":  first[:7],
		"partial": second[:10],
		"too big": frame(3, 0, "larger than remaining room"),
	} {
		t.Run(name, func(t *testing.T) {
			buf := bytes.Join([][]byte{first, second, stop}, nil)
			c := NewClient()
			defer c.Close()
			c.reader = bufio.NewReader(bytes.NewReader(buf))
			out := make([]byte, 12)
			if c.DrainBufferedOutput(3, out, 3) != 0 || c.reader.Buffered() != 0 {
				t.Fatal("unexpected read from underlying pipe")
			}
			if _, err := c.reader.Peek(len(buf)); err != nil {
				t.Fatal(err)
			}
			n := c.DrainBufferedOutput(3, out, 3)
			if n != 6 || string(out[:n]) != "abcdef" {
				t.Fatal("unexpected payload", out[:n])
			}
			left, err := c.reader.Peek(c.reader.Buffered())
			if err != nil || !bytes.Equal(left, stop) {
				t.Fatal("frame after output was consumed", err)
			}
		})
	}
}

func TestGuardrails(t *testing.T) {
	c := NewClient()
	defer c.Close()
	if ValidLocalSession("bad; command") {
		t.Fatal("invalid session accepted")
	}
	if c.Stream(0, 0, nil) == nil || c.Stream(1, 3, nil) == nil || c.Stream(1, 5, nil) == nil || c.Attach("t1", -1, 5) == nil {
		t.Fatal("invalid frame accepted")
	}
	c.reader = bufio.NewReader(bytes.NewReader([]byte{0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff}))
	if _, err := c.Read(); err == nil {
		t.Fatal("oversized frame")
	}
}

func TestAutomaticInputNegotiation(t *testing.T) {
	for _, hello := range []bool{false, true} {
		for _, attach := range []bool{false, true} {
			var written bytes.Buffer
			c := NewClient()
			c.writer = &written
			features := "[]"
			if hello {
				features = `["automatic_input"]`
			}
			c.reader = bufio.NewReader(strings.NewReader(`{"id":1,"result":{"framed":true,"generation":1,"features":` + features + "}}\n"))
			if err := c.hello(); err != nil {
				t.Fatal(err)
			}
			written.Reset()
			reply := []byte("\x1b_Gi=42;OK\x1b\\")
			if err := c.AutomaticInput(7, attach, reply); err != nil {
				t.Fatal(err)
			}
			got := written.Bytes()
			var want byte
			if hello && attach {
				want = 6
			}
			if len(got) != 9+len(reply) || got[4] != want || binary.LittleEndian.Uint32(got) != 7 || !bytes.Equal(got[9:], reply) {
				t.Fatalf("hello=%v attach=%v: %x", hello, attach, got)
			}
			if c.AutomaticInput(7, attach, nil) == nil || c.AutomaticInput(0, attach, reply) == nil || c.AutomaticInput(1, attach, make([]byte, 1025)) == nil {
				t.Fatal("invalid reply accepted")
			}
			c.Close()
		}
	}
}
