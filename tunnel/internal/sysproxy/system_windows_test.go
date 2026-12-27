package sysproxy

import "testing"

func TestStaticWin(t *testing.T) {
	if v := parseWin("localhost:1234", "*.example.org;<local>"); v.https != "http://localhost:1234" || v.http != v.https || len(v.bypass) != 2 {
		t.Fatal("single proxy")
	}
	if v := parseWin("HTTP=localhost:8001; https=localhost:8002;socks=localhost:8003", ""); v.http != "http://localhost:8001" || v.https != "http://localhost:8002" {
		t.Fatal("per protocol")
	}
}
