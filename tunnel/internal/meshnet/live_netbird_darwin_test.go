package meshnet

import (
	"net"
	"os"
	"syscall"
	"testing"
)

func TestLiveNetBirdBinding(t *testing.T) {
	if os.Getenv("AMBER_TEST_NETBIRD") != "1" {
		t.Skip("requires local NetBird and free test port 17823")
	}
	n, err := Discover()
	if err != nil {
		t.Fatal(err)
	}
	l, err := n.Listen(17823)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if l.Addr().String() != n.IP()+":17823" {
		t.Fatal(l.Addr())
	}
	raw, err := l.(*net.TCPListener).SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var index int
	var e error
	err = raw.Control(func(fd uintptr) { index, e = syscall.GetsockoptInt(int(fd), syscall.IPPROTO_IP, syscall.IP_BOUND_IF) })
	if err != nil || e != nil || index != n.index || index <= 0 {
		t.Fatal(err, e, index)
	}
	t.Log("NetBird", l.Addr(), "interface", index)
}
