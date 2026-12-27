package sysproxy

import "testing"

func TestStaticMac(t *testing.T) {
	raw := "ExceptionsList : <array> {\n 0 : *.example.org\n}\nHTTPSEnable : 1\nHTTPSProxy : localhost\nHTTPSPort : 1234\nHTTPEnable : 0\nHTTPProxy : ignored\nHTTPPort : 1234\n"
	if v := parseMac(raw); v.https != "http://localhost:1234" || v.http != "" || len(v.bypass) != 1 {
		t.Fatal("unexpected configuration")
	}
	if parseMac(raw+"ProxyAutoConfigEnable : 1").https != "" {
		t.Fatal("ignored PAC")
	}
}
