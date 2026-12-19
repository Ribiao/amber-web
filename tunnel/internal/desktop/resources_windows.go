package desktop

import (
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel       = windows.NewLazySystemDLL("kernel32.dll")
	systemTimes  = kernel.NewProc("GetSystemTimes")
	memoryStatus = kernel.NewProc("GlobalMemoryStatusEx")
)

func readResources() (cpuTime, *capacity, *capacity) {
	var cpu cpuTime
	var idle, system, user uint64
	if ok, _, _ := systemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&system)), uintptr(unsafe.Pointer(&user))); ok != 0 {
		// Windows includes idle ticks in kernel time.
		cpu = cpuTime{system + user - idle, system + user}
	}
	var memory, disk *capacity
	var status struct {
		length, load     uint32
		total, available uint64
		rest             [5]uint64
	}
	status.length = uint32(unsafe.Sizeof(status))
	if ok, _, _ := memoryStatus.Call(uintptr(unsafe.Pointer(&status))); ok != 0 {
		memory = usage(status.total, status.available)
	}
	if dir, err := windows.GetSystemDirectory(); err == nil {
		path, _ := windows.UTF16PtrFromString(filepath.VolumeName(dir) + `\`)
		var total, free, avail uint64
		if windows.GetDiskFreeSpaceEx(path, &avail, &total, &free) == nil {
			disk = usage(total, free)
		}
	}
	return cpu, memory, disk
}
