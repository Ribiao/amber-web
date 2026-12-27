package sysproxy

import (
	"strings"
	"testing"
)

func TestEndpoint(t *testing.T) {
	for _, bad := range []string{"a:0", "user:pass@host:80", "http://host:70000", "host:port", "http://:8080", "https://a:1/path", "socks5://host:1080", "a:1#url", "a:8080\ncmd"} {
		if endpoint(bad) != "" {
			t.Fatal("accepted invalid proxy")
		}
	}
	if endpoint("[::1]:8080") != "http://[::1]:8080" {
		t.Fatal("IPv6 proxy")
	}
}

func TestRules(t *testing.T) {
	s := settings{http: "http://localhost:8080", https: "http://localhost:8888", bypass: []string{"10.*", "192.168.*", "*.example.org", "<local>"}}
	v := s.agent("custom.test", "api.test")
	if v["http_proxy"] != s.http || v["HTTPS_PROXY"] != s.https || v["NO_PROXY"] != v["no_proxy"] {
		t.Fatal("proxy variables")
	}
	for _, n := range []string{"localhost", "10.0.0.0/8", "192.168.0.0/16", "example.org", "custom.test", "api.test"} {
		if !strings.Contains(v["NO_PROXY"], n) {
			t.Fatal("missing bypass", n)
		}
	}
	if !bypass("api.example.org", s.bypass) || bypass("otherexample.org", s.bypass) || !bypass("api.github.com", []string{".github.com:443"}) || bypass("github.com", []string{"github.com:80"}) {
		t.Fatal("bypass matching")
	}
	t.Setenv("HTTPS_PROXY", "http://private:test@localhost:1234")
	if !Environment().Explicit {
		t.Fatal("missed explicit proxy")
	}
}
