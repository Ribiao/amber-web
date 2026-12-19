package desktop

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/klauspost/compress/zstd"
)

func TestOutputStreaming(t *testing.T) {
	// A legacy attachment is byte-for-byte transparent, even for data
	// that happens to look like a negotiated message.
	for _, codec := range []string{"", "zstd", "zstd-stream-v2"} {
		o, reply := negotiateOutput(action{Output: codec})
		raw := []byte{0, 1, 2, 3, 4}
		if o != nil || reply != "ready" || !bytes.Equal(o.pack(raw), raw) {
			t.Fatal("legacy framing")
		}
		o.close()
	}
	o, _ := negotiateOutput(action{Output: outputZstd})
	defer o.close()
	if !bytes.Equal(o.pack([]byte{0, 'x'}), []byte{0, 0, 'x'}) || !bytes.Equal(o.pack([]byte("a")), []byte("a")) || o.writer != nil {
		t.Fatal("tiny echo allocated an encoder or changed bytes")
	}
	random := make([]byte, 4096)
	rand.New(rand.NewSource(7)).Read(random)
	random[0] = 111
	// The second copy is cheap only with history retained across flushes.
	text := bytes.Repeat(random, 2)
	first := bytes.Clone(o.pack(text))
	if !bytes.Equal(o.pack([]byte("x")), []byte("x")) {
		t.Fatal("raw bypass")
	}
	next := bytes.Clone(o.pack(text))
	if first[1] != 1 || next[1] != 2 || len(next) > len(first)/3 {
		t.Fatalf("no streaming history: first %d, second %d", len(first), len(next))
	}
	// Feed both flushes into the standard decoder, without Amber headers.
	payload := append(bytes.Clone(first[4:]), next[4:]...)
	r, err := zstd.NewReader(bytes.NewReader(payload), zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxWindow(outputChunk))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	b := make([]byte, 2*len(text))
	if _, err := io.ReadFull(r, b); err != nil || !bytes.Equal(b, bytes.Repeat(text, 2)) {
		t.Fatal("stream round trip", err)
	}
	rand.New(rand.NewSource(87)).Read(random)
	random[0] = 0
	if p := o.pack(random); p[0] != 0 || !bytes.Equal(p[1:], random) {
		t.Fatal("incompressible bytes changed")
	}
	large := bytes.Repeat([]byte("01234567"), outputChunk/8)
	p := o.pack(large)
	if p[0] != 0 || p[1] != 1 || int(binary.LittleEndian.Uint16(p[2:]))+1 != len(large) {
		t.Fatal("restart or 64 KiB size")
	}
	other, _ := negotiateOutput(action{Output: outputZstd})
	defer other.close()
	if !bytes.Equal(other.pack(large), p) {
		t.Fatal("restart or history leaked between attachments")
	}
}

func TestOutputShortRedraws(t *testing.T) {
	o, _ := negotiateOutput(action{Output: outputZstd})
	defer o.close()
	var original, stream bytes.Buffer
	var wire int
	for i := range 1000 {
		line := []byte(fmt.Sprintf("\x1b[?25l\x1b[45;3H⠼ Running %3dms\x1b[K\x1b[?25h", i))
		p := o.pack(line)
		if len(p) <= 4 || p[0] != 0 || p[1] != byte(min(i+1, 2)) || len(p) > len(line)+16 {
			t.Fatalf("lost redraw history at update %d", i)
		}
		original.Write(line)
		stream.Write(p[4:])
		wire += len(p)
	}
	if wire*2 > original.Len() {
		t.Fatalf("short redraws: %d original bytes, %d on wire", original.Len(), wire)
	}
	r, err := zstd.NewReader(&stream, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxWindow(outputChunk))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	decoded := make([]byte, original.Len())
	if _, err := io.ReadFull(r, decoded); err != nil || !bytes.Equal(decoded, original.Bytes()) {
		t.Fatal("short redraw mismatch", err)
	}
}

func TestOutputBackoff(t *testing.T) {
	o, _ := negotiateOutput(action{Output: outputZstd})
	defer o.close()
	random := rand.New(rand.NewSource(42))
	data := make([]byte, 96)
	var overhead int
	for range 1000 {
		random.Read(data)
		data[0] = 1
		p := o.pack(data)
		if p[0] != 0 && !bytes.Equal(data, p) {
			t.Fatal("raw bypass changed data")
		}
		overhead += len(p) - len(data)
	}
	if overhead > 10*len(data) {
		t.Fatalf("incompressible short writes grew by more than 1%%: %d extra bytes", overhead)
	}
	// Backoff for tiny updates must never skip the next large log burst.
	log := bytes.Repeat([]byte("burst\r\n"), 1000)
	if p := o.pack(log); len(p) >= len(log)/2 || p[0] != 0 {
		t.Fatalf("large burst skipped during backoff: %d", len(p))
	}
}

// A deterministic mix of ANSI, CJK, variable durations and high-entropy
// identifiers. Neither source files nor a real terminal history are sampled.
func terminalLog(seed int64, lines int) []byte {
	var buf bytes.Buffer
	random := rand.New(rand.NewSource(seed))
	for i := range lines {
		fmt.Fprintf(&buf, "\x1b[38;5;%dm%04d\x1b[0m  %016x  [%d/%d]  internal/%s/cache_%d.go:%d  校验完成 %d ms\r\n",
			30+random.Intn(8), i, random.Uint64(), i+1, lines, []string{"parser", "storage", "rpc", "worker", "bridge"}[random.Intn(5)], random.Intn(16), random.Intn(1024), random.Intn(4096))
	}
	return buf.Bytes()
}

// Run in the test executable's private 'hc connect' subprocess. Echo original
// bytes to exercise HTTP, WebSocket and the actual HC framing/credit path.
func echoTerminal(in io.Reader, request []byte) {
	var a struct{ Params struct{ Terminal string } }
	if json.Unmarshal(request, &a) != nil || (a.Params.Terminal != "t7" && a.Params.Terminal != "t8") || bytes.Contains(request, []byte("zstd")) {
		return
	}
	id := 101
	if a.Params.Terminal == "t8" {
		id++
	}
	write := func(ch uint32, data []byte) bool {
		var h [9]byte
		binary.LittleEndian.PutUint32(h[:], ch)
		binary.LittleEndian.PutUint32(h[5:], uint32(len(data)))
		if _, err := os.Stdout.Write(h[:]); err != nil {
			return false
		}
		_, err := os.Stdout.Write(data)
		return err == nil
	}
	if !write(0, []byte(fmt.Sprintf(`{"id":4,"result":{"channel":3,"terminal":{"address":%q,"created_ms":%d}}}`, a.Params.Terminal, id))) {
		return
	}
	bench := os.Getenv("AMBER_ZSTD_BENCH") == "1"
	if bench && !write(3, terminalLog(41, 200)) {
		return
	}
	for {
		var h [9]byte
		if _, err := io.ReadFull(in, h[:]); err != nil || binary.LittleEndian.Uint32(h[:]) != 3 {
			return
		}
		n := binary.LittleEndian.Uint32(h[5:])
		if n > 256<<10 {
			return
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(in, p); err != nil {
			return
		}
		switch h[4] {
		case 0:
			if bench && string(p) == "amber:burst" {
				text := terminalLog(42, 1200)
				for len(text) > 0 {
					n := min(len(text), 4096)
					if !write(3, text[:n]) {
						return
					}
					text = text[n:]
				}
				continue
			}
			if !write(3, p) {
				return
			}
		case 1, 3:
			if len(p) != 4 {
				return
			}
		default:
			return
		}
	}
}

func outputFixture(t *testing.T, browser bool) string {
	t.Helper()
	s, _ := fixture(t)
	t.Setenv("AMBER_ECHO_FIXTURE", "1")
	srv := httptest.NewUnstartedServer(s)
	s.host = srv.Listener.Addr().String()
	if browser {
		// Exercise the normal remote code path over an isolated loopback
		// listener. The test browser maps this reserved name to its shaper.
		s.host = strings.Replace(s.host, "127.0.0.1", "amber.test", 1)
	}
	s.allow = func(src string) bool { return src == "127.0.0.1" }
	srv.Start()
	t.Cleanup(srv.Close)
	return s.host
}

func TestOutputSocket(t *testing.T) {
	t.Setenv("AMBER_ZSTD_BENCH", "")
	host := outputFixture(t, false)
	for _, mode := range []string{"legacy", "unsupported", "immediate", "deferred"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			ws, _, err := websocket.Dial(ctx, "ws://"+host+"/attach", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://" + host}}})
			if err != nil {
				t.Fatal(err)
			}
			defer ws.CloseNow()
			ws.SetReadLimit(128 << 10)
			send := func(v any) {
				t.Helper()
				if err := wsjson.Write(ctx, ws, v); err != nil {
					t.Fatal(err)
				}
			}
			read := func() []byte {
				t.Helper()
				typ, p, err := ws.Read(ctx)
				if err != nil || typ != websocket.MessageBinary {
					t.Fatal("binary output", err)
				}
				return p
			}
			input := func(p []byte) {
				t.Helper()
				if err := ws.Write(ctx, websocket.MessageBinary, p); err != nil {
					t.Fatal(err)
				}
			}
			credit := func(n int) { send(map[string]any{"op": "credit", "count": n}) }
			offer := map[string]any{"address": "t7", "created": 101, "cols": 88, "rows": 24}
			packed := mode == "deferred" || mode == "immediate"
			if packed {
				offer["output"] = outputZstd
			} else if mode == "unsupported" {
				offer["output"] = "deflate"
			}
			if mode == "deferred" {
				offer["deferOutput"] = true
			}
			send(offer)
			var answer any
			if err := wsjson.Read(ctx, ws, &answer); err != nil {
				t.Fatal(err)
			}
			if !packed && answer != "ready" || packed && answer.(map[string]any)["output"] != outputZstd {
				t.Fatal(answer)
			}
			zero := []byte{0, 1, 2}
			input(zero)
			want := zero
			if packed {
				want = append([]byte{0}, zero...)
			}
			if !bytes.Equal(want, read()) {
				t.Fatal("escaped data")
			}
			credit(len(zero))
			block := bytes.Repeat([]byte("01234567"), outputChunk/8)
			if mode == "deferred" {
				input(block)
				if !bytes.Equal(read(), block) {
					t.Fatal("raw before decoder readiness")
				}
				credit(len(block))
				send(map[string]any{"op": "enableOutput", "output": outputZstd})
			}
			input(bytes.Repeat(block, 3))
			for i := range 3 {
				got := read()
				if packed {
					if len(got) >= 1024 || got[0] != 0 || got[1] != byte(min(1+i, 2)) || !bytes.Equal(got[2:4], []byte{255, 255}) {
						t.Fatal("invalid packed block", len(got))
					}
				} else if !bytes.Equal(got, block) {
					t.Fatal("legacy data changed")
				}
			}
			// A resume probe is local to Amber. It cannot turn into terminal
			// input, refill the HC window, or advance the compression stream.
			send(map[string]string{"op": "probe"})
			var pong string
			if err := wsjson.Read(ctx, ws, &pong); err != nil || pong != "alive" {
				t.Fatal("resume probe", pong, err)
			}
			// Counting compressed bytes here would reject this valid credit
			// and break the next keypress. The bridge still enforces overcredit.
			credit(3 * len(block))
			send(map[string]any{"op": "size", "cols": 80, "rows": 24})
			input([]byte("r"))
			if !bytes.Equal(read(), []byte("r")) {
				t.Fatal("echo blocked")
			}
			credit(2)
			if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
				t.Fatal("overcredit kept socket open")
			}
		})
	}
}

func TestOutputBackpressure(t *testing.T) {
	t.Setenv("AMBER_ZSTD_BENCH", "")
	host := outputFixture(t, false)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws://"+host+"/attach", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://" + host}}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if err := wsjson.Write(ctx, ws, action{Address: "t7", Created: 101, Cols: 88, Rows: 24, Output: outputZstd}); err != nil {
		t.Fatal(err)
	}
	var reply struct{ Output string }
	if err := wsjson.Read(ctx, ws, &reply); err != nil || reply.Output != outputZstd {
		t.Fatal("failed to negotiate", err)
	}
	// Withhold all credit as a background tab would. A faulty HC producer
	// must not be able to exceed the existing 2 MiB cap by compressing it.
	block := bytes.Repeat([]byte("A"), outputChunk)
	for range (2 << 20) / outputChunk {
		if err := ws.Write(ctx, websocket.MessageBinary, block); err != nil {
			t.Fatal(err)
		}
		if kind, p, err := ws.Read(ctx); err != nil || kind != websocket.MessageBinary || len(p) >= 1024 {
			t.Fatal("unexpected output before cap", len(p), err)
		}
	}
	if err := ws.Write(ctx, websocket.MessageBinary, []byte("x")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("unconsumed output exceeded the original byte limit")
	}
}

func TestOutputBrowser(t *testing.T) {
	if os.Getenv("AMBER_BROWSER_TEST") != "1" {
		t.Skip("set AMBER_BROWSER_TEST=1 to run Playwright")
	}
	host := outputFixture(t, true)
	cmd := exec.CommandContext(t.Context(), "node", "../../../web-terminal/zstd-check.cjs", "http://"+host)
	cmd.Env = append(os.Environ(), fmt.Sprintf("AMBER_FIRST=%d", len(terminalLog(41, 200))), fmt.Sprintf("AMBER_BURST=%d", len(terminalLog(42, 1200))))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func BenchmarkTerminalOutput(b *testing.B) {
	for _, n := range []int{1, 48, 80, 512, 4096, 32768, 65536} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			data := []byte(strings.Repeat("\x1b[32mAmber\x1b[0m  running  02:01  [#####....] 64%\r\n", n/40+1))[:n]
			o, _ := negotiateOutput(action{Output: outputZstd})
			defer o.close()
			o.pack(data)
			b.SetBytes(int64(n))
			b.ReportAllocs()
			b.ResetTimer()
			for b.Loop() {
				o.pack(data)
			}
		})
	}
}
