package access

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const site = "https://amber.example.com"

func testManager(t *testing.T, config string) *Manager {
	t.Helper()
	m, e := Open(config, site, 4)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { m.mu.Lock(); defer m.mu.Unlock(); m.logoutAll() })
	return m
}
func (m *Manager) call(path string, q request) (result, *httptest.ResponseRecorder) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", site+"/auth/"+path, nil)
	return m.handle(w, r, q, true), w
}
func (m *Manager) bind(t *testing.T) (string, *ecdsa.PrivateKey) {
	t.Helper()
	k, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	m.invitationQR()
	q := request{Target: m.invitation, Key: encoding.EncodeToString(der), Name: "phone"}
	res, _ := m.call("pair", q)
	if res == nil {
		t.Fatal("pair")
	}
	if again, _ := m.call("pair", q); again != nil {
		t.Fatal("invitation replay")
	}
	return res["device"].(string), k
}
func (m *Manager) signed(id string, key *ecdsa.PrivateKey, op, target string) request {
	n, _ := m.call("nonce", request{Device: id})
	q := request{Op: op, Target: target, Device: id, Nonce: n["nonce"].(string)}
	hash := sha256.Sum256([]byte(strings.Join([]string{"amber-v1", site, id, q.Nonce, op, target}, "\n")))
	sig, _ := ecdsa.SignASN1(rand.Reader, key, hash[:])
	q.Signature = encoding.EncodeToString(sig)
	return q
}
func TestPairLoginRevoke(t *testing.T) {
	cfg := filepath.Join(t.TempDir(), "config")
	m := testManager(t, cfg)
	id, k := m.bind(t)
	id2, k2 := m.bind(t)
	start, _ := m.call("start", request{})
	target := start["id"].(string)
	poll := request{Target: target, Poll: start["poll"].(string)}
	signedTarget := target + "|" + start["code"].(string)
	bad := m.signed(id, k2, "approve", signedTarget)
	if out, _ := m.call("device", bad); out != nil {
		t.Fatal("wrong key")
	}
	bad = m.signed(id, k, "list", "")
	bad.Op = "invite"
	if out, _ := m.call("device", bad); out != nil {
		t.Fatal("substitution")
	}
	if out, _ := m.call("poll", poll); out["waiting"] != true {
		t.Fatal("unexpected approval")
	}
	approve := m.signed(id, k, "approve", signedTarget)
	if out, _ := m.call("device", approve); out == nil {
		t.Fatal("approval")
	}
	if out, _ := m.call("device", approve); out != nil {
		t.Fatal("replay")
	}
	if out, _ := m.call("poll", request{Target: target}); out != nil {
		t.Fatal("QR cannot claim session")
	}
	out, w := m.call("poll", poll)
	if out == nil {
		t.Fatal("poll")
	}
	if out, _ := m.call("poll", poll); out != nil {
		t.Fatal("poll replay")
	}
	c := w.Result().Cookies()[0]
	if !c.HttpOnly || !c.Secure || c.Path != "/" || c.MaxAge != 14400 || c.SameSite != http.SameSiteStrictMode {
		t.Fatal("unsafe cookie")
	}
	r := httptest.NewRequest("GET", site+"/events", nil)
	r.AddCookie(c)
	attached, finish, ok := m.Authorize(r)
	if !ok {
		t.Fatal("session")
	}
	defer finish()
	sessions := m.list(true, "")["sessions"].([]Session)
	if len(sessions) != 1 || !sessions[0].Online {
		t.Fatal("online")
	}
	if _, _, ok := testManager(t, cfg).Authorize(r); ok {
		t.Fatal("persisted session")
	}
	if out, _ := m.call("device", m.signed(id2, k2, "remove", id)); out == nil {
		t.Fatal("remove")
	}
	select {
	case <-attached.Context().Done():
	case <-time.After(time.Second):
		t.Fatal("open connection survived")
	}
	if _, _, ok := m.Authorize(r); ok {
		t.Fatal("revoked session")
	}
	restarted := testManager(t, cfg)
	if len(restarted.devices) != 1 || restarted.devices[id2].ID != id2 {
		t.Fatal("persistence")
	}
	if out, _ := restarted.call("device", restarted.signed(id2, k2, "open", "")); out == nil {
		t.Fatal("native login")
	}
	if restarted.manage(request{Op: "reset"}, false, "") != nil {
		t.Fatal("browser reset")
	}
	restarted.manage(request{Op: "reset"}, true, "")
	if len(restarted.sessions)+len(restarted.devices)+len(testManager(t, cfg).devices) != 0 {
		t.Fatal("reset")
	}
}
func TestFailClosed(t *testing.T) {
	cfg := filepath.Join(t.TempDir(), "config")
	m := testManager(t, cfg)
	if out, _ := m.call("start", request{}); out["unpaired"] != true {
		t.Fatal("unexpected bootstrap")
	}
	if out, _ := m.call("control", request{Op: "setup"}); out != nil {
		t.Fatal("anonymous control")
	}
	m.invitationQR()
	m.until = time.Now().Add(-time.Second)
	if out, _ := m.call("pair", request{Target: m.invitation}); out != nil {
		t.Fatal("expired")
	}
	if err := os.WriteFile(filepath.Join(m.dir, "devices.json"), []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(cfg, site, 4); err == nil {
		t.Fatal("corrupt state")
	}
}
func TestExpires(t *testing.T) {
	m := testManager(t, filepath.Join(t.TempDir(), "config"))
	id, key := m.bind(t)
	m.ttl = 100 * time.Millisecond
	_, w := m.call("device", m.signed(id, key, "open", ""))
	r := httptest.NewRequest("GET", site+"/attach", nil)
	r.AddCookie(w.Result().Cookies()[0])
	active, finish, ok := m.Authorize(r)
	if !ok {
		t.Fatal("unauthorized")
	}
	defer finish()
	select {
	case <-active.Context().Done():
	case <-time.After(time.Second):
		t.Fatal("expiry")
	}
	if _, _, ok := m.Authorize(r); ok {
		t.Fatal("expired")
	}
}

func TestBrowserManagementNeedsIndependentDeviceApproval(t *testing.T) {
	m := testManager(t, filepath.Join(t.TempDir(), "config"))
	id, k := m.bind(t)
	r := httptest.NewRequest("POST", site+"/auth/manage", nil)
	_, w := m.call("device", m.signed(id, k, "open", ""))
	r.AddCookie(w.Result().Cookies()[0])
	call := func(op, target string) result {
		return m.handle(httptest.NewRecorder(), r, request{Op: op, Target: target}, true)
	}
	for _, op := range []string{"invite", "reset", "remove"} {
		if call(op, id) != nil {
			t.Fatal("no step-up", op)
		}
	}
	ticket := call("request", "invite")
	ref := ticket["id"].(string)
	code := ticket["code"].(string)
	if call("check", ref)["waiting"] != true {
		t.Fatal("premature invite")
	}
	if reply, _ := m.call("device", m.signed(id, k, "approve", ref+"|"+code)); reply != nil {
		t.Fatal("login approval used for admin")
	}
	if reply, _ := m.call("device", m.signed(id, k, "confirm", ref+"|"+code+"|reset")); reply != nil {
		t.Fatal("wrong action")
	}
	if reply, _ := m.call("device", m.signed(id, k, "confirm", ref+"|"+code+"|invite")); reply == nil {
		t.Fatal("denied valid confirmation")
	}
	if call("check", ref)["qr"] == nil || call("check", ref) != nil {
		t.Fatal("grant must work once")
	}
	if call("logout", "") == nil || call("list", "") != nil {
		t.Fatal("logout")
	}
}

func TestPreviewAndDecline(t *testing.T) {
	m := testManager(t, filepath.Join(t.TempDir(), "config"))
	id, k := m.bind(t)
	start, _ := m.call("start", request{})
	poll := request{Target: start["id"].(string), Poll: start["poll"].(string)}
	qr := poll.Target + "|" + start["code"].(string)
	call := func(op, target string) result {
		v, _ := m.call("device", m.signed(id, k, op, target))
		return v
	}
	if call("preview", qr+"|reset") != nil || call("decline", qr+"|invite") != nil {
		t.Fatal("mismatched action")
	}
	if out := call("preview", qr); out["client"] == nil || out["hours"] != 4 {
		t.Fatal("preview")
	}
	if out, w := m.call("poll", poll); out["waiting"] != true || out["scanned"] != true || len(w.Result().Cookies()) != 0 {
		t.Fatal("preview granted access")
	}
	if call("decline", qr) == nil || call("approve", qr) != nil {
		t.Fatal("reused rejection")
	}
	if out, w := m.call("poll", poll); out["declined"] != true || len(w.Result().Cookies()) != 0 {
		t.Fatal("decline")
	}
	if out, _ := m.call("poll", poll); out != nil {
		t.Fatal("replay")
	}
}

func TestReplaceLogin(t *testing.T) {
	m := testManager(t, filepath.Join(t.TempDir(), "config"))
	id, k := m.bind(t)
	prev, _ := m.call("start", request{})
	ticket := prev["id"].(string)
	poll := request{Target: ticket, Poll: prev["poll"].(string)}
	m.call("start", request{Target: ticket})
	if out, _ := m.call("poll", poll); out["waiting"] != true {
		t.Fatal("another browser invalidated ticket")
	}
	m.call("start", poll)
	if out, _ := m.call("device", m.signed(id, k, "approve", ticket+"|"+prev["code"].(string))); out != nil {
		t.Fatal("replaced ticket usable")
	}
}

func TestSessionPrivacy(t *testing.T) {
	m := testManager(t, filepath.Join(t.TempDir(), "config"))
	id, key := m.bind(t)
	login, w := m.call("device", m.signed(id, key, "open", ""))
	if login["ok"] != true || len(w.Result().Cookies()) != 1 {
		t.Fatal("expected an authenticated test session")
	}
	cookie := w.Result().Cookies()[0]
	start, _ := m.call("start", request{})
	m.invitationQR()

	r := httptest.NewRequest("POST", site+"/auth/manage", strings.NewReader(`{"op":"list"}`))
	r.Header.Set("Origin", site)
	r.Header.Set("Content-Type", "application/json")
	r.AddCookie(cookie)
	list := httptest.NewRecorder()
	m.Serve(list, r, true, site)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), id) {
		t.Fatal("missing device in session list")
	}
	if strings.Contains(list.Body.String(), m.devices[id].Key) {
		t.Fatal("device list exposed the verification key")
	}
	// Write the device registry again while the session and both tickets are live.
	if !m.save(m.devices) {
		t.Fatal("save test registry")
	}
	stored, err := os.ReadFile(filepath.Join(m.dir, "devices.json"))
	if err != nil || !strings.Contains(string(stored), m.devices[id].Key) {
		t.Fatal("missing persisted verification key")
	}
	for _, sensitive := range []string{cookie.Value, m.admin, m.invitation, start["poll"].(string), start["id"].(string)} {
		if strings.Contains(list.Body.String(), sensitive) || strings.Contains(string(stored), sensitive) {
			t.Fatal("authentication material escaped into the device list or registry")
		}
	}
}
