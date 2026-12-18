package meshnet

import (
	"errors"
	"net"
	"syscall"
)

// NetBird on Linux uses WireGuard or a TUN device. Its name is configurable.
func tunnelInterface(iface *net.Interface) bool { return len(iface.HardwareAddr) == 0 }
func (n *Network) bindInterface(_, _ string, c syscall.RawConn) error {
	iface, err := net.InterfaceByIndex(n.index)
	if err != nil {
		return err
	}
	var inner error
	err = c.Control(func(fd uintptr) {
		inner = syscall.SetsockoptString(int(fd), syscall.SOL_SOCKET, syscall.SO_BINDTODEVICE, iface.Name)
	})
	return errors.Join(err, inner)
}
