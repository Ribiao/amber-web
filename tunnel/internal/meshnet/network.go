// Package meshnet binds Amber services to the active NetBird interface.
package meshnet

import (
	"amber/internal/hostexec"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type status struct {
	IP    string `json:"netbirdIp"`
	Peers struct {
		Details []struct {
			IP        string `json:"netbirdIp"`
			PublicKey string `json:"publicKey"`
			Status    string `json:"status"`
		} `json:"details"`
	} `json:"peers"`
}

func address(value string) string {
	ip, _, _ := strings.Cut(value, "/")
	return ip
}

var mesh = netip.MustParsePrefix("100.64.0.0/10")

func Address(s string) bool {
	ip, err := netip.ParseAddr(s)
	return err == nil && mesh.Contains(ip)
}
func readStatus() (status, error) {
	var s status
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	candidates := []string{"netbird", "/opt/homebrew/bin/netbird", "/usr/local/bin/netbird", "/usr/bin/netbird"}
	if runtime.GOOS == "windows" {
		candidates = []string{"netbird.exe"}
		if dir := os.Getenv("ProgramFiles"); filepath.IsAbs(dir) {
			candidates = append([]string{filepath.Join(dir, "Netbird", "netbird.exe")}, candidates...)
		}
	}
	var bin string
	var err error
	for _, candidate := range candidates {
		if bin, err = exec.LookPath(candidate); err == nil && filepath.IsAbs(bin) {
			break
		}
	}
	if err != nil || !filepath.IsAbs(bin) {
		return s, errors.New("未找到 netbird 命令")
	}
	out, err := hostexec.Command(ctx, bin, "status", "--json").Output()
	if err != nil {
		return s, errors.New("请先启动 NetBird，确认 netbird status --json 可用")
	}
	if json.Unmarshal(out, &s) != nil || !Address(address(s.IP)) {
		return s, errors.New("未找到 NetBird IPv4")
	}
	return s, nil
}

type Network struct {
	ip    string
	index int
	mu    sync.Mutex
	last  status
	until time.Time
}

func Discover() (*Network, error) {
	s, err := readStatus()
	if err != nil {
		return nil, err
	}
	ip := address(s.IP)
	ifs, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	for _, iface := range ifs {
		if matches(&iface, ip) {
			return &Network{ip: ip, index: iface.Index, last: s, until: time.Now().Add(5 * time.Second)}, nil
		}
	}
	return nil, errors.New("NetBird 地址未关联活动的隧道网卡")
}

func matches(iface *net.Interface, ip string) bool {
	if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 || !tunnelInterface(iface) {
		return false
	}
	addrs, _ := iface.Addrs()
	for _, a := range addrs {
		if address(a.String()) == ip {
			return true
		}
	}
	return false
}

// Current checks the operating system only. No daemon or subprocess on idle ticks.
func (n *Network) Current() bool {
	iface, err := net.InterfaceByIndex(n.index)
	return err == nil && matches(iface, n.ip)
}
func (s status) allows(local, remote string) bool {
	if !Address(remote) || address(s.IP) != local {
		return false
	}
	for _, p := range s.Peers.Details {
		if address(p.IP) == remote && p.PublicKey != "" && strings.EqualFold(p.Status, "Connected") {
			return true
		}
	}
	return false
}
func (n *Network) IP() string { return n.ip }

func (n *Network) Allows(ip string) bool {
	if !Address(ip) || ip == n.ip {
		return false
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	// Only consult the daemon on incoming connections, never on a timer.
	if time.Now().After(n.until) {
		s, err := readStatus()
		if err != nil {
			return false
		}
		n.last = s
		n.until = time.Now().Add(5 * time.Second)
	}
	return n.last.allows(n.ip, ip)
}
func (n *Network) Listen(port int) (net.Listener, error) {
	if !Address(n.ip) || n.index < 1 || port < 1 || port > 65535 {
		return nil, errors.New("无效的 NetBird 监听地址或端口")
	}
	if !n.Current() {
		return nil, errors.New("NetBird 网卡或地址已变化")
	}
	cfg := net.ListenConfig{Control: n.bindInterface}
	return cfg.Listen(context.Background(), "tcp4", net.JoinHostPort(n.ip, strconv.Itoa(port)))
}
