package update

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"amber/internal/workspacefs"
)

var (
	errProbe     = errors.New("新版程序与当前平台、版本或配置不匹配，已保留原版本")
	errSwitch    = errors.New("切换版本失败，已保留原版本")
	errChanged   = errors.New("安装位置或配置已更改，请重启服务后检查更新")
	errUnmanaged = errors.New("当前实例仅支持检查版本，请使用安装包部署")
)

// No executable, installation path, URL or arbitrary flags come from HTTP or
// the on-disk update record. Only the layouts installed by deploy/ qualify.
type deployment struct {
	binary, live, work string
	args               []string
	identity           os.FileInfo
}
type pending struct {
	Version, ID, Token, Before string
}
type state struct {
	Auto    bool     `json:"auto"`
	Checked int64    `json:"checked,omitempty"`
	Pending *pending `json:"pending,omitempty"`
	Failed  string   `json:"failed,omitempty"`
}

func layout(platform, home, appData, exe string) (deployment, bool) {
	d := deployment{binary: exe}
	switch platform {
	case "darwin":
		d.live = filepath.Join(home, "Applications", "Amber Web.app")
		if exe != filepath.Join(d.live, "Contents", "MacOS", "AmberWeb") {
			return d, false
		}
	case "linux":
		d.live = filepath.Join(home, ".local", "bin", "amber-web")
		if exe != d.live {
			return d, false
		}
	case "windows":
		app := filepath.Join(appData, "Programs", "AmberWeb")
		digest := filepath.Base(filepath.Dir(exe))
		if appData == "" || !validHash.MatchString(strings.ToLower(digest)) || !strings.EqualFold(exe, filepath.Join(app, "versions", digest, "amber-web.exe")) {
			return d, false
		}
		d.live = exe
		d.work = filepath.Join(app, "updates")
		return d, true
	default:
		return d, false
	}
	d.work = filepath.Join(filepath.Dir(d.live), ".amber-web-update")
	return d, true
}

func installed(config string) (*deployment, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, errUnmanaged
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, errUnmanaged
	}
	d, ok := layout(runtime.GOOS, home, os.Getenv("LOCALAPPDATA"), filepath.Clean(exe))
	if !ok {
		return nil, errUnmanaged
	}
	d.args = append([]string(nil), os.Args[1:]...)
	if runtime.GOOS == "windows" {
		if !managedWindowsArgs(d.args, config, os.Getenv("APPDATA")) {
			return nil, errUnmanaged
		}
		if st, e := os.Lstat(filepath.Join(filepath.Dir(d.work), "windows.ps1")); e != nil || !st.Mode().IsRegular() {
			return nil, errUnmanaged
		}
	}
	live, e := os.Lstat(d.live)
	if e != nil || live.Mode()&os.ModeSymlink != 0 {
		return nil, errUnmanaged
	}
	d.identity, e = os.Lstat(d.binary)
	if e != nil || !d.identity.Mode().IsRegular() {
		return nil, errUnmanaged
	}
	if os.MkdirAll(d.work, 0700) != nil {
		return nil, errLocal
	}
	if st, e := os.Lstat(d.work); e != nil || !workspacefs.PrivateDir(st) {
		return nil, errLocal
	}
	return &d, nil
}

func managedWindowsArgs(args []string, config, appData string) bool {
	// windows.ps1 reloads the user's TOML. Never lose a temporary override
	// such as --local-only or --port by restarting via that manager.
	return strings.EqualFold(config, filepath.Join(appData, "Amber Web", "amber-web.toml")) &&
		(len(args) == 0 || len(args) == 2 && (args[0] == "--config" || args[0] == "-config") && strings.EqualFold(args[1], config))
}

func (d *deployment) read() (state, error) {
	var s state
	name := filepath.Join(d.work, "state.json")
	st, err := os.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil || !st.Mode().IsRegular() || st.Size() > 8192 {
		return state{}, errLocal
	}
	b, err := os.ReadFile(name)
	if err != nil || json.Unmarshal(b, &s) != nil {
		return state{}, errLocal
	}
	return s, nil
}

func (d *deployment) write(s state) error {
	f, err := os.CreateTemp(d.work, ".state-*")
	if err != nil {
		return errLocal
	}
	defer os.Remove(f.Name())
	err = errors.Join(json.NewEncoder(f).Encode(s), f.Sync(), f.Close())
	if err != nil || os.Rename(f.Name(), filepath.Join(d.work, "state.json")) != nil {
		return errLocal
	}
	return nil
}

type prepared struct {
	stage, binary string
	attempt       pending
}

func (d *deployment) prepare(ctx context.Context, r release, archive string) (*prepared, error) {
	if st, err := os.Lstat(d.binary); err != nil || !os.SameFile(d.identity, st) {
		return nil, errChanged
	}
	stage, err := os.MkdirTemp(d.work, ".stage-")
	if err != nil {
		return nil, errLocal
	}
	keep := false
	defer func() {
		if !keep {
			_ = os.RemoveAll(stage)
		}
	}()
	bin, err := unpack(archive, stage, runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	if err = preflight(ctx, d, bin); err != nil {
		return nil, err
	}
	if err = probe(ctx, bin, r.Version, d.args); err != nil {
		return nil, err
	}
	hash, err := fileHash(d.binary)
	if err != nil {
		return nil, errChanged
	}
	var token [16]byte
	rand.Read(token[:])
	keep = true
	return &prepared{stage, bin, pending{r.Version, r.id(), hex.EncodeToString(token[:]), hash}}, nil
}

func probe(ctx context.Context, bin, version string, args []string) error {
	cmd := exec.CommandContext(ctx, bin, "--version-json")
	hideWindow(cmd)
	v, err := cmd.Output()
	var info struct{ Version, OS, Arch string }
	if err != nil || json.Unmarshal(v, &info) != nil || info.Version != version || info.OS != runtime.GOOS || info.Arch != runtime.GOARCH {
		return errProbe
	}
	// Exercise the actual arguments, including a custom port or HC session.
	check := exec.CommandContext(ctx, bin, append(append([]string(nil), args...), "--check-config")...)
	hideWindow(check)
	out, err := check.Output()
	var status struct{ Port int }
	if err != nil || json.Unmarshal(out, &status) != nil || status.Port < 1 || status.Port > 65535 {
		return errProbe
	}
	return nil
}
