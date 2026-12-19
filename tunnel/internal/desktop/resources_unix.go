//go:build darwin || linux

package desktop

import "golang.org/x/sys/unix"

func diskUsage(path string) *capacity {
	var fs unix.Statfs_t
	if unix.Statfs(path, &fs) != nil || fs.Bsize <= 0 {
		return nil
	}
	size := uint64(fs.Bsize)
	return usage(fs.Blocks*size, fs.Bfree*size)
}
