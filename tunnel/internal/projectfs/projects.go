// Package projectfs associates file operations with a chosen directory.
// The operating system decides what the service account may read or write.
package projectfs

import (
	"amber/internal/transferfs"
	"amber/internal/workspacefs"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
)

const Screenshots = ".amber/screenshots"
const maxScopes = 256

var ErrOutside = errors.New("目录无效或当前账号无权访问")
var ErrExpired = errors.New("目录已变更或服务已更新，请重新打开文件")
var ErrNoImages = errors.New("还没有工作区截图")
var ErrTarget = errors.New("请先选择上传目录")

type Crumb struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// A token binds the chosen path to its identity. Neither file descriptors
// nor the current UI location are retained by the service.
type Scope struct {
	Token    string  `json:"token"`
	Path     string  `json:"path"`
	Home     string  `json:"home"`
	Parent   string  `json:"parent"`
	Crumbs   []Crumb `json:"crumbs"`
	Volumes  string  `json:"volumes"`
	identity os.FileInfo
}

type Registry struct {
	browser workspacefs.Browser
	mu      sync.Mutex
	scopes  map[string]Scope
	order   []string
}

func New(browser workspacefs.Browser) *Registry {
	return &Registry{browser: browser, scopes: make(map[string]Scope)}
}

func openRoot(path string) (*os.Root, os.FileInfo, error) {
	dir, err := workspacefs.OpenRoot(path)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			return nil, nil, ErrOutside
		}
		return nil, nil, transferfs.ErrDirectory
	}
	info, err := dir.Stat(".")
	if err != nil {
		dir.Close()
		return nil, nil, transferfs.ErrDirectory
	}
	return dir, info, nil
}

func (r *Registry) Bind(path string) (Scope, error) {
	if r == nil {
		return Scope{}, ErrOutside
	}
	volumes := filepath.Join(r.browser.Root, "Volumes")
	if len(filepath.VolumeName(r.browser.Home)) != 0 && r.browser.Root == filepath.VolumeName(r.browser.Home)+string(filepath.Separator) {
		volumes = r.browser.Root
	}
	if path == "@volumes" {
		path = volumes
	}
	path, err := r.browser.Physical(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Scope{}, transferfs.ErrDirectory
		}
		return Scope{}, ErrOutside
	}
	root, info, err := openRoot(path)
	if err != nil {
		return Scope{}, err
	}
	root.Close()
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, s := range r.scopes {
		if s.Path == path && os.SameFile(s.identity, info) {
			return s, nil
		}
	}
	if len(r.order) >= maxScopes {
		delete(r.scopes, r.order[0])
		r.order = r.order[1:]
	}
	s := Scope{Token: rand.Text(), Path: path, Home: r.browser.Home, identity: info}
	top := r.browser.RootFor(path)
	if path != top {
		s.Parent = filepath.Dir(path)
	}
	s.Volumes = volumes
	for at := path; ; at = filepath.Dir(at) {
		label := filepath.Base(at)
		if at == top {
			label = "根目录"
			if runtime.GOOS == "darwin" {
				label = "Mac"
			}
			if vol := filepath.VolumeName(at); vol != "" {
				label = vol
			}
		}
		s.Crumbs = append(s.Crumbs, Crumb{Name: label, Path: at})
		if at == top || filepath.Dir(at) == at {
			break
		}
	}
	slices.Reverse(s.Crumbs)
	r.scopes[s.Token] = s
	r.order = append(r.order, s.Token)
	return s, nil
}

func (r *Registry) lookup(token string) (Scope, bool) {
	if r == nil {
		return Scope{}, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	scope, ok := r.scopes[token]
	return scope, ok
}

func imageName(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return true
	}
	return false
}

// An ordinary file request is always relative to exactly one chosen
// directory. Pasted images have their own fixed destination, independent
// of any directory the file panel might be looking at.
func (r *Registry) Open(token, folder string, write bool, mode string) (*transferfs.Dir, error) {
	scope, ok := r.lookup(token)
	if !ok {
		return nil, ErrExpired
	}
	screenshots := folder == Screenshots
	if folder != "" && !screenshots {
		return nil, transferfs.ErrName
	}
	create := write && mode == "screenshot" && screenshots
	if write && !create && (screenshots || mode != "selected") {
		return nil, ErrTarget
	}
	root, info, err := openRoot(scope.Path)
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, scope.identity) {
		root.Close()
		return nil, ErrExpired
	}
	if screenshots {
		for _, part := range strings.Split(Screenshots, "/") {
			if create {
				if err := root.Mkdir(part, 0700); err != nil && !errors.Is(err, os.ErrExist) {
					root.Close()
					return nil, transferfs.ErrDirectory
				}
			}
			next, err := workspacefs.Child(root, part)
			root.Close()
			if !create && errors.Is(err, os.ErrNotExist) {
				return nil, ErrNoImages
			}
			if err != nil {
				return nil, transferfs.ErrDirectory
			}
			root = next
		}
	}
	dir := &transferfs.Dir{
		Root:     root,
		Path:     filepath.Join(scope.Path, folder),
		ReadOnly: screenshots && !create,
		Visible: func(name string, dir bool) bool {
			if !workspacefs.ValidName(name) || transferfs.Temporary(name) {
				return false
			}
			return !screenshots || !dir && imageName(name)
		},
	}
	if !screenshots && !write {
		dir.Links = r.browser
	}
	return dir, nil
}

// Review resolves terminal output relative to an existing workspace handle.
// It cannot follow directory or file links or acquire write access.
func (r *Registry) Review(token, folder string) (*transferfs.Dir, error) {
	d, err := r.Open(token, "", false, "")
	if err != nil {
		return nil, err
	}
	d.Links = nil
	d.ReadOnly = true
	visible := d.Visible
	d.Visible = func(name string, folder bool) bool { return !strings.HasPrefix(name, ".") && visible(name, folder) }
	if folder == "" {
		return d, nil
	}
	for _, part := range strings.Split(folder, "/") {
		if !d.Visible(part, true) {
			d.Close()
			return nil, transferfs.ErrName
		}
		child, e := workspacefs.Child(d.Root, part)
		d.Root.Close()
		if e != nil {
			return nil, ErrOutside
		}
		d.Root = child
		d.Path = filepath.Join(d.Path, part)
	}
	return d, nil
}
