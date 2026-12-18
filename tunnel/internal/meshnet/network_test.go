package meshnet

import (
	"encoding/json"
	"testing"
)

const target = "100.64.0.1"
const peerIP = "100.64.0.2"

func TestMesh(t *testing.T) {
	var s status
	if err := json.Unmarshal([]byte(`{"netbirdIp":"100.64.0.1/16","peers":{"details":[{"netbirdIp":"100.64.0.2","publicKey":"key","status":"Connected"}]}}`), &s); err != nil {
		t.Fatal(err)
	}
	if !s.allows(target, peerIP) || s.allows("100.64.0.3", peerIP) || s.allows(target, "100.64.0.3") || s.allows(target, "192.168.0.1") {
		t.Fatal("peer boundary")
	}
	s.Peers.Details[0].Status = "Idle"
	if s.allows(target, peerIP) {
		t.Fatal("idle peer")
	}
}

func TestNoWildcardListener(t *testing.T) {
	for _, n := range []*Network{{}, {ip: target}, {ip: "0.0.0.0", index: 1}, {ip: "127.0.0.1", index: 1}, {ip: "192.168.0.1", index: 1}} {
		if l, err := n.Listen(17823); err == nil {
			l.Close()
			t.Fatal("unexpected bind", n.ip)
		}
	}
}
