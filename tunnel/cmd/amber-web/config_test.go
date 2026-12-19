package main

import (
	"amber/internal/desktop"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func fixtureExe(t *testing.T) string {
	t.Helper()
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return bin
}
func testConfig(t *testing.T, contents string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "amber web.toml")
	if err := os.WriteFile(p, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestReadVersionWithoutDeployment(t *testing.T) {
	t.Setenv("HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("AMBER_WEB_CONFIG", "")
	for _, option := range []string{"-version", "--version-json"} {
		_, f, err := parse([]string{option}, true)
		if err != nil || f.open || f.version != (option == "-version") || f.versionJSON != (option == "--version-json") {
			t.Fatal(option, f, err)
		}
	}
	t.Setenv("AMBER_WEB_CONFIG", testConfig(t, "invalid"))
	if _, _, err := parse([]string{"--version-json"}, false); err != nil {
		t.Fatal(err)
	}
	for _, conflicting := range []string{"-status", "-init-config", "-version", "-open"} {
		if _, _, err := parse([]string{"-version-json", conflicting}, false); err == nil {
			t.Fatal(conflicting)
		}
	}
}

func TestPlatformTemplates(t *testing.T) {
	for platform, want := range map[string]string{"windows": "amber-web", "linux": "", "darwin": ""} {
		v, err := decodeConfig(defaultConfig(platform))
		if err != nil || v.HC.Session != want {
			t.Errorf("%s: session = %q, err = %v", platform, v.HC.Session, err)
		}
	}
	explicit, err := decodeConfig("[hc]\n")
	if err != nil || explicit.HC.Session != "" {
		t.Fatal("an explicit configuration must not change sessions")
	}
}

func TestDefaultsAndOverrides(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	p := filepath.Join(t.TempDir(), "Amber Web", "amber-web.toml")
	if err := createConfig(p); err != nil {
		t.Fatal(err)
	}
	if err := createConfig(p); !os.IsExist(err) {
		t.Fatal("existing file must survive", err)
	}
	st, _ := os.Stat(p)
	if !st.Mode().IsRegular() || (runtime.GOOS != "windows" && st.Mode().Perm() != 0600) {
		t.Fatal(st.Mode())
	}
	t.Setenv("AMBER_WEB_CONFIG", p)
	o, _, err := parse([]string{"-hc", fixtureExe(t)}, false)
	if err != nil || !o.local || !o.remote || o.Listen.Port != 1469 || o.path != p {
		t.Fatal(o, err)
	}
	custom := testConfig(t, fmt.Sprintf(`[listen]
addresses=["100.77.0.25"]
peer="100.77.0.19"
port=1468
[hc]
executable=%q
session="lab-1"`, fixtureExe(t)))
	o, _, err = parse([]string{"-config", custom}, false)
	if err != nil || o.local || o.pinned != "100.77.0.25" || o.HC.Session != "lab-1" || o.Listen.Port != 1468 {
		t.Fatal(o, err)
	}
	if o.checkIP("100.77.0.26") == nil || o.checkIP("100.77.0.25") != nil {
		t.Fatal("pin not respected")
	}
	o, _, err = parse([]string{"-config", custom, "-local-only", "-port", "19543", "-session", "testing"}, false)
	if err != nil || !o.local || o.remote || o.Listen.Peer != "" || o.Listen.Port != 19543 || o.HC.Session != "testing" {
		t.Fatal(o, err)
	}
	o, _, err = parse([]string{"-hc", fixtureExe(t), "-listen=localhost", "-port=1555"}, false)
	if err != nil || !o.local || o.remote || o.Listen.Port != 1555 {
		t.Fatal(o, err)
	}
	if _, _, err = parse([]string{"-config", custom + ".absent"}, false); err == nil {
		t.Fatal("missing explicit config silently fell back")
	}
}

func TestInvalidConfigDoesNotBind(t *testing.T) {
	for _, input := range []string{
		"", "[netbird]\nmanagement_url='https://invalid.example'", "[listen]\nport=1469",
		"[listen]\naddresses=[]", "[listen]\naddresses=['localhost']\nprot=42",
		"[listen]\naddresses=['localhost']\npeer='100.64.0.23'",
		"[listen]\naddresses=['127.0.0.1','localhost']", "[listen]\naddresses=['netbird','100.65.0.7']",
		"[listen]\naddresses=['0.0.0.0']", "[listen]\naddresses=['::']", "[listen]\naddresses=['192.168.1.1']",
		"[listen]\naddresses=['localhost']\nport=0", "[listen]\naddresses=['netbird']\nport=65536",
		"[listen]\naddresses=['netbird']\nport='1469'", "[listen]\naddresses=['localhost']\n[hc]\nsession='-flag'",
		"[listen]\naddresses=['localhost']\n[files]\nreleases='relative/dist'",
		"[listen]\naddresses=['localhost']\n[hc]\nexecutable='/does/not/exist'",
		"[listen]\naddresses=['localhost']\nport=1469\nport=9000",
	} {
		c, err := decodeConfig(input)
		if err == nil {
			if c.HC.Executable == "" {
				c.HC.Executable = fixtureExe(t)
			}
			err = (&options{config: c}).validate()
		}
		if err == nil {
			t.Errorf("unexpectedly accepted %q", input)
		}
	}
	t.Setenv("AMBER_WEB_CONFIG", testConfig(t, template))
	for _, args := range [][]string{{"-port=0"}, {"-local-only", "-peer=100.64.0.1"}, {"-local-only", "-netbird-only"}, {"-check-config", "-status"}, {"-listen="}, {"-netbird-only", "-listen=127.0.0.1"}} {
		if _, _, err := parse(append(args, "-hc", fixtureExe(t)), false); err == nil {
			t.Errorf("unexpectedly accepted %v", args)
		}
	}
}

func TestLocalLifetimeAndOrigin(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	c, err := decodeConfig(fmt.Sprintf("[listen]\nport=%d\naddresses=['localhost']\n[hc]\nexecutable=%q", port, fixtureExe(t)))
	if err != nil {
		t.Fatal(err)
	}
	o := options{config: c}
	if err = o.validate(); err != nil {
		t.Fatal(err)
	}
	l := o.listener()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err = l.NetBird(ctx, nil); err == nil {
		t.Fatal("missing mesh")
	}
	if _, err = l.Local(ctx); err == nil {
		t.Fatal("occupied port")
	}
	ln.Close()
	run, err := l.Local(ctx)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- run() }()
	r, err := o.inspect()
	if err != nil || !r.complete() || r.Remote != nil {
		t.Fatal(r, err)
	}
	client := &http.Client{Transport: &http.Transport{}, Timeout: 2 * time.Second}
	defer client.CloseIdleConnections()
	for _, name := range []string{"localhost", "127.0.0.1", "untrusted.example"} {
		host := name + ":" + strconv.Itoa(port)
		req, _ := http.NewRequest("GET", r.Local.URL, nil)
		req.Host = host
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		if name == "untrusted.example" {
			if res.StatusCode != 403 {
				t.Fatal("accepted another host")
			}
			continue
		}
		if res.StatusCode != 200 || !strings.Contains(res.Header.Get("Content-Security-Policy"), "ws://"+host+";") {
			t.Fatal(host, res.StatusCode)
		}
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if desktop.Ready("127.0.0.1", port) {
		t.Fatal("released lease still marked ready")
	}
}

func TestMeshWaitAndReplacement(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	attempts, launches := 0, 0
	next := func(lifetime context.Context, o options) (meshBinding, error) {
		attempts++
		if attempts == 1 {
			return meshBinding{}, errors.New("tunnel unavailable")
		}
		launches++
		n := launches
		return meshBinding{current: func() bool { return n != 1 }, serve: func() error {
			if n == 2 {
				cancel()
			}
			<-lifetime.Done()
			return nil
		}}, nil
	}
	if err := serveMesh(ctx, options{}, next, time.Millisecond); err != nil || launches != 2 || attempts != 3 || !errors.Is(ctx.Err(), context.Canceled) {
		t.Fatal(err, launches, attempts, ctx.Err())
	}
}

func TestExternalOnly(t *testing.T) {
	cfg := `[listen]
addresses=[]
[external]
enabled=true
port=7317
origin="https://amber.example.com"
`
	for _, s := range []string{strings.Replace(cfg, "https:", "http:", 1), strings.Replace(cfg, "7317", "1469", 1), strings.Replace(cfg, ".com", ".com/path", 1), cfg + "session_hours=25\n"} {
		if _, _, e := parse([]string{"-config", testConfig(t, s), "-hc", fixtureExe(t)}, false); e == nil {
			t.Fatal("invalid proxy accepted")
		}
	}
	args := []string{"-config", testConfig(t, cfg), "-hc", fixtureExe(t)}
	o, _, e := parse(args, false)
	if e != nil || o.local || o.remote || !o.External.Enabled || o.External.Hours != 4 {
		t.Fatal("external only", e)
	}
	o, _, e = parse(append(args, "-local-only"), false)
	if e != nil || !o.local || o.External.Enabled {
		t.Fatal("local override", e)
	}
}
