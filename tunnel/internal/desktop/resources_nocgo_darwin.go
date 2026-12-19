//go:build !cgo

package desktop

// Minimal cross-builds have no Mach bindings. Native bundles use cgo.
func readResources() (cpuTime, *capacity, *capacity) {
	return cpuTime{}, nil, diskUsage("/System/Volumes/Data")
}
