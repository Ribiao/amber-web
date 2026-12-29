// Package desktop serves Amber Web on NetBird or a dedicated IPv4 loopback listener.
package desktop

import (
	"amber/internal/access"
	"amber/internal/meshnet"
	"amber/internal/projectfs"
	"amber/internal/update"
	"amber/internal/workspacefs"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"time"
)

// Only the loopback socket accepts localhost. Origin must still match the
// exact Host used for this request, including its port.
func (s *server) acceptsHost(host string) bool {
	if s.external {
		return s.auth != nil && host == s.host
	}
	if s.host == "" {
		return false
	}
	if host == s.host || host+":80" == s.host {
		return true
	}
	port, ok := strings.CutPrefix(s.host, loopback+":")
	return ok && (host == "localhost:"+port || (port == "80" && host == "localhost"))
}

func (s *server) origin(host string) string {
	if s.external {
		return "https://" + host
	}
	return "http://" + host
}

const dataPolicy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

func (s *server) contentPolicy(route, host string) string {
	switch route {
	case "/preview-eda.html", "/preview-model.html", "/preview-html.html":
		// Opaque frames receive only the explicitly opened file over a private port.
		return "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
	case "/vt-worker.js", "/vt-worker-bundle.js":
		// The parser only imports the bundled engine. It needs no network
		// data, nested workers, or access to the workspace API.
		return "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'; frame-ancestors 'none'; base-uri 'none'"
	case "/api", "/updates", "/workspace/directories":
		return dataPolicy
	}
	if strings.HasPrefix(route, "/auth/") {
		return dataPolicy
	}
	// Ordinary subresources need no document or worker privileges.
	switch filepath.Ext(route) {
	case ".js", ".css", ".wasm", ".png", ".json":
		return dataPolicy
	}
	ancestors := "'none'"
	ws := "ws://"
	if s.external {
		ws = "wss://"
	}
	connect := "'self' data: " + ws + host
	if route == "/surface" {
		// A page opened before the upgrade has no compiled module to pass
		// to its new frame. Only allow the fallback engine fetch here.
		ancestors = "'self'"
		connect = s.origin(host) + "/ghostty-vt.wasm"
	}
	return "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src " + connect + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self'; frame-ancestors " + ancestors + "; base-uri 'none'; form-action 'none'"
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	host := s.host
	valid := s.acceptsHost(r.Host)
	if valid {
		host = r.Host
	}
	h.Set("Content-Security-Policy", s.contentPolicy(r.URL.Path, host))
	if !valid {
		http.Error(w, "invalid host", 403)
		return
	}
	source, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || s.allow == nil || !s.allow(source) {
		http.Error(w, "请检查 NetBird 连接与设备权限", http.StatusForbidden)
		return
	}
	if s.external && (s.auth == nil || r.Header.Get("X-Forwarded-Proto") != "https") {
		http.Error(w, "HTTPS required", 403)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/auth/") {
		if s.auth == nil {
			if r.URL.Path == "/auth/manage" && r.Method == "POST" && r.Header.Get("Origin") == s.origin(host) {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprint(w, `{"disabled":true}`)
				return
			}
			http.NotFound(w, r)
			return
		}
		s.auth.Serve(w, r, s.external, s.origin(host))
		return
	}
	if s.external {
		if (r.Method == "GET" || r.Method == "HEAD") && (r.URL.Path == "/login.js" || r.URL.Path == "/auth-flow.js" || r.URL.Path == "/amber.svg") {
			serveAsset(w, r)
			return
		}
		authorized, done, ok := s.auth.Authorize(r)
		if !ok {
			if r.Method == "GET" && (r.URL.Path == "/" || r.URL.Path == "/index.html") {
				r.URL.Path = "/login.html"
				serveAsset(w, r)
				return
			}
			http.Error(w, "登录已失效", 401)
			return
		}
		defer done()
		r = authorized
	}
	switch r.URL.Path {
	case "/updates", "/api", "/events", "/attach", "/workspace/directories", "/workspace/files":
		if r.Header.Get("Origin") != s.origin(host) {
			http.Error(w, "invalid origin", 403)
			return
		}
		if r.URL.Path == "/updates" {
			if s.updates == nil {
				http.NotFound(w, r)
			} else {
				s.updates.ServeHTTP(w, r)
			}
			return
		}
		fallthrough
	case "/files", "/upload", "/download", "/pdf":
		if s.updates != nil {
			done, ok := s.updates.Begin(r.URL.Path == "/events" || r.URL.Path == "/attach")
			if !ok {
				w.Header().Set("Retry-After", "2")
				http.Error(w, "服务升级中，请稍后重试", http.StatusServiceUnavailable)
				return
			}
			defer done()
		}
		switch r.URL.Path {
		case "/files", "/upload", "/download", "/pdf":
			s.files(w, r)
		case "/workspace/files":
			s.bindProject(w, r)
		case "/workspace/directories":
			s.workspaceDirectories(w, r)
		case "/api":
			s.api(w, r)
		default:
			s.socket(w, r)
		}
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		http.Error(w, "GET only", 405)
		return
	}
	if r.URL.Path == "/version.json" {
		serveVersion(w, r)
		return
	}
	serveAsset(w, r)
}

const loopback = "127.0.0.1"

// Both HTTP origins use the same installation policy and transaction.
func Updates(ctx context.Context, config string) *update.Manager {
	return update.New(ctx, releaseVersion, config, hold)
}

// A host may not route its own NetBird IP back through the tunnel.
// This empty file only signals readiness. It carries no browser credentials.
func running(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	return busyLock(tryLock(f))
}

func lockPath(ip string, port int) (string, error) {
	conf, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(conf, "Amber Web", fmt.Sprintf("%s-%d.lock", ip, port)), nil
}

func Ready(ip string, port int) bool {
	path, err := lockPath(ip, port)
	return err == nil && running(path)
}

func endpoint(bin, session string, port int, ip string, allow func(string) bool) (*server, string, error) {
	if port < 1 || port > 65535 {
		return nil, "", fmt.Errorf("无效的网页端口")
	}
	if _, err := exec.LookPath(bin); err != nil || !filepath.IsAbs(bin) {
		return nil, "", fmt.Errorf("请检查 hc 路径")
	}
	lock, err := lockPath(ip, port)
	if err != nil {
		return nil, "", err
	}
	dir := filepath.Dir(lock)
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, "", err
	}
	if st, err := os.Lstat(dir); err != nil || !workspacefs.PrivateDir(st) {
		return nil, "", fmt.Errorf("Amber Web 需要私有目录")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, "", err
	}
	folders := workspacefs.New(home)
	s := &server{folders: folders, projects: projectfs.New(folders), share: filepath.Join(home, "Amber"), apps: releaseRoot(dir), bin: bin, session: session, host: fmt.Sprintf("%s:%d", ip, port), allow: allow}
	return s, lock, nil
}

func config(bin, session string, port int, network *meshnet.Network, peer string) (*server, string, error) {
	if network == nil || !meshnet.Address(network.IP()) || (peer != "" && !meshnet.Address(peer)) {
		return nil, "", errors.New("无效的 NetBird 地址")
	}

	return endpoint(bin, session, port, network.IP(), func(src string) bool { return (peer == "" || peer == src) && network.Allows(src) })
}

// The local instance has its own socket, Host, Origin, CSP and lock.
// Never fall back to it when a NetBird bind or peer check fails.
func localConfig(bin, session string, port int) (*server, string, error) {
	return endpoint(bin, session, port, loopback, func(src string) bool { return src == loopback })
}

// Listener keeps per-origin Host checks, HTTP lifetime and sockets separate.
// Cancelling its context also releases hijacked terminal and event connections.
type Listener struct {
	Auth                        *access.Manager
	Panes                       *PaneGroups
	Workspaces                  *Workspaces
	HC, Session, Peer, Releases string
	Port                        int
	Updates                     *update.Manager
}

// External only accepts requests from a local TLS reverse proxy. It never
// inherits the loopback listener's implicit authorization.
func (o Listener) External(ctx context.Context, port int) (func() error, error) {
	if o.Auth == nil {
		return nil, errors.New("公网认证未配置")
	}
	s, lock, err := localConfig(o.HC, o.Session, port)
	if err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp4", s.host)
	if err != nil {
		return nil, err
	}
	s.auth = o.Auth
	s.external = true
	s.host = strings.TrimPrefix(o.Auth.Origin, "https://")
	s.updates = o.Updates
	s.panes = o.Panes
	s.workspaces = o.Workspaces
	if o.Releases != "" {
		s.apps = o.Releases
	}
	if err = o.Auth.Activate(); err != nil {
		ln.Close()
		return nil, err
	}
	start, err := serveOn(ctx, s, lock, ln)
	if err == nil && s.updates != nil {
		s.updates.Ready()
	}
	return start, err
}
func (o Listener) Local(ctx context.Context) (func() error, error) {
	return o.bind(ctx, nil)
}

func (o Listener) NetBird(ctx context.Context, network *meshnet.Network) (func() error, error) {
	if network == nil {
		return nil, errors.New("缺少 NetBird 网络")
	}
	return o.bind(ctx, network)
}

func (o Listener) bind(ctx context.Context, network *meshnet.Network) (func() error, error) {
	var s *server
	var lock string
	var err error
	if network == nil {
		if o.Peer != "" {
			return nil, errors.New("本机入口不接受 NetBird 对端选项")
		}
		s, lock, err = localConfig(o.HC, o.Session, o.Port)
	} else {
		s, lock, err = config(o.HC, o.Session, o.Port, network, o.Peer)
	}
	if err != nil {
		return nil, err
	}
	if o.Releases != "" {
		s.apps = o.Releases
	}
	var listener net.Listener
	if network == nil {
		listener, err = net.Listen("tcp4", s.host)
	} else {
		listener, err = network.Listen(o.Port)
	}
	if err != nil {
		return nil, err
	}
	s.auth = o.Auth
	s.updates = o.Updates
	s.panes = o.Panes
	s.workspaces = o.Workspaces
	start, err := serveOn(ctx, s, lock, listener)
	if err == nil && s.updates != nil {
		s.updates.Ready()
	}
	return start, err
}

// Listen preserves the legacy Agent's explicit opt-in NetBird listener.
func Listen(bin, session string, port int, network *meshnet.Network, peer string) (func() error, error) {
	return (Listener{HC: bin, Session: session, Port: port, Peer: peer}).NetBird(context.Background(), network)
}

func serveOn(ctx context.Context, s *server, lockfile string, listener net.Listener) (func() error, error) {
	lease, err := hold(lockfile)
	if err != nil {
		listener.Close()
		return nil, err
	}
	log.Print("Amber Web ", s.origin(s.host))
	httpd := http.Server{Handler: s, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384,
		BaseContext: func(net.Listener) context.Context { return ctx }}
	return func() error {
		defer lease.Close()
		stop := context.AfterFunc(ctx, func() { httpd.Close() })
		defer stop()
		err := httpd.Serve(listener)
		if ctx.Err() != nil && errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}, nil
}

func hold(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = tryLock(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
