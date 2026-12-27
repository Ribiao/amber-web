// Package sysproxy reads static desktop HTTP proxies. It never changes the
// web server's environment or executes auto-configuration scripts.
package sysproxy

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
)

type settings struct {
	http, https string
	bypass      []string
}

func endpoint(s string) string {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "://") {
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Hostname() == "" || u.Path != "" || strings.ContainsAny(s, "?#,;\\%") {
		return ""
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	if err != nil || port == 0 {
		return ""
	}
	return u.String()
}

func variable(k string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return os.Getenv(strings.ToLower(k))
}

// Only report presence, never transfer proxy URLs with credentials between
// the independently started HC daemon and Amber.
type Inherited struct {
	Explicit bool
	Bypass   string
}

func Environment() Inherited {
	return Inherited{variable("HTTP_PROXY") != "" || variable("HTTPS_PROXY") != "" || variable("ALL_PROXY") != "", variable("NO_PROXY")}
}

func Agent(ctx context.Context, probe func() (Inherited, error)) map[string]string {
	s := system(ctx)
	if s.http == "" && s.https == "" {
		return nil
	}
	inherited, err := probe()
	if err != nil || inherited.Explicit {
		return nil
	}
	return s.agent(inherited.Bypass, Environment().Bypass)
}

func (s settings) agent(extra ...string) map[string]string {
	env := map[string]string{}
	for k, v := range map[string]string{"HTTP_PROXY": s.http, "HTTPS_PROXY": s.https} {
		if v != "" {
			env[k] = v
			env[strings.ToLower(k)] = v
		}
	}
	// NO_PROXY is a portable subset of the desktop bypass syntax.
	rules := []string{"localhost", "127.0.0.1", "::1", "100.64.0.0/10"}
	for _, v := range s.bypass {
		v = strings.TrimSpace(v)
		if v == "" || strings.EqualFold(v, "<local>") {
			continue
		}
		if strings.HasSuffix(v, ".*") {
			octets := strings.Split(strings.TrimSuffix(v, ".*"), ".")
			if len(octets) <= 3 {
				if ip := net.ParseIP(strings.Join(octets, ".") + strings.Repeat(".0", 4-len(octets))); ip != nil {
					v = ip.String() + "/" + strconv.Itoa(8*len(octets))
				}
			}
		}
		rules = append(rules, strings.TrimPrefix(v, "*."))
	}
	for _, v := range extra {
		if v != "" {
			rules = append(rules, v)
		}
	}
	env["NO_PROXY"] = strings.Join(rules, ",")
	env["no_proxy"] = env["NO_PROXY"]
	return env
}

// For the updater's fixed HTTPS destinations, recheck settings per request
// (including the CDN redirect), not just once at web server startup.
func Update(req *http.Request) (*url.URL, error) {
	if req.URL.Scheme != "https" || variable("HTTPS_PROXY") != "" {
		return http.ProxyFromEnvironment(req)
	}
	s := system(req.Context())
	if s.https == "" {
		return http.ProxyFromEnvironment(req)
	}
	if bypass(req.URL.Hostname(), append(s.bypass, strings.Split(variable("NO_PROXY"), ",")...)) {
		return nil, nil
	}
	return url.Parse(s.https)
}

func bypass(host string, rules []string) bool {
	host = strings.ToLower(host)
	for _, r := range rules {
		r = strings.ToLower(strings.TrimSpace(r))
		r = strings.TrimSuffix(r, ":443")
		if r == "<local>" && !strings.Contains(host, ".") {
			return true
		}
		if ok, _ := path.Match(r, host); ok || r == host || strings.HasSuffix(host, "."+strings.TrimPrefix(r, ".")) {
			return true
		}
	}
	return false
}
