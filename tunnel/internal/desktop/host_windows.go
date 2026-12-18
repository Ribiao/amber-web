package desktop

import (
	"errors"
	"os"

	"golang.org/x/sys/windows"
)

// Lock the first byte (the lease itself is empty). Closing the handle
// releases the lock even when the service exits unexpectedly.
func tryLock(f *os.File) error {
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
}

func busyLock(err error) bool { return errors.Is(err, windows.ERROR_LOCK_VIOLATION) }

func fileIdentity(f *os.File, _ os.FileInfo) (uint64, bool) {
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &info) != nil {
		return 0, false
	}
	index := uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow)
	return index, index != 0
}
