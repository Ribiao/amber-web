// Package localcore supplies the hc connect adapter to all local endpoints.
// Stream ownership remains per client, so neither side can consume the other's input.
package localcore

import (
	"amber/internal/hostexec"
	"amber/internal/sysproxy"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"
)

func command(ctx context.Context, bin, home string, args ...string) *exec.Cmd {
	cmd := hostexec.Command(ctx, bin, args...)
	cmd.Dir = home
	cmd.Env = []string{}
	for _, v := range os.Environ() {
		if len(v) < 3 || !strings.EqualFold(v[:3], "HC_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	return cmd
}

func Command(ctx context.Context, bin, home, session string) *exec.Cmd {
	args := []string{"connect"}
	if session != "" {
		args = append(args, "--session", session)
	}
	return command(ctx, bin, home, args...)
}

// On Windows hc connect expects an already running core. The official
// start command is idempotent. Never restart an existing core or take
// ownership of its terminals when the web process exits.
func Start(ctx context.Context, bin, session string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := command(ctx, bin, home, "server", "start", "--json")
	if session != "" {
		cmd.Env = append(cmd.Env, "HC_SESSION="+session)
	}
	if err := cmd.Run(); err != nil {
		return errors.New("无法启动本机 HC，请用当前账号检查 hc server start 和配置的会话")
	}
	return nil
}

// A surviving HC core may have different overrides from the web process.
// Query the same session using our own executable, without shell evaluation.
func ProxyEnvironment(parent context.Context, bin, home, session string) (sysproxy.Inherited, error) {
	var env sysproxy.Inherited
	exe, err := os.Executable()
	if err != nil {
		return env, err
	}
	ctx, cancel := context.WithTimeout(parent, 2*time.Second)
	defer cancel()
	cmd := command(ctx, bin, home, "exec", "--", exe, "-hc-proxy-environment")
	if session != "" {
		cmd.Env = append(cmd.Env, "HC_SESSION="+session)
	}
	data, err := cmd.Output()
	if err != nil {
		return env, err
	}
	err = json.Unmarshal(data, &env)
	return env, err
}
