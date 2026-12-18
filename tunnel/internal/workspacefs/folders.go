package workspacefs

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"syscall"
)

const folderLimit = 500

type Listing struct {
	Drives      []string `json:"drives,omitempty"`
	Path        string   `json:"path"`
	Home        string   `json:"home"`
	Parent      string   `json:"parent"`
	Directories []string `json:"directories"`
	Truncated   bool     `json:"truncated"`
}

// Child and OpenRoot are shared by the picker and the file browser. Keep
// directory operations relative to the opened handle, including mkdir.
func Child(parent *os.Root, name string) (*os.Root, error) {
	if !ValidName(name) {
		return nil, os.ErrInvalid
	}
	st, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() {
		return nil, os.ErrNotExist
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	now, err := child.Stat(".")
	if err != nil || !os.SameFile(st, now) {
		child.Close()
		return nil, os.ErrNotExist
	}
	return child, nil
}

func OpenRoot(path string) (*os.Root, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, os.ErrInvalid
	}
	base := filepath.VolumeName(path) + string(filepath.Separator)
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, err
	}
	if path == base {
		return root, nil
	}
	for _, part := range strings.Split(strings.TrimPrefix(path, base), string(filepath.Separator)) {
		next, err := Child(root, part)
		root.Close()
		if err != nil {
			return nil, err
		}
		root = next
	}
	return root, nil
}

func (b Browser) open(path string) (Listing, *os.Root, error) {
	result := Listing{Home: b.Home, Drives: b.Drives(), Directories: []string{}}
	path, err := b.Physical(path)
	if err != nil {
		return result, nil, err
	}
	dir, err := OpenRoot(path)
	if err != nil {
		return result, nil, err
	}
	result.Path = path
	if path != b.RootFor(path) {
		result.Parent = filepath.Dir(path)
	}
	return result, dir, nil
}

// Check validates an existing choice without enumerating its contents.
func (b Browser) Check(path string) (Listing, error) {
	result, dir, err := b.open(path)
	if err == nil {
		dir.Close()
	}
	return result, err
}

// Create makes exactly one private folder. An existing name, including a
// dangling link, is a conflict. No file contents are opened or replaced.
func (b Browser) Create(ctx context.Context, parent, name string) (Listing, error) {
	if parent == "" || !ValidName(name) || strings.TrimSpace(name) != name {
		return Listing{}, syscall.EINVAL
	}
	result, dir, err := b.open(parent)
	if err != nil {
		return result, err
	}
	defer dir.Close()
	path, err := b.Resolve(filepath.Join(result.Path, name))
	if err != nil {
		return result, err
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	if err := dir.Mkdir(name, 0700); err != nil {
		return result, err
	}
	result.Parent = result.Path
	result.Path = path
	return result, nil
}

func (b Browser) List(ctx context.Context, path string, hidden bool) (Listing, error) {
	result, dir, err := b.open(path)
	if err != nil {
		return result, err
	}
	defer dir.Close()
	reader, err := dir.Open(".")
	if err != nil {
		return result, err
	}
	defer reader.Close()
	for !result.Truncated {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		batch, err := reader.ReadDir(128)
		if err != nil && !errors.Is(err, io.EOF) {
			return result, err
		}
		for _, entry := range batch {
			name := entry.Name()
			if (!hidden && strings.HasPrefix(name, ".")) || !ValidName(name) {
				continue
			}
			if !entry.IsDir() {
				if entry.Type()&os.ModeSymlink == 0 {
					continue
				}
				info, err := b.LinkInfo(filepath.Join(result.Path, name))
				if err != nil || !info.IsDir() {
					continue
				}
			}
			if len(result.Directories) == folderLimit {
				result.Truncated = true
				break
			}
			result.Directories = append(result.Directories, name)
		}
		if errors.Is(err, io.EOF) {
			break
		}
	}
	sort.Strings(result.Directories)
	return result, nil
}
