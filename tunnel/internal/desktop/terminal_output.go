package desktop

import (
	"bytes"
	"encoding/binary"
	"sync/atomic"

	"github.com/klauspost/compress/zstd"
)

const (
	outputZstd  = "zstd-stream-v1"
	outputChunk = 64 << 10
	minCompress = 32
	smallUpdate = 1024
)

// Each /attach owns its encoder and history. Nothing is shared between
// terminals, peers or reconnects. Only the output loop touches the writer.
type terminalOutput struct {
	enabled atomic.Bool
	writer  *zstd.Encoder
	buffer  bytes.Buffer
	start   bool
	// Short ANSI updates often repeat only across writes. Let two small
	// blocks prime history, then back off on sustained incompressible data.
	misses    int
	skipBytes int
}

// Older clients get the exact original handshake and unframed binary data.
// A browser still compiling its decoder can enable compression later without
// blocking the first screen, opening a new connection or replaying any input.
func negotiateOutput(a action) (*terminalOutput, any) {
	if a.Output != outputZstd {
		return nil, "ready"
	}
	out := &terminalOutput{start: true}
	out.enabled.Store(!a.DeferOutput)
	return out, struct {
		Ready  bool   `json:"ready"`
		Output string `json:"output"`
	}{true, outputZstd}
}

func (out *terminalOutput) close() {
	if out != nil && out.writer != nil {
		// Every data block was already flushed. The socket owns the stream
		// lifetime and its close discards the remaining history at both ends.
		_ = out.writer.Close()
	}
}

// Raw data keeps its original bytes except for a leading NUL, which is
// doubled. This leaves even one-byte keyboard echoes at their original size.
func (out *terminalOutput) raw(data []byte) []byte {
	if data[0] != 0 {
		return data
	}
	out.buffer.Reset()
	out.buffer.WriteByte(0)
	out.buffer.Write(data)
	return out.buffer.Bytes()
}

// pack returns a view valid until the next call. One nonempty output chunk
// becomes one immediate WebSocket message. Only the compressed chunks enter
// zstd history. No timer, batch threshold, or encoder goroutine delays them.
func (out *terminalOutput) pack(data []byte) []byte {
	if out == nil || len(data) == 0 {
		return data
	}
	if len(data) < minCompress || !out.enabled.Load() {
		return out.raw(data)
	}
	if out.skipBytes > 0 && len(data) <= smallUpdate {
		out.skipBytes -= len(data)
		return out.raw(data)
	}
	out.buffer.Reset()
	if out.writer == nil {
		enc, err := zstd.NewWriter(&out.buffer, zstd.WithEncoderConcurrency(1),
			zstd.WithEncoderLevel(zstd.SpeedFastest), zstd.WithWindowSize(outputChunk),
			zstd.WithLowerEncoderMem(true), zstd.WithEncoderCRC(false))
		if err != nil {
			out.enabled.Store(false)
			return out.raw(data)
		}
		out.writer = enc
	} else if out.start {
		out.writer.Reset(&out.buffer)
	}
	// NUL, 1=start or 2=continue, uint16 little-endian original size minus 1.
	header := [4]byte{0, 2}
	if out.start {
		header[1] = 1
	}
	binary.LittleEndian.PutUint16(header[2:], uint16(len(data)-1))
	out.buffer.Write(header[:])
	if _, err := out.writer.Write(data); err != nil || out.writer.Flush() != nil {
		out.enabled.Store(false)
		return out.raw(data)
	}
	if extra := out.buffer.Len() - len(data); extra >= 0 {
		// Retaining just the first small literal block can make all future
		// redraws references to it. Bound that cost independently of time.
		if len(data) > smallUpdate || extra > 16 || out.misses >= 2 {
			if len(data) <= smallUpdate {
				out.skipBytes = 4096
			}
			// The decoder won't see this block. Restart before sending
			// another compressed slice, never reference discarded history.
			out.start = true
			out.misses = 0
			return out.raw(data)
		}
		out.misses++
	} else {
		out.misses = 0
		out.skipBytes = 0
	}
	out.start = false
	return out.buffer.Bytes()
}
