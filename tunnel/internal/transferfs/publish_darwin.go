package transferfs

import (
	"errors"
	"golang.org/x/sys/unix"
	"os"
)

// Exclusive rename also works on removable volumes without hard links.
// Both operations reject existing names, even under concurrent writers.
func publishExclusive(root *os.Root, from, to string) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	var result error
	conn, err := dir.SyscallConn()
	if err != nil {
		return err
	}
	if err = conn.Control(func(fd uintptr) { result = unix.RenameatxNp(int(fd), from, int(fd), to, unix.RENAME_EXCL) }); err != nil {
		return err
	}
	if errors.Is(result, unix.ENOTSUP) || errors.Is(result, unix.EINVAL) {
		return root.Link(from, to)
	}
	return result
}
