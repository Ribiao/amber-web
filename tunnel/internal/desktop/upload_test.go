package desktop

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUploadChecks(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Amber")
	s := server{host: "100.64.0.1:7823", share: dir, allow: func(ip string) bool { return ip == "100.64.0.2" }}
	origin := "http://" + s.host
	for _, tc := range []struct {
		name, from, source, body string
		want                     int
	}{
		{"test", "http://other", "100.64.0.2:3012", "no", 403},
		{"test", origin, "100.64.0.3:3012", "no", 403},
		{"..%2Ftest", origin, "100.64.0.2:3012", "no", 400},
		{"%2Esecret", origin, "100.64.0.2:3012", "no", 400},
		{"hello%20world.txt", origin, "100.64.0.2:3012", "first", 200},
		{"hello%20world.txt", origin, "100.64.0.2:3012", "second", 409},
	} {
		r := httptest.NewRequest("POST", origin+"/upload?name="+tc.name, strings.NewReader(tc.body))
		r.Header.Set("Origin", tc.from)
		r.RemoteAddr = tc.source
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatal(tc.name, w.Code)
		}
	}
	b, err := os.ReadFile(filepath.Join(dir, "hello world.txt"))
	if err != nil || string(b) != "first" {
		t.Fatal("upload overwritten", err)
	}
	list, err := os.ReadDir(dir)
	if err != nil || len(list) != 1 {
		t.Fatal("leftover temporary files", err)
	}
}
