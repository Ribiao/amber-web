//go:build darwin && !cgo

package conversation

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func openFiles(pid int) ([]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-p", strconv.Itoa(pid), "-Fn0").Output()
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, p := range strings.Split(string(data), "\x00") {
		if strings.HasPrefix(p, "n/") {
			paths = append(paths, p[1:])
		}
	}
	return paths, nil
}
