package desktop

import (
	"testing"
	"time"
)

func TestResourceWindow(t *testing.T) {
	var s resourceSampler
	count := 0
	read := func() (cpuTime, *capacity, *capacity) {
		count++
		return cpuTime{uint64(200 + count*20), uint64(600 + count*100)}, usage(1024, 512), usage(1000, 50)
	}
	at := time.Now()
	first := s.sample(at, read)
	if first.CPU != nil || first.Memory.Used != 512 || first.Disk.Used != 950 {
		t.Fatal(first)
	}
	s.sample(at.Add(time.Millisecond*999), read)
	if count != 1 {
		t.Fatal("not cached")
	}
	next := s.sample(at.Add(5*time.Second), read)
	if next.CPU == nil || *next.CPU != 20 {
		t.Fatal("expected 20% CPU")
	}
	if s.sample(at.Add(time.Minute), read).CPU != nil {
		t.Fatal("reported a stale average")
	}
	if (cpuTime{5, 10}).percent(cpuTime{15, 20}) != nil || usage(0, 0) != nil || usage(1, 2) != nil {
		t.Fatal("invalid counters")
	}
}
