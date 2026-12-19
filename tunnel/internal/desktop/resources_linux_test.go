package desktop

import "testing"

func TestProcCounters(t *testing.T) {
	if got := linuxCPU("cpu  20 2 8 60 5 1 2 2 7 1"); got != (cpuTime{35, 100}) {
		t.Fatal(got)
	}
	if got := linuxMemory("MemTotal: 100 kB\nMemFree: 4 kB\nMemAvailable: 25 kB\n"); got == nil || got.Used != 75*1024 {
		t.Fatal(got)
	}
	if linuxMemory("MemTotal: 100 kB") != nil || linuxCPU("cpu0 2 3 4 5").total != 0 {
		t.Fatal("missing aggregate data")
	}
}
