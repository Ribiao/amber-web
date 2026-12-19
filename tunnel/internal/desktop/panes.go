package desktop

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"sync"
)

// PaneGroups is shared by the local and mesh listeners of one Amber service.
// Only the ordered identities of sibling terminals cross devices. Do not
// persist a tab title, path, input, contents, focus or a viewport size.
type PaneGroups struct {
	mu      sync.Mutex
	file    string
	groups  [][]string
	changed chan struct{}
}

type paneChange struct {
	Keys   []string
	Groups [][]string
}

const maxPaneFile = 64 << 10

func NewPaneGroups(session string, port int) *PaneGroups {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil
	}
	scope := sha256.Sum256([]byte(session))
	name := fmt.Sprintf("panes-%d-%x.json", port, scope[:8])
	return &PaneGroups{file: filepath.Join(dir, "Amber Web", name), changed: make(chan struct{})}
}

// Called only after the listener has verified the private config directory.
func (p *PaneGroups) load() {
	if p.groups != nil {
		return
	}
	p.groups = [][]string{}
	info, err := os.Lstat(p.file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxPaneFile {
		return
	}
	f, err := os.Open(p.file)
	if err != nil {
		return
	}
	defer f.Close()
	var groups [][]string
	if json.NewDecoder(io.LimitReader(f, maxPaneFile)).Decode(&groups) == nil && groups != nil {
		p.groups = groups
	}
}

func (p *PaneGroups) watch() <-chan struct{} {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.changed
}

func (p *PaneGroups) save(groups [][]string) error {
	b, err := json.Marshal(groups)
	if err != nil || len(b) > maxPaneFile {
		return errors.New("分屏记录过大")
	}
	f, err := os.CreateTemp(filepath.Dir(p.file), ".panes-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if closeErr := f.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), p.file)
}

// Filter on every read against HC's actual list, including creation time.
// One edit affects at most two tabs. Leave unrelated device edits intact.
func (p *PaneGroups) snapshot(tabs []tab, change *paneChange) ([][]string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.load()
	live := make(map[string]bool, len(tabs))
	for _, t := range tabs {
		live[t.Address+"#"+strconv.FormatInt(t.Created, 10)] = true
	}
	changed := make(map[string]bool)
	if change != nil {
		if len(change.Keys) < 2 || len(change.Keys) > 8 || len(change.Groups) > 2 {
			return nil, errors.New("分屏操作无效")
		}
		for _, k := range change.Keys {
			if !live[k] || changed[k] {
				return nil, errors.New("终端已变更，请刷新后重试")
			}
			changed[k] = true
		}
	}
	groups := [][]string{}
	seen := make(map[string]bool)
	for _, saved := range p.groups {
		if len(saved) < 2 || len(saved) > 4 {
			continue
		}
		var group []string
		for _, k := range saved {
			if live[k] && !changed[k] && !seen[k] {
				group = append(group, k)
				seen[k] = true
			}
		}
		if len(group) >= 2 {
			groups = append(groups, group)
		}
	}
	if change == nil {
		return groups, nil
	}
	for _, group := range change.Groups {
		if len(group) < 2 || len(group) > 4 {
			return nil, errors.New("每组只能有 2 至 4 个终端")
		}
		for _, k := range group {
			if !changed[k] || seen[k] {
				return nil, errors.New("分屏中包含无效或重复的终端")
			}
			seen[k] = true
		}
		groups = append(groups, group)
	}
	if err := p.save(groups); err != nil {
		return nil, errors.New("无法保存分屏")
	}
	p.groups = groups
	close(p.changed)
	p.changed = make(chan struct{})
	return groups, nil
}
