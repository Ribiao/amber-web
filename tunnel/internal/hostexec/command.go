// Package hostexec runs the two local helpers without opening a console.
package hostexec

import (
	"context"
	"os/exec"
)

func Command(ctx context.Context, bin string, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, bin, args...)
	prepare(c)
	return c
}
