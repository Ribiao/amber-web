package meshnet

import (
	"errors"
	"net"
	"strings"
	"syscall"
)

func tunnelInterface(iface *net.Interface) bool { return strings.HasPrefix(iface.Name, "utun") }
func (n *Network) bindInterface(_, _ string, c syscall.RawConn) error {
	var inner error
	err := c.Control(func(fd uintptr) {
		inner = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, syscall.IP_BOUND_IF, n.index)
	})
	return errors.Join(err, inner)
}
