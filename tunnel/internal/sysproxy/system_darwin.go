package sysproxy

import (
	"context"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func system(parent context.Context) settings {
	ctx, cancel := context.WithTimeout(parent, time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return settings{}
	}
	return parseMac(string(data))
}
func parseMac(raw string) settings {
	fields := map[string]string{}
	var s settings
	inList := false
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "}" {
			inList = false
			continue
		}
		k, v, ok := strings.Cut(line, " : ")
		if !ok {
			continue
		}
		if k == "ExceptionsList" {
			inList = true
			continue
		}
		if inList {
			if _, err := strconv.Atoi(k); err == nil {
				s.bypass = append(s.bypass, v)
			}
			continue
		}
		fields[k] = v
	}
	if fields["ProxyAutoConfigEnable"] == "1" || fields["ProxyAutoDiscoveryEnable"] == "1" {
		return settings{}
	}
	get := func(k string) string {
		if fields[k+"Enable"] != "1" {
			return ""
		}
		return endpoint(net.JoinHostPort(fields[k+"Proxy"], fields[k+"Port"]))
	}
	s.http = get("HTTP")
	s.https = get("HTTPS")
	return s
}
