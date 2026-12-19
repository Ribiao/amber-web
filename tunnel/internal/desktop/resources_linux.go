package desktop

import (
	"bufio"
	"fmt"
	"os"
	"strings"
)

func linuxCPU(line string) cpuTime {
	var label string
	var user, nice, system, idle, wait, irq, soft, steal uint64
	n, _ := fmt.Sscan(line, &label, &user, &nice, &system, &idle, &wait, &irq, &soft, &steal)
	if n < 5 || label != "cpu" {
		return cpuTime{}
	}
	// Guest counters already contribute to user and nice.
	busy := user + nice + system + irq + soft + steal
	return cpuTime{busy, busy + idle + wait}
}

func linuxMemory(text string) *capacity {
	var total, available uint64
	var found bool
	for line := range strings.SplitSeq(text, "\n") {
		var n uint64
		var name, unit string
		if !strings.HasPrefix(line, "MemTotal:") && !strings.HasPrefix(line, "MemAvailable:") {
			continue
		}
		if _, err := fmt.Sscan(line, &name, &n, &unit); err != nil || unit != "kB" {
			continue
		}
		switch name {
		case "MemTotal:":
			total = n
		case "MemAvailable:":
			available, found = n, true
		}
	}
	if !found {
		return nil
	}
	return usage(total*1024, available*1024)
}

func readResources() (cpuTime, *capacity, *capacity) {
	var cpu cpuTime
	if f, err := os.Open("/proc/stat"); err == nil {
		line, _ := bufio.NewReader(f).ReadString('\n')
		f.Close()
		cpu = linuxCPU(line)
	}
	mem, _ := os.ReadFile("/proc/meminfo")
	return cpu, linuxMemory(string(mem)), diskUsage("/")
}
