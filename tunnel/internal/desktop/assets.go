package desktop

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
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
	refs := regexp.MustCompile(`(src|href)="(/?[a-zA-Z0-9_.-]+\.(js|css|svg))"`)
	for route, a := range assets {
		if route == "/index.html" || route == "/login.html" || route == "/surface" {
			a.raw = refs.ReplaceAll(a.raw, []byte(`$1="$2?`+version+`"`))
		}
		// Static responses are compressed once per release in this process.
		// Use the denser default level so a cold renderer plus the optional
		// decoder still transfers less than the old best-speed bundle.
		raw := a.raw
		a.compressed = sync.OnceValue(func() []byte {
			var out bytes.Buffer
			z := gzip.NewWriter(&out)
			_, _ = z.Write(raw)
			_ = z.Close()
			return out.Bytes()
		})
		assets[route] = a
	}
	return assets, version
}

func acceptsGzip(r *http.Request) bool {
	for _, line := range r.Header.Values("Accept-Encoding") {
		for _, part := range strings.Split(line, ",") {
			name, param, has := strings.Cut(part, ";")
			if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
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
		if acceptsGzip(r) {
			data = a.compressed()
			h.Set("Content-Encoding", "gzip")
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
