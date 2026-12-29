package desktop

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestVersionPublicFieldsAndAccess(t *testing.T) {
	s := server{host: "127.0.0.1:1469", allow: func(string) bool { return true }}
	request := func(method, host string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://"+host+"/version.json?v=stale", nil)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("version data must not be cached")
		}
		return w
	}
	w := request("GET", s.host)
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		t.Fatal(w.Code, w.Header())
	}
	info := CurrentVersion()
	_, key := static()
	var fields map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &fields); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"version": info.Version, "build": info.Build, "os": info.OS, "arch": info.Arch, "assets": strings.TrimPrefix(key, "v=")}
	if info.Commit != "" {
		want["commit"] = info.Commit
	}
	if len(fields) != len(want) {
		t.Fatalf("unexpected public fields %v", fields)
	}
	for name, value := range want {
		if value == "" || fields[name] != value {
			t.Errorf("invalid field %s", name)
		}
	}
	head := request("HEAD", s.host)
	if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(w.Body.Len()) {
		t.Fatal("incorrect HEAD response")
	}
	if request("POST", s.host).Code != 405 || request("GET", "other.example").Code != 403 {
		t.Fatal("version must use the server method and Host checks")
	}
	s.allow = func(string) bool { return false }
	if request("GET", s.host).Code != 403 {
		t.Fatal("rejected peer read version")
	}
}

func TestStaticRelease(t *testing.T) {
	s := server{host: "127.0.0.1:7823", allow: func(string) bool { return true }}
	get := func(method, url, accept string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://"+s.host+url, nil)
		r.Header.Set("Accept-Encoding", accept)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	_, key := static()
	if len(key) != 34 {
		t.Fatal(key)
	}
	for _, url := range []string{"/", "/?" + key, "/index.html?" + key, "/screen.js?v=other", "/screen.js?" + key + "&x=1", "/api?" + key, "/download?" + key} {
		w := get("GET", url, "gzip")
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(url, w.Header())
		}
	}
	for _, page := range []string{"/", "/surface"} {
		html := get("GET", page, "").Body.String()
		for _, ref := range []string{".js\"", ".css\"", ".svg\""} {
			if strings.Contains(html, ref) {
				t.Fatal("unversioned reference", page, ref)
			}
		}
		if !strings.Contains(html, ".js?"+key+"\"") {
			t.Fatal("missing version", page)
		}
	}
	for _, url := range []string{"/ghostty-web.js", "/vt-worker.js", "/vt-client.js", "/surface", "/screen.js", "/app.css", "/terminal-stream.js", "/terminal-batch.js", "/zstd.wasm", "/ghostty-vt.wasm"} {
		url += "?" + key
		plain := get("GET", url, "gzip;q=0, br")
		policy := plain.Header().Get("Content-Security-Policy")
		if strings.HasPrefix(url, "/vt-worker.js?") {
			if !strings.Contains(policy, "connect-src 'none'") || !strings.Contains(policy, "worker-src 'none'") {
				t.Fatal("worker network permissions", policy)
			}
		} else if !strings.HasPrefix(url, "/surface?") && policy != "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" {
			t.Fatal("unexpected asset permissions", url, policy)
		}
		if strings.Contains(url, ".wasm?") && plain.Header().Get("Content-Type") != "application/wasm" {
			t.Fatal("invalid WASM MIME", url)
		}
		packed := get("GET", url, "br, GZip;q=0.5")
		head := get("HEAD", url, "gzip")
		if packed.Code != 200 || packed.Header().Get("Vary") != "Accept-Encoding" || packed.Header().Get("Content-Encoding") != "gzip" || packed.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" {
			t.Fatal(url, packed.Header())
		}
		if head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(packed.Body.Len()) || packed.Body.Len() >= plain.Body.Len() {
			t.Fatal("size", url)
		}
		zr, err := gzip.NewReader(packed.Body)
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(zr)
		zr.Close()
		if err != nil || !bytes.Equal(b, plain.Body.Bytes()) {
			t.Fatal(url, err)
		}
	}
	s.allow = func(string) bool { return false }
	w := get("GET", "/screen.js?"+key, "gzip")
	if w.Code != 403 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code)
	}
}
