package desktop

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

// Shared by all authenticated and trusted listeners of a single installation.
// Workspace IDs survive renames. Never serialize a terminal or browser
// layout into this file: both can contain private content and host paths.
type Workspaces struct {
	mu      sync.Mutex
	file    string
	current *workspaceState
	changed chan struct{}
}
type workspaceState struct {
	Version uint64            `json:"version"`
	Machine string            `json:"machine"`
	Names   []string          `json:"names"`
	Members map[string]string `json:"members"`
	IDs     map[string]string `json:"ids"`
}
type workspaceEdit struct {
	Version              *uint64
	Kind, Name, Old, Key string
	Names                []string
	Members              map[string]string
}

func NewWorkspaces(session string, port int) *Workspaces {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil
	}
	scope := sha256.Sum256([]byte(session))
	file := fmt.Sprintf("workspaces-%d-%x.json", port, scope[:8])
	return &Workspaces{file: filepath.Join(dir, "Amber Web", file), changed: make(chan struct{})}
}
func (w *Workspaces) watch() <-chan struct{} {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.changed
}

const maxWorkspaceBytes = 128 << 10
const defaultGroup = "默认"

func validLabel(s string) bool {
	return s != "" && strings.TrimSpace(s) == s && utf8.RuneCountInString(s) <= 60 &&
		!strings.ContainsFunc(s, func(r rune) bool {
			return unicode.IsControl(r) || unicode.In(r, unicode.Bidi_Control, unicode.Zl, unicode.Zp)
		})
}
func (s workspaceState) valid() bool {
	if s.Names == nil || s.Members == nil || len(s.Names) > 256 || (s.Machine != "" && !validLabel(s.Machine)) {
		return false
	}
	if s.IDs != nil && len(s.IDs) != len(s.Names) {
		return false
	}
	ids := map[string]bool{}
	seen := map[string]bool{defaultGroup: true}
	for _, name := range s.Names {
		if !validLabel(name) || seen[name] {
			return false
		}
		if s.IDs != nil {
			id := s.IDs[name]
			if !validLabel(id) || ids[id] {
				return false
			}
			ids[id] = true
		}
		seen[name] = true
	}
	for _, name := range s.Members {
		if !validLabel(name) {
			return false
		}
	}
	return true
}
func (w *Workspaces) load() error {
	if w.current != nil {
		return nil
	}
	info, err := os.Lstat(w.file)
	if os.IsNotExist(err) {
		w.current = &workspaceState{Names: []string{}, Members: map[string]string{}, IDs: map[string]string{}}
		return nil
	}
	bad := errors.New("无法读取工作区分组，原文件已保留")
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxWorkspaceBytes {
		return bad
	}
	f, err := os.Open(w.file)
	if err != nil {
		return bad
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxWorkspaceBytes+1))
	var state workspaceState
	if err != nil || len(data) > maxWorkspaceBytes || json.Unmarshal(data, &state) != nil || !state.valid() {
		return bad
	}
	// Legacy files can be opened by multiple listeners before the next edit.
	// Derive consistent IDs without writing anything during a read.
	if state.IDs == nil {
		state.IDs = make(map[string]string, len(state.Names))
		for _, name := range state.Names {
			sum := sha256.Sum256([]byte(name))
			state.IDs[name] = fmt.Sprintf("legacy-%x", sum[:16])
		}
	}
	w.current = &state
	return nil
}
func (w *Workspaces) save(s workspaceState) error {
	data, err := json.Marshal(s)
	if err != nil || len(data) > maxWorkspaceBytes {
		return errors.New("工作区记录过大")
	}
	failed := errors.New("工作区保存失败，请重试")
	f, err := os.CreateTemp(filepath.Dir(w.file), ".workspaces-*")
	if err != nil {
		return failed
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil || os.Rename(f.Name(), w.file) != nil {
		return failed
	}
	return nil
}

// Apply one explicit edit. A delayed tab may not replace another device's
// layout. Imports only fill gaps and never claim a reused HC address.
func (w *Workspaces) snapshot(tabs []tab, e *workspaceEdit) (workspaceState, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	var zero workspaceState
	if err := w.load(); err != nil {
		return zero, err
	}
	s := *w.current
	s.Names = slices.Clone(s.Names)
	s.Members = maps.Clone(s.Members)
	s.IDs = maps.Clone(s.IDs)
	live, base := map[string]bool{}, map[string]bool{defaultGroup: true}
	for _, t := range tabs {
		live[t.Address+"#"+strconv.FormatInt(t.Created, 10)] = true
		if t.Group != "" {
			base[t.Group] = true
		}
	}
	for key := range s.Members {
		if !live[key] {
			delete(s.Members, key)
		}
	}
	if e == nil {
		return s, nil
	}
	if e.Version == nil || *e.Version != s.Version {
		return zero, errors.New("分组已在其他页面更新，请刷新后重试")
	}
	invalid := errors.New("工作区名称、分组或终端已失效")
	exists := func(name string) bool { return base[name] || slices.Contains(s.Names, name) }
	switch e.Kind {
	case "machine":
		s.Machine = e.Name
	case "create":
		if exists(e.Name) {
			return zero, errors.New("工作区名称已存在")
		}
		s.Names = append(s.Names, e.Name)
		s.IDs[e.Name] = rand.Text()
		if e.Key != "" {
			if !live[e.Key] {
				return zero, invalid
			}
			s.Members[e.Key] = e.Name
		}
	case "move":
		if !live[e.Key] || !exists(e.Name) {
			return zero, invalid
		}
		s.Members[e.Key] = e.Name
	case "rename", "remove":
		i := slices.Index(s.Names, e.Old)
		if i < 0 {
			return zero, invalid
		}
		name := defaultGroup
		if e.Kind == "rename" {
			if exists(e.Name) {
				return zero, errors.New("工作区名称已存在")
			}
			name = e.Name
			s.Names[i] = name
			s.IDs[name] = s.IDs[e.Old]
		} else {
			s.Names = slices.Delete(s.Names, i, i+1)
		}
		delete(s.IDs, e.Old)
		for k, v := range s.Members {
			if v == e.Old {
				s.Members[k] = name
			}
		}
	case "import":
		if len(e.Names) > 256 {
			return zero, invalid
		}
		for _, n := range e.Names {
			if !exists(n) {
				s.Names = append(s.Names, n)
				s.IDs[n] = rand.Text()
			}
		}
		for k, v := range e.Members {
			if !live[k] || !exists(v) {
				return zero, invalid
			}
			if s.Members[k] == "" {
				s.Members[k] = v
			}
		}
	default:
		return zero, invalid
	}
	if !s.valid() {
		return zero, invalid
	}
	s.Version++
	if err := w.save(s); err != nil {
		return zero, err
	}
	w.current = &s
	close(w.changed)
	w.changed = make(chan struct{})
	return s, nil
}
