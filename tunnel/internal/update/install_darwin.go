package update

import (
	"context"
	"os/exec"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func (d *deployment) previous() string  { return filepath.Join(d.work, "previous.app") }
func unit(bin string) string            { return filepath.Dir(filepath.Dir(filepath.Dir(bin))) }
func previousBinary(path string) string { return filepath.Join(path, "Contents", "MacOS", "AmberWeb") }
func verifyUnit(ctx context.Context, bundle string) error {
	if exec.CommandContext(ctx, "/usr/bin/codesign", "--verify", "--strict", "-R=identifier \"local.amber.web.launcher\"", bundle).Run() != nil {
		return errProbe
	}
	return nil
}
func exchange(a, b string) error { return unix.RenamexNp(a, b, unix.RENAME_SWAP) }
