package meshnet

import (
	"errors"
	"math/bits"
	"net"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

// NetBird's interface can be renamed. Match the active IP from the
// daemon to a virtual WireGuard/Wintun interface, never an Ethernet NIC.
func tunnelInterface(iface *net.Interface) bool {
	const virtual = 53 // IF_TYPE_PROP_VIRTUAL
	row := windows.MibIfRow2{InterfaceIndex: uint32(iface.Index)}
	if windows.GetIfEntry2Ex(windows.MibIfEntryNormalWithoutStatistics, &row) != nil {
		return false
	}
	desc := strings.ToLower(windows.UTF16ToString(row.Description[:]))
	return (row.Type == virtual || row.Type == windows.IF_TYPE_TUNNEL) &&
		(strings.Contains(desc, "wireguard") || strings.Contains(desc, "wintun") || strings.Contains(desc, "netbird"))
}

func (n *Network) bindInterface(_, _ string, c syscall.RawConn) error {
	// Network.Listen binds the exact IPv4, not a wildcard. UNICAST_IF
	// selects the return route only and takes an index in network order.
	const exclusiveAddrUse = -5 // SO_EXCLUSIVEADDRUSE
	const unicastIf = 31        // IP_UNICAST_IF
	var inner error
	err := c.Control(func(fd uintptr) {
		h := windows.Handle(fd)
		inner = windows.SetsockoptInt(h, windows.SOL_SOCKET, exclusiveAddrUse, 1)
		if inner == nil {
			inner = windows.SetsockoptInt(h, windows.IPPROTO_IP, unicastIf, int(bits.ReverseBytes32(uint32(n.index))))
		}
	})
	return errors.Join(err, inner)
}
