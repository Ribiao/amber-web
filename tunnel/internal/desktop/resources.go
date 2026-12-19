package desktop

import (
	"sync"
	"time"
)

// Only aggregate host counters cross the authenticated events channel.
type capacity struct {
	Used  uint64 `json:"used"`
	Total uint64 `json:"total"`
}

func usage(total, available uint64) *capacity {
	if total == 0 || available > total {
		return nil
	}
	return &capacity{total - available, total}
}

type resources struct {
	CPU    *int      `json:"cpu"`
	Memory *capacity `json:"memory"`
	Disk   *capacity `json:"disk"`
}
type cpuTime struct{ busy, total uint64 }

func (now cpuTime) percent(last cpuTime) *int {
	if last.total == 0 || now.total <= last.total || now.busy < last.busy {
		return nil
	}
	busy, total := now.busy-last.busy, now.total-last.total
	if busy > total {
		return nil
	}
	percent := int(100*float64(busy)/float64(total) + 0.5)
	return &percent
}

// Share a sample between windows and listeners. No ticker when idle and
// no long-term average when a browser returns after a pause.
type resourceSampler struct {
	mu    sync.Mutex
	at    time.Time
	last  cpuTime
	value resources
}

var hostResources resourceSampler

func (s *resourceSampler) sample(now time.Time, read func() (cpuTime, *capacity, *capacity)) resources {
	s.mu.Lock()
	defer s.mu.Unlock()
	elapsed := now.Sub(s.at)
	if elapsed < time.Second {
		return s.value
	}
	cpu, memory, disk := read()
	s.value = resources{Memory: memory, Disk: disk}
	if elapsed <= 15*time.Second {
		s.value.CPU = cpu.percent(s.last)
	}
	s.at, s.last = now, cpu
	return s.value
}
