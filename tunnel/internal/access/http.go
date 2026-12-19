package access

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/skip2/go-qrcode"
)

type request struct {
	Op, Target, Device, Nonce, Signature, Key, Name, Poll string
}
type result map[string]any

func client(ua string) string {
	browser, os := "浏览器", "其他系统"
	for _, p := range [][2]string{{"Edg/", "Edge"}, {"Chrome/", "Chrome"}, {"Firefox/", "Firefox"}, {"Safari/", "Safari"}} {
		if strings.Contains(ua, p[0]) {
			browser = p[1]
			break
		}
	}
	for _, p := range [][2]string{{"Android", "Android"}, {"iPhone", "iOS"}, {"iPad", "iPadOS"}, {"Windows", "Windows"}, {"Macintosh", "macOS"}, {"Linux", "Linux"}} {
		if strings.Contains(ua, p[0]) {
			os = p[1]
			break
		}
	}
	return browser + " · " + os
}
func (m *Manager) invitationQR() result {
	m.invitation = token()
	m.until = time.Now().Add(5 * time.Minute)
	return result{"qr": "amber:1|pair|" + m.Origin + "|" + m.invitation}
}
func (m *Manager) list(admin bool, current string) result {
	devices := []Device{}
	sessions := []Session{}
	for _, d := range m.devices {
		d.Key = ""
		devices = append(devices, d)
	}
	for _, s := range m.sessions {
		row := s.Session
		row.Online = s.sockets > 0
		sessions = append(sessions, row)
	}
	return result{"devices": devices, "sessions": sessions, "admin": admin, "current": current, "origin": m.Origin}
}
func (m *Manager) manage(q request, admin bool, current string) result {
	switch q.Op {
	case "list":
		return m.list(admin, current)
	case "kick":
		for k, s := range m.sessions {
			if s.ID == q.Target {
				m.drop(k)
				return result{}
			}
		}
	case "all":
		m.logoutAll()
		return result{}
	case "invite":
		if admin {
			return m.invitationQR()
		}
	case "remove":
		if admin && m.remove(q.Target) {
			return result{}
		}
	case "reset":
		if admin && m.save(map[string]Device{}) {
			m.logoutAll()
			return m.invitationQR()
		}
	}
	return nil
}
func (m *Manager) start(now time.Time, r *http.Request, session, action string) result {
	for id, t := range m.logins {
		if !now.Before(t.until) {
			delete(m.logins, id)
		}
	}
	if len(m.devices) == 0 {
		return result{"unpaired": true}
	}
	if now.Sub(m.rateWindow) >= time.Second {
		m.rateWindow = now
		m.started = 0
	}
	if len(m.logins) >= 512 || m.started >= 12 {
		return nil
	}
	m.started++
	n, e := rand.Int(rand.Reader, big.NewInt(1000000))
	if e != nil {
		return nil
	}
	id := token()
	t := &ticket{until: now.Add(2 * time.Minute), poll: token(), code: fmt.Sprintf("%06d", n.Int64()), client: client(r.UserAgent())}
	m.logins[id] = t
	if action != "" {
		t.action = action
		t.session = session
		return result{"qr": "amber:1|manage|" + m.Origin + "|" + id + "|" + t.code + "|" + action, "id": id, "code": t.code}
	}
	return result{"qr": "amber:1|login|" + m.Origin + "|" + id + "|" + t.code, "id": id, "code": t.code, "poll": t.poll}

}

// Web management grants are single-use and bound to one action, its target
// and the requesting session. They never promote the session to an admin.
func (m *Manager) browserAction(r *http.Request, s *lease, q request, now time.Time) result {
	if q.Op == "request" {
		op, id, _ := strings.Cut(q.Target, ".")
		if q.Target != "invite" && q.Target != "reset" && (op != "remove" || m.devices[id].ID == "") {
			return nil
		}
		return m.start(now, r, s.ID, q.Target)
	}
	t := m.logins[q.Target]
	if t == nil || t.session != s.ID || !now.Before(t.until) {
		return nil
	}
	if t.declined {
		delete(m.logins, q.Target)
		return result{"declined": true}
	}
	if t.approved == "" {
		return result{"waiting": true, "scanned": t.scanned}
	}
	delete(m.logins, q.Target)
	op, id, _ := strings.Cut(t.action, ".")
	return m.manage(request{Op: op, Target: id}, true, s.ID)
}
func (m *Manager) handle(w http.ResponseWriter, r *http.Request, q request, external bool) result {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	switch r.URL.Path {
	case "/auth/control":
		if external && subtle.ConstantTimeCompare([]byte(r.Header.Get("Amber-Control")), []byte(m.admin)) == 1 {
			if q.Op == "setup" && len(m.devices) == 0 {
				return m.invitationQR()
			}
			if q.Op == "reset" {
				return m.manage(q, true, "")
			}
		}
	case "/auth/manage":
		if !external {
			return m.manage(q, true, "")
		}
		if s := m.sessions[secret(r)]; s != nil && s.ctx.Err() == nil {
			if q.Op == "request" || q.Op == "check" {
				return m.browserAction(r, s, q, now)
			}
			if q.Op == "logout" {
				m.drop(secret(r))
				http.SetCookie(w, &http.Cookie{Name: cookieName, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1})
				return result{}
			}
			return m.manage(q, false, s.ID)
		}
	}
	if !external {
		return nil
	}
	switch r.URL.Path {
	case "/auth/start":
		// Only the requesting tab can replace an outstanding login.
		if old := m.logins[q.Target]; old != nil && old.session == "" && old.poll == q.Poll {
			delete(m.logins, q.Target)
		}
		return m.start(now, r, "", "")
	case "/auth/poll":
		t := m.logins[q.Target]
		if t == nil || t.session != "" || !now.Before(t.until) || t.poll != q.Poll {
			return nil
		}
		if t.declined {
			delete(m.logins, q.Target)
			return result{"declined": true}
		}
		if t.approved == "" {
			return result{"waiting": true, "scanned": t.scanned}
		}
		delete(m.logins, q.Target)
		if m.issue(w, t.approved, t.client) {
			return result{"ok": true}
		}
	case "/auth/pair":
		if q.Target == "" || subtle.ConstantTimeCompare([]byte(q.Target), []byte(m.invitation)) != 1 || !now.Before(m.until) || len(m.devices) >= 64 || len(q.Name) > 96 || strings.TrimSpace(q.Name) == "" || publicKey(q.Key) == nil {
			return nil
		}
		d := Device{ID: token(), Name: q.Name, Key: q.Key}
		m.devices[d.ID] = d
		if !m.save(m.devices) {
			delete(m.devices, d.ID)
			return nil
		}
		m.invitation = ""
		return result{"device": d.ID}
	case "/auth/nonce":
		for k, t := range m.nonces {
			if !now.Before(t) {
				delete(m.nonces, k)
			}
		}
		if _, ok := m.devices[q.Device]; !ok || len(m.nonces) >= 512 {
			return nil
		}
		n := token()
		m.nonces[n] = now.Add(time.Minute)
		return result{"nonce": n, "preview": true}
	case "/auth/device":
		if !m.verify(q) {
			return nil
		}
		switch q.Op {
		case "preview", "decline", "approve", "confirm":
			id, rest, _ := strings.Cut(q.Target, "|")
			code, action, _ := strings.Cut(rest, "|")
			t := m.logins[id]
			if t == nil || t.action != action || t.code != code || !now.Before(t.until) || t.approved != "" || t.declined {
				return nil
			}
			// A signed preview only acknowledges a scan. Existing apps can
			// still approve directly, scoped to the exact encoded action.
			switch q.Op {
			case "preview":
				t.scanned = true
				info := result{"client": t.client, "remaining": int(time.Until(t.until).Seconds()), "hours": int(m.ttl.Hours())}
				if target, ok := strings.CutPrefix(action, "remove."); ok {
					info["name"] = m.devices[target].Name
				}
				return info
			case "decline":
				t.declined = true
				return result{}
			default:
				if (q.Op == "confirm") != (action != "") {
					return nil
				}
				t.approved = q.Device
				return result{}
			}
		case "open":
			if m.issue(w, q.Device, "Amber · Android") {
				return result{"ok": true}
			}
		case "list", "invite", "remove", "kick", "all":
			return m.manage(q, true, "")
		}
	}
	return nil
}
func (m *Manager) Serve(w http.ResponseWriter, r *http.Request, external bool, origin string) {
	// Native clients do not send Origin. Browser operations require an exact match.
	source := r.Header.Get("Origin")
	browser := r.URL.Path == "/auth/start" || r.URL.Path == "/auth/poll" || r.URL.Path == "/auth/manage"
	if r.Method != "POST" || (browser && source != origin) || (!browser && source != "") || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "请求被拒绝", 403)
		return
	}
	var q request
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&q) != nil {
		http.Error(w, "请求格式无效", 400)
		return
	}
	out := m.handle(w, r, q, external)
	if out == nil {
		if external && r.URL.Path == "/auth/manage" {
			m.mu.Lock()
			l := m.sessions[secret(r)]
			m.mu.Unlock()
			if l == nil || l.ctx.Err() != nil {
				http.Error(w, "登录已失效", 401)
				return
			}
		}
		http.Error(w, "授权无效或已过期", 403)
		return
	}
	if qr, ok := out["qr"].(string); ok && browser {
		png, e := qrcode.Encode(qr, qrcode.Medium, -8)
		if e != nil {
			http.Error(w, "无法生成二维码", 500)
			return
		}
		out["image"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
		delete(out, "qr")
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}
