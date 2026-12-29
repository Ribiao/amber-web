package desktop

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/klauspost/compress/zstd"
)

// The workspace and terminal are a single release, even when an installed
// application is replaced while older connections are still attached.
//
// Keep the release allowlist at the embedding boundary. Files ignored by Git
// (for example a local screenshot) must not get copied into a Go binary.
//
//go:embed ui/index.html ui/appearance.js ui/amber.svg ui/app.js ui/app.css ui/workspaces.js
//go:embed ui/agent-antigravity.png ui/agent-claude.png ui/agent-codex.png ui/agent-gemini.png ui/agent-kimi.png ui/agent-opencode.png
//go:embed ui/login.html ui/login.js ui/auth-flow.js ui/access.js
//go:embed ui/chat.js ui/chat.css
//go:embed ui/panes.js ui/pane-ui.js ui/panes.css
//go:embed ui/keys.js ui/keys.css ui/key-editor.js ui/settings.js ui/settings.css ui/updates.js
//go:embed ui/images.js ui/file-client.js ui/files.js ui/files.css ui/folders.js ui/folders.css
//go:embed ui/terminal-stream.js ui/terminal-batch.js ui/terminal-copy.js ui/zstd.wasm ui/LICENSE-zstd ui/LICENSE-qrcode
//go:embed ui/vt-client.js ui/vt-worker.js
//go:embed ui/surface.html ui/surface.js ui/ghostty-web.js ui/ghostty-vt.wasm ui/screen.js ui/kitty-layout.js ui/kitty.js
//go:embed ui/review.js ui/review.css ui/preview-eda.html ui/preview-model.html ui/preview-html.html ui/LICENSE-preview
//go:embed ui/LICENSE-ghostty ui/LICENSE-ghostty-web
var pages embed.FS

type asset struct {
	mime       string
	raw        []byte
	compressed func() []byte
	zstdData   func() []byte
}

var static = sync.OnceValues(loadAssets)

func loadAssets() (map[string]asset, string) {
	files, err := pages.ReadDir("ui")
	if err != nil {
		panic(err)
	}
	sum := sha256.New()
	assets := make(map[string]asset, len(files))
	for _, entry := range files {
		file := entry.Name()
		data, err := pages.ReadFile("ui/" + file)
		if err != nil {
			panic(err)
		}
		fmt.Fprintf(sum, "%s:%d:", file, len(data))
		sum.Write(data)
		mime := map[string]string{".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", "": "text/plain"}[path.Ext(file)]
		route := "/" + file
		if file == "surface.html" {
			route = "/surface"
		}
		switch path.Ext(file) {
		case ".wasm":
			mime = "application/wasm"
		case ".png":
			mime = "image/png"
		default:
			mime += "; charset=utf-8"
		}
		assets[route] = asset{mime: mime, raw: data}
	}
	version := fmt.Sprintf("v=%x", sum.Sum(nil)[:16])
	bundleIndexAssets(assets)
	bundleSurfaceAssets(assets)
	bundleWorkerAsset(assets)
	refs := regexp.MustCompile(`(src|href)="(/?[a-zA-Z0-9_.-]+\.(js|css|svg))"`)
	for route, a := range assets {
		if route == "/index.html" || route == "/login.html" || route == "/surface" {
			a.raw = refs.ReplaceAll(a.raw, []byte(`$1="$2?`+version+`"`))
		}
		// Static responses are compressed once per release in this process.
		// Use BestCompression so cold fetches transfer minimal bytes at zero
		// per-request CPU cost.
		raw := a.raw
		a.compressed = sync.OnceValue(func() []byte {
			var out bytes.Buffer
			z, err := gzip.NewWriterLevel(&out, gzip.BestCompression)
			if err != nil {
				z = gzip.NewWriter(&out)
			}
			_, _ = z.Write(raw)
			_ = z.Close()
			return out.Bytes()
		})
		a.zstdData = sync.OnceValue(func() []byte {
			enc, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedBestCompression), zstd.WithEncoderConcurrency(1))
			if err != nil {
				return nil
			}
			defer enc.Close()
			return enc.EncodeAll(raw, make([]byte, 0, len(raw)/2))
		})
		assets[route] = a
	}
	return assets, version
}

var (
	stylesheetTagRe = regexp.MustCompile(`<link rel="stylesheet" href="([a-zA-Z0-9_.-]+\.css)">`)
	bodyScriptTagRe = regexp.MustCompile(`<script src="([a-zA-Z0-9_.-]+\.js)"></script>`)
	deferScriptRe   = regexp.MustCompile(`<script defer src="([a-zA-Z0-9_.-]+\.js)"></script>`)
)

// bundleIndexAssets collapses index.html's stylesheets into /core.css and
// splits body scripts into three parallel deferred streams in exact source
// order: /core.js (pre-app helpers), /app.js (kept standalone so existing
// deploy health checks and benchmarks keep matching app.js?v=), and
// /extras.js (post-app dialogs and secondary tools).
func bundleIndexAssets(assets map[string]asset) {
	page, ok := assets["/index.html"]
	if !ok {
		return
	}
	html := string(page.raw)
	headEnd := strings.Index(html, "</head>")
	if headEnd < 0 {
		return
	}
	head, body := html[:headEnd], html[headEnd:]

	var cssBuf bytes.Buffer
	cssReplaced := false
	head = stylesheetTagRe.ReplaceAllStringFunc(head, func(tag string) string {
		m := stylesheetTagRe.FindStringSubmatch(tag)
		a, exists := assets["/"+m[1]]
		if !exists {
			return tag
		}
		if cssBuf.Len() > 0 {
			cssBuf.WriteByte('\n')
		}
		cssBuf.Write(a.raw)
		if !cssReplaced {
			cssReplaced = true
			return `<link rel="stylesheet" href="core.css">`
		}
		return ""
	})
	if cssReplaced {
		assets["/core.css"] = asset{mime: "text/css; charset=utf-8", raw: cssBuf.Bytes()}
	}

	var coreBuf, extrasBuf bytes.Buffer
	coreCount, extrasCount := 0, 0
	seenApp := false
	body = bodyScriptTagRe.ReplaceAllStringFunc(body, func(tag string) string {
		m := bodyScriptTagRe.FindStringSubmatch(tag)
		name := m[1]
		a, exists := assets["/"+name]
		if !exists {
			return tag
		}
		if name == "app.js" {
			seenApp = true
			return ""
		}
		target := &coreBuf
		if seenApp {
			target = &extrasBuf
			extrasCount++
		} else {
			coreCount++
		}
		if target.Len() > 0 {
			target.WriteString("\n;\n")
		}
		target.Write(a.raw)
		return ""
	})
	if coreCount > 0 {
		assets["/core.js"] = asset{mime: "text/javascript; charset=utf-8", raw: coreBuf.Bytes()}
		head += "\n  <script defer src=\"core.js\"></script>\n"
	}
	if seenApp {
		head += "  <script defer src=\"app.js\"></script>\n"
	}
	if extrasCount > 0 {
		assets["/extras.js"] = asset{mime: "text/javascript; charset=utf-8", raw: extrasBuf.Bytes()}
		head += "  <script defer src=\"extras.js\"></script>\n"
	}
	page.raw = []byte(head + body)
	assets["/index.html"] = page
}

// bundleSurfaceAssets merges /surface's ordered deferred scripts into a single
// /surface-core.js while keeping ui/surface.html modular on disk.
func bundleSurfaceAssets(assets map[string]asset) {
	page, ok := assets["/surface"]
	if !ok {
		return
	}
	html := string(page.raw)
	var jsBuf bytes.Buffer
	replaced := false
	html = deferScriptRe.ReplaceAllStringFunc(html, func(tag string) string {
		m := deferScriptRe.FindStringSubmatch(tag)
		a, exists := assets["/"+m[1]]
		if !exists {
			return tag
		}
		if jsBuf.Len() > 0 {
			jsBuf.WriteString("\n;\n")
		}
		jsBuf.Write(a.raw)
		if !replaced {
			replaced = true
			return `<script defer src="surface-core.js"></script>`
		}
		return ""
	})
	if replaced {
		assets["/surface-core.js"] = asset{mime: "text/javascript; charset=utf-8", raw: jsBuf.Bytes()}
		page.raw = []byte(html)
		assets["/surface"] = page
	}
}

// bundleWorkerAsset publishes /vt-worker-bundle.js with ghostty-web.js inlined
// so starting the dedicated VT worker avoids a second serial importScripts RTT,
// while leaving /vt-worker.js untouched for byte-exact source checks.
func bundleWorkerAsset(assets map[string]asset) {
	worker, ok1 := assets["/vt-worker.js"]
	wrapper, ok2 := assets["/ghostty-web.js"]
	if !ok1 || !ok2 {
		return
	}
	const marker = "importScripts('ghostty-web.js' + location.search);"
	src := string(worker.raw)
	idx := strings.Index(src, marker)
	if idx < 0 {
		return
	}
	var out bytes.Buffer
	out.Grow(len(worker.raw) + len(wrapper.raw) + 8)
	out.WriteString(src[:idx])
	out.Write(wrapper.raw)
	out.WriteString("\n;\n")
	out.WriteString(src[idx+len(marker):])
	assets["/vt-worker-bundle.js"] = asset{mime: worker.mime, raw: out.Bytes()}
}

func acceptsEncoding(r *http.Request, target string) bool {
	for _, line := range r.Header.Values("Accept-Encoding") {
		for _, part := range strings.Split(line, ",") {
			name, param, has := strings.Cut(part, ";")
			if !strings.EqualFold(strings.TrimSpace(name), target) {
				continue
			}
			if !has {
				return true
			}
			k, v, _ := strings.Cut(param, "=")
			q, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
			return strings.EqualFold(strings.TrimSpace(k), "q") && err == nil && q > 0 && q <= 1
		}
	}
	return false
}

func acceptsGzip(r *http.Request) bool { return acceptsEncoding(r, "gzip") }

func serveAsset(w http.ResponseWriter, r *http.Request) {
	route := r.URL.Path
	if route == "/" {
		route = "/index.html"
	}
	assets, version := static()
	a, ok := assets[route]
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	// Always fetch the entry page. Only exact content versions are reusable.
	if route != "/index.html" && route != "/login.html" && r.URL.RawQuery == version {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	h.Set("Content-Type", a.mime)
	data := a.raw
	if len(data) >= 1024 {
		h.Set("Vary", "Accept-Encoding")
		if acceptsEncoding(r, "zstd") && a.zstdData != nil {
			if zd := a.zstdData(); len(zd) > 0 && len(zd) < len(data) {
				data = zd
				h.Set("Content-Encoding", "zstd")
			}
		} else if acceptsGzip(r) {
			data = a.compressed()
			h.Set("Content-Encoding", "gzip")
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

var jsonGzipPool = sync.Pool{
	New: func() any {
		zw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return zw
	},
}

// writeJSON encodes JSON and compresses payloads >= 1 KiB when the client
// advertises gzip. Keeps small control responses uncompressed to avoid
// framing overhead on tiny replies.
func writeJSON(w http.ResponseWriter, r *http.Request, status int, value any) {
	data, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "编码响应失败", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json")
	if len(data) >= 1024 && acceptsGzip(r) {
		var compressed bytes.Buffer
		zw := jsonGzipPool.Get().(*gzip.Writer)
		zw.Reset(&compressed)
		_, werr := zw.Write(data)
		cerr := zw.Close()
		zw.Reset(io.Discard)
		jsonGzipPool.Put(zw)
		if werr == nil && cerr == nil && compressed.Len() < len(data) {
			h.Set("Vary", "Accept-Encoding")
			h.Set("Content-Encoding", "gzip")
			data = compressed.Bytes()
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	if status != 0 && status != http.StatusOK {
		w.WriteHeader(status)
	}
	_, _ = w.Write(data)
}
