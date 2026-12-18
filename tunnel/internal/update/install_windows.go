package update

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func hideWindow(cmd *exec.Cmd)  { cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
func TakeBootToken() string     { return "" }
func RollbackBoot(string) error { return nil }

func (d *deployment) active() bool {
	root := filepath.Dir(d.work)
	// Install owns an exclusive lease until the new HTTP and HC checks pass.
	lease, err := os.Open(filepath.Join(root, "manager.lock"))
	if err != nil {
		return false
	}
	defer lease.Close()
	b, err := os.ReadFile(filepath.Join(root, "active.txt"))
	return err == nil && strings.EqualFold(strings.TrimSpace(string(b)), filepath.Base(filepath.Dir(d.binary)))
}
func preflight(_ context.Context, d *deployment, _ string) error {
	if !d.active() {
		return errChanged
	}
	return nil
}

// The packaged per-user manager handles the Windows executable lock, verifies
// the new server and switches back to the last version if startup fails.
func (d *deployment) activate(p *prepared) error {
	if !d.active() || !strings.EqualFold(p.attempt.Before, filepath.Base(filepath.Dir(d.binary))) {
		return errChanged
	}
	shell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	script := filepath.Join(filepath.Dir(p.binary), "windows.ps1")
	cmd := exec.Command(shell, "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-File", script, "Install", "-ExpectedActive", p.attempt.Before)
	cmd.Dir = filepath.Dir(d.work)
	hideWindow(cmd)
	// On success this process is replaced by the manager. A return here means
	// it declined the upgrade before stopping this instance.
	_ = cmd.Run()
	return errSwitch
}
