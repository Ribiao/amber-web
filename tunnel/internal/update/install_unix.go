//go:build linux || darwin

package update

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

const handoff = "AMBER_WEB_UPDATE_BOOT"

func hideWindow(*exec.Cmd)         {}
func (d *deployment) active() bool { return true }

// Keep the PID expected by systemd, launchd and the BusyBox pidfile. Go's
// close-on-exec listeners and leases are released only at the handoff.
// Both names stay on the same filesystem, including macOS app bundles.
func (d *deployment) activate(p *prepared) error {
	previous := d.previous()
	obsolete := filepath.Join(p.stage, "obsolete")
	if st, err := os.Lstat(d.binary); err != nil || !os.SameFile(st, d.identity) {
		return errChanged
	}
	hash, err := fileHash(d.binary)
	if err != nil || hash != p.attempt.Before {
		return errChanged
	}
	if err = os.Rename(previous, obsolete); err != nil && !os.IsNotExist(err) {
		return errSwitch
	}
	if os.Rename(unit(p.binary), previous) != nil {
		_ = os.Rename(obsolete, previous)
		return errSwitch
	}
	if exchange(d.live, previous) != nil {
		_ = os.Rename(previous, unit(p.binary))
		_ = os.Rename(obsolete, previous)
		return errSwitch
	}
	// The current app is now in previous. No extra watchdog remains resident.
	_ = os.RemoveAll(p.stage)
	env := append(os.Environ(), handoff+"="+p.attempt.Token)
	if err = syscall.Exec(d.binary, os.Args, env); err != nil {
		if exchange(d.live, previous) != nil {
			return errors.New("无法恢复磁盘上的旧版，请检查回退副本")
		}
		return errSwitch
	}
	return nil
}

// Only the direct replacement process may roll back a failed first bind.
// The marker is removed before launching HC, terminals or any child processes.
func TakeBootToken() string {
	token := os.Getenv(handoff)
	os.Unsetenv(handoff)
	return token
}
func RollbackBoot(token string) error {
	if token == "" {
		return nil
	}
	d, err := installed("")
	if err != nil {
		return err
	}
	s, err := d.read()
	if err != nil || s.Pending == nil || s.Pending.Token != token {
		return nil
	}
	prior, err := fileHash(previousBinary(d.previous()))
	if err != nil || prior != s.Pending.Before {
		return errSwitch
	}
	if exchange(d.live, d.previous()) != nil {
		return errSwitch
	}
	return syscall.Exec(d.binary, os.Args, os.Environ())
}

func preflight(ctx context.Context, d *deployment, bin string) error {
	return verifyUnit(ctx, unit(bin))
}
