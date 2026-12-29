package desktop

import (
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestMeshIntegration(t *testing.T) {
	s, _ := fixture(t)
	s.host = "100.64.0.1:7823"

	s.allow = func(src string) bool { return src == "100.64.0.2" }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { r.RemoteAddr = "100.64.0.2:1881"; s.ServeHTTP(w, r) }))
	defer srv.Close()
	addr := srv.Listener.Addr().String()
	c := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	}}, Timeout: 3 * time.Second}
	origin := "http://" + s.host
	req, _ := http.NewRequest("POST", origin+"/api", strings.NewReader(`{"op":"list"}`))
	req.Header.Set("Origin", origin)

	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.Header.Get("Amber-Resume") != "1" {
		t.Fatal("resume checks not advertised")
	}
	if res.Header.Get("Amber-Resources") != "1" {
		t.Fatal("missing host metrics capability")
	}
	if res.Header.Get("Amber-Surface-Preload") != "1" {
		t.Fatal("missing surface preload capability")
	}
	wantWatch := runtime.GOOS == "darwin" || runtime.GOOS == "linux"
	if (res.Header.Get("Amber-Chat-Watch") == "1") != wantWatch {
		t.Fatal("chat watch capability differs from the platform implementation")
	}
	var tabs []tab
	if err = json.NewDecoder(res.Body).Decode(&tabs); err != nil || len(tabs) != 1 || tabs[0].Address != "t7" {
		t.Fatal(res.Status, err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 4*time.Second)
	defer stop()
	ws, _, err := websocket.Dial(ctx, "ws://"+s.host+"/events", &websocket.DialOptions{HTTPClient: c, HTTPHeader: http.Header{"Origin": {origin}}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	var msg []string
	if err = wsjson.Read(ctx, ws, &msg); err != nil || len(msg) != 2 || msg[1] != "ready" {
		t.Fatal(msg, err)
	}
	if err = wsjson.Write(ctx, ws, map[string]string{"op": "probe"}); err != nil {
		t.Fatal(err)
	}
	var reply string
	if err = wsjson.Read(ctx, ws, &reply); err != nil || reply != "alive" {
		t.Fatal(reply, err)
	}
	if err = wsjson.Write(ctx, ws, map[string]string{"op": "resources"}); err != nil {
		t.Fatal(err)
	}
	var sample struct{ Resources *resources }
	if err = wsjson.Read(ctx, ws, &sample); err != nil || sample.Resources == nil || sample.Resources.Disk == nil {
		t.Fatal(sample, err)
	}
	if err = wsjson.Write(ctx, ws, map[string]string{"op": "input"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err = ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("event stream accepted a terminal action")
	}
}
