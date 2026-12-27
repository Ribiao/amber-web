//go:build !windows

package conversation

import (
	"os"
	"path/filepath"
	"strings"
)

func writer(root *os.Root, pid int) (string, string) {
	base, err := filepath.EvalSymlinks(root.Name())
	if err != nil {
		return "", ""
	}
	dir := filepath.Join(base, "thread-writer-locks")
	paths, err := openFiles(pid)
	if err != nil {
		return "", ""
	}
	found := ""
	for _, p := range paths {
		if filepath.Dir(p) != dir || !strings.HasSuffix(p, ".lock") {
			continue
		}
		id := strings.TrimSuffix(filepath.Base(p), ".lock")
		if !uuid.MatchString(id) || found != "" && found != id {
			return "", ""
		}
		found = id
	}
	if found == "" {
		return "", ""
	}
	// Avoid enumerating all history when the live writer holds its rollout.
	log := ""
	for _, p := range paths {
		if !strings.HasSuffix(p, "-"+found+".jsonl") {
			continue
		}
		rel, err := filepath.Rel(base, p)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		if match, _ := filepath.Match("sessions/????/??/??/rollout-*-"+found+".jsonl", rel); match {
			if log != "" && log != rel {
				return "", ""
			}
			log = rel
		}
	}
	return found, log
}
