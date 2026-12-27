package conversation

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func openFiles(pid int) ([]string, error) {
	base := "/proc/" + strconv.Itoa(pid)
	// The npm Codex launcher stays the foreground process. Consider only
	// its unique direct Codex child, never a recursive search through shells.
	if name, err := os.ReadFile(base + "/comm"); err == nil && strings.TrimSpace(string(name)) == "node" {
		tasks, err := filepath.Glob(base + "/task/*/children")
		if err != nil {
			return nil, err
		}
		child := ""
		for _, task := range tasks {
			ids, err := os.ReadFile(task)
			if err != nil {
				return nil, err
			}
			for _, n := range strings.Fields(string(ids)) {
				exe, err := os.Readlink("/proc/" + n + "/exe")
				if err != nil || filepath.Base(exe) != "codex" {
					continue
				}
				if child != "" {
					return nil, errUnbound
				}
				child = "/proc/" + n
			}
		}
		if child == "" {
			return nil, errUnbound
		}
		base = child
	}
	dir := base + "/fd/"
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, entry := range entries {
		name, err := os.Readlink(dir + entry.Name())
		if err == nil {
			paths = append(paths, name)
		}
	}
	return paths, nil
}
