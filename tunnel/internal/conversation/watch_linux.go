//go:build linux

package conversation

import (
	"context"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// WatchFile notifies onChange whenever the single bound transcript file is
// modified, moved or deleted. Uses one inotify fd and closes immediately on ctx cancel.
func WatchFile(ctx context.Context, path string, onChange func()) {
	if path == "" || onChange == nil {
		return
	}
	ifd, err := unix.InotifyInit1(unix.IN_CLOEXEC | unix.IN_NONBLOCK)
	if err != nil {
		return
	}
	defer unix.Close(ifd)

	mask := uint32(unix.IN_MODIFY | unix.IN_ATTRIB | unix.IN_MOVE_SELF | unix.IN_DELETE_SELF)
	if _, err := unix.InotifyAddWatch(ifd, path, mask); err != nil {
		return
	}

	var wake [2]int
	if err := unix.Pipe2(wake[:], unix.O_CLOEXEC|unix.O_NONBLOCK); err != nil {
		return
	}
	defer unix.Close(wake[0])
	defer unix.Close(wake[1])

	woke := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		defer close(woke)
		_, _ = unix.Write(wake[1], []byte{1})
	})
	// The callback must finish before the pipe descriptor can be reused.
	defer func() {
		if !stop() {
			<-woke
		}
	}()

	pfds := []unix.PollFd{
		{Fd: int32(ifd), Events: unix.POLLIN},
		{Fd: int32(wake[0]), Events: unix.POLLIN},
	}
	var buf [4096]byte
	var lastNotify time.Time
	for {
		_, err := unix.Poll(pfds, -1)
		if err != nil {
			if err == unix.EINTR {
				continue
			}
			return
		}
		if ctx.Err() != nil || pfds[1].Revents != 0 {
			return
		}
		if pfds[0].Revents&unix.POLLIN == 0 {
			continue
		}
		changed, replaced := false, false
		for {
			n, rerr := unix.Read(ifd, buf[:])
			if n <= 0 || rerr != nil {
				break
			}
			for off := 0; off+unix.SizeofInotifyEvent <= n; {
				ev := (*unix.InotifyEvent)(unsafe.Pointer(&buf[off]))
				changed = true
				if ev.Mask&(unix.IN_MOVE_SELF|unix.IN_DELETE_SELF|unix.IN_IGNORED) != 0 {
					replaced = true
				}
				off += unix.SizeofInotifyEvent + int(ev.Len)
			}
		}
		if changed {
			if wait := 25*time.Millisecond - time.Since(lastNotify); wait > 0 {
				t := time.NewTimer(wait)
				select {
				case <-ctx.Done():
					t.Stop()
					return
				case <-t.C:
				}
			}
			lastNotify = time.Now()
			onChange()
		}
		if replaced {
			return
		}
	}
}
