package update

import (
	"context"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func (d *deployment) previous() string         { return filepath.Join(d.work, "previous") }
func unit(binary string) string                { return binary }
func previousBinary(path string) string        { return path }
func verifyUnit(context.Context, string) error { return nil }
func exchange(a, b string) error {
	return unix.Renameat2(unix.AT_FDCWD, a, unix.AT_FDCWD, b, unix.RENAME_EXCHANGE)
}
