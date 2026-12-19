// Package access owns a single installation's paired devices and short-lived grants.
package access

import (
	"amber/internal/workspacefs"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const cookieName = "__Host-amber"

var encoding = base64.RawURLEncoding

func token() string { b := make([]byte, 32); rand.Read(b); return encoding.EncodeToString(b) }

type Device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Key  string `json:"key,omitempty"`
}
type Session struct {
	ID      string `json:"id"`
	Device  string `json:"device"`
	Client  string `json:"client"`
	Since   int64  `json:"since"`
	Expires int64  `json:"expires"`
	Online  bool   `json:"online"`
}
type lease struct {
	Session
	ctx     context.Context
	close   context.CancelFunc
	timer   *time.Timer
	sockets int
}
type ticket struct {
	until                        time.Time
	poll, code, approved, client string
	session, action              string
	scanned, declined            bool
}
type Manager struct {
	mu         sync.Mutex
	Origin     string
	dir, admin string
	ttl        time.Duration
	devices    map[string]Device
	sessions   map[string]*lease
	logins     map[string]*ticket
	nonces     map[string]time.Time
	invitation string
	until      time.Time
	rateWindow time.Time
	started    int
}

var hostPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]{1,5})?$`)

func Validate(origin string, hours int) error {
	u, e := url.Parse(origin)
	if e != nil || u.Scheme != "https" || !hostPattern.MatchString(u.Host) || origin != "https://"+u.Host || len(origin) > 230 || strings.ToLower(origin) != origin || strings.HasSuffix(origin, ":443") || hours < 1 || hours > 24 {
		return errors.New("external 需要小写 HTTPS 来源（不含路径或默认端口），有效期 1–24 小时")
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
			return errors.New("无效的 HTTPS 端口")
		}
	}
	for _, part := range strings.Split(u.Hostname(), ".") {
		if part == "" || len(part) > 63 || strings.HasPrefix(part, "-") || strings.HasSuffix(part, "-") {
			return errors.New("无效的 HTTPS 域名")
		}
	}
	return nil
}
func Directory(config string) string { return config + ".auth" }
func Open(config, origin string, hours int) (*Manager, error) {
	if err := Validate(origin, hours); err != nil {
		return nil, err
	}
	m := &Manager{Origin: origin, ttl: time.Duration(hours) * time.Hour, dir: Directory(config), admin: token(), devices: map[string]Device{}, sessions: map[string]*lease{}, logins: map[string]*ticket{}, nonces: map[string]time.Time{}}
	if err := os.MkdirAll(m.dir, 0700); err != nil {
		return nil, err
	}
	if st, e := os.Lstat(m.dir); e != nil || !workspacefs.PrivateDir(st) {
		return nil, errors.New("认证目录必须为私有目录")
	}
	data, err := os.ReadFile(filepath.Join(m.dir, "devices.json"))
	if err == nil {
		if json.Unmarshal(data, &m.devices) != nil || m.devices == nil {
			return nil, errors.New("设备记录损坏")
		}
		for id, d := range m.devices {
			if id == "" || d.ID != id || publicKey(d.Key) == nil {
				return nil, errors.New("设备密钥无效")
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return m, nil
}

// Publish only after the process has acquired the external listener.
func (m *Manager) Activate() error { return m.write("control", []byte(m.admin)) }
func (m *Manager) write(name string, data []byte) error {
	f, e := os.CreateTemp(m.dir, ".save-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = f.Write(data)
	if e == nil {
		e = f.Sync()
	}
	if e = errors.Join(e, f.Close()); e != nil {
		return e
	}
	return os.Rename(f.Name(), filepath.Join(m.dir, name))
}
func (m *Manager) save(devices map[string]Device) bool {
	data, e := json.Marshal(devices)
	if e != nil || m.write("devices.json", data) != nil {
		return false
	}
	m.devices = devices
	return true
}
func publicKey(key string) *ecdsa.PublicKey {
	der, e := encoding.DecodeString(key)
	if e != nil {
		return nil
	}
	raw, e := x509.ParsePKIXPublicKey(der)
	pub, ok := raw.(*ecdsa.PublicKey)
	if e != nil || !ok || pub.Curve != elliptic.P256() {
		return nil
	}
	return pub
}
func (m *Manager) verify(q request) bool {
	until, ok := m.nonces[q.Nonce]
	if !ok || !time.Now().Before(until) {
		return false
	}
	delete(m.nonces, q.Nonce)
	key := publicKey(m.devices[q.Device].Key)
	sig, e := encoding.DecodeString(q.Signature)
	if key == nil || e != nil || strings.ContainsAny(q.Op+q.Target, "\r\n") {
		return false
	}
	msg := strings.Join([]string{"amber-v1", m.Origin, q.Device, q.Nonce, q.Op, q.Target}, "\n")
	sum := sha256.Sum256([]byte(msg))
	return ecdsa.VerifyASN1(key, sum[:], sig)
}
func (m *Manager) remove(id string) bool {
	if _, ok := m.devices[id]; !ok {
		return false
	}
	next := maps.Clone(m.devices)
	delete(next, id)
	if !m.save(next) {
		return false
	}
	for k, s := range m.sessions {
		if s.Device == id {
			m.drop(k)
		}
	}
	for k, t := range m.logins {
		if t.approved == id {
			delete(m.logins, k)
		}
	}
	m.invitation = ""
	return true
}
func (m *Manager) drop(k string) {
	if s := m.sessions[k]; s != nil {
		s.timer.Stop()
		s.close()
		delete(m.sessions, k)
	}
}
func (m *Manager) logoutAll() {
	for k := range m.sessions {
		m.drop(k)
	}
	clear(m.logins)
	clear(m.nonces)
}
func (m *Manager) issue(w http.ResponseWriter, device, client string) bool {
	if _, ok := m.devices[device]; !ok || len(m.sessions) >= 256 {
		return false
	}
	secret := token()
	now := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), m.ttl)
	s := &lease{Session: Session{ID: token(), Device: device, Client: client, Since: now.Unix(), Expires: now.Add(m.ttl).Unix()}, ctx: ctx, close: cancel}
	m.sessions[secret] = s
	s.timer = time.AfterFunc(m.ttl, func() { m.mu.Lock(); defer m.mu.Unlock(); m.drop(secret) })
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: secret, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, Path: "/", MaxAge: int(m.ttl.Seconds())})
	return true
}
func secret(r *http.Request) string {
	if c, e := r.Cookie(cookieName); e == nil {
		return c.Value
	}
	return ""
}
func (m *Manager) Authorize(r *http.Request) (*http.Request, func(), bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[secret(r)]
	if s == nil || s.ctx.Err() != nil {
		return r, nil, false
	}
	socket := r.URL.Path == "/events" || r.URL.Path == "/attach"
	if socket {
		s.sockets++
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(s.ctx, cancel)
	return r.WithContext(ctx), func() {
		stop()
		cancel()
		if socket {
			m.mu.Lock()
			s.sockets--
			m.mu.Unlock()
		}
	}, true
}
