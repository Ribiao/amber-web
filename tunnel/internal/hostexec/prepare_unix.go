//go:build darwin || linux

package hostexec

import "os/exec"

func prepare(*exec.Cmd) {}
