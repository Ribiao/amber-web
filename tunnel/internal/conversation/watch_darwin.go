//go:build darwin

package conversation

import (
	"context"
	"time"

	"golang.org/x/sys/unix"
)

// WatchFile notifies onChange whenever the single bound transcript file is
// written, extended, renamed or removed. Uses one O_EVTONLY descriptor and one
// kqueue; closes both immediately when ctx is cancelled.
func WatchFile(ctx context.Context, path string, onChange func()) {
	if path == "" || onChange == nil {
		return
	}
	fd, err := unix.Open(path, unix.O_EVTONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return
	}
	defer unix.Close(fd)

	kq, err := unix.Kqueue()
	if err != nil {
		return
	}
	defer unix.Close(kq)

	var wake [2]int
	if err := unix.Pipe(wake[:]); err != nil {
		return
	}
	unix.CloseOnExec(wake[0])
	unix.CloseOnExec(wake[1])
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

	changes := []unix.Kevent_t{
		{
			Ident:  uint64(fd),
			Filter: unix.EVFILT_VNODE,
			Flags:  unix.EV_ADD | unix.EV_CLEAR,
			Fflags: unix.NOTE_WRITE | unix.NOTE_EXTEND | unix.NOTE_ATTRIB | unix.NOTE_RENAME | unix.NOTE_DELETE,
		},
		{
			Ident:  uint64(wake[0]),
			Filter: unix.EVFILT_READ,
			Flags:  unix.EV_ADD | unix.EV_ONESHOT,
		},
	}
	if _, err := unix.Kevent(kq, changes, nil, nil); err != nil {
		return
	}

	var events [4]unix.Kevent_t
	var lastNotify time.Time
	for {
		n, err := unix.Kevent(kq, nil, events[:], nil)
		if err != nil {
			if err == unix.EINTR {
				continue
			}
			return
		}
		if ctx.Err() != nil {
			return
		}
		changed, replaced := false, false
		for i := 0; i < n; i++ {
			ev := events[i]
			if ev.Ident == uint64(wake[0]) {
				return
			}
			if ev.Ident == uint64(fd) {
				changed = true
				if ev.Fflags&(unix.NOTE_DELETE|unix.NOTE_RENAME) != 0 {
					replaced = true
				}
			}
		}
		if changed {
			// Coalesce bursty writes into at most one signal per 25ms.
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
