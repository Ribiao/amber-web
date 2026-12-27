package sysproxy

import (
	"context"
	"golang.org/x/sys/windows/registry"
	"strings"
)

func system(context.Context) settings {
	k, err := registry.OpenKey(registry.CURRENT_USER, "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", registry.QUERY_VALUE)
	if err != nil {
		return settings{}
	}
	defer k.Close()
	enabled, _, _ := k.GetIntegerValue("ProxyEnable")
	pac, _, _ := k.GetStringValue("AutoConfigURL")
	if enabled != 1 || pac != "" {
		return settings{}
	}
	server, _, _ := k.GetStringValue("ProxyServer")
	override, _, _ := k.GetStringValue("ProxyOverride")
	return parseWin(server, override)
}
func parseWin(server, override string) settings {
	s := settings{bypass: strings.Split(override, ";")}
	if !strings.Contains(server, "=") {
		s.http = endpoint(server)
		s.https = s.http
		return s
	}
	for _, v := range strings.Split(server, ";") {
		proto, addr, _ := strings.Cut(v, "=")
		switch strings.ToLower(strings.TrimSpace(proto)) {
		case "http":
			s.http = endpoint(addr)
		case "https":
			s.https = endpoint(addr)
		}
	}
	return s
}
