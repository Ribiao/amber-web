// Package transferfs streams files in an already authorized directory.
// The caller supplies the policy for names and the opened root. This package
// does not choose workspaces, know about HTTP, or open absolute file paths.
package transferfs

import (
	"crypto/rand"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const MaxUpload = 512 << 20

type File struct {
	Name string
	Size int64
	Path string
}

var ErrName = errors.New("文件名或路径无效")
var ErrReadOnly = errors.New("目录只读")
var ErrExists = errors.New("已有同名文件，请改名后重试")
var ErrDirectory = errors.New("目录不可用")

type Dir struct {
	*os.Root
	Path     string
	ReadOnly bool
	Visible  func(name string, folder bool) bool
	MaxRead  int64
	Virtual  []File
	// Only the general file browser supplies a resolver. Managed
	// screenshot folders and the legacy share never follow links.
	Links interface {
		LinkInfo(path string) (os.FileInfo, error)
		LinkTarget(path string) (*os.Root, string, error)
	}
}

func (d *Dir) allowed(name string, folder bool) bool {
	return d.Visible != nil && d.Visible(name, folder)
}

func (d *Dir) regular(fi os.FileInfo) bool {
	return fi.Mode().IsRegular() && (d.MaxRead == 0 || fi.Size() <= d.MaxRead)
}

func (d *Dir) List() ([]File, error) {
	entries, err := fs.ReadDir(d.FS(), ".")
	if err != nil {
		return nil, ErrDirectory
	}
	files := make([]File, 0, len(entries)+len(d.Virtual))
	files = append(files, d.Virtual...)
	for _, e := range entries {
		name := e.Name()
		if !d.allowed(name, e.IsDir()) {
			continue
		}
		if e.Type()&os.ModeSymlink != 0 && d.Links != nil {
			fi, err := d.Links.LinkInfo(filepath.Join(d.Path, name))
			if err != nil {
				continue
			}
			if fi.IsDir() && d.allowed(name, true) {
				files = append(files, File{Name: name, Size: -1})
			} else if d.regular(fi) {
				files = append(files, File{Name: name, Size: fi.Size()})
			}
		} else if e.IsDir() {
			files = append(files, File{Name: name, Size: -1})
		} else if fi, err := e.Info(); err == nil && d.regular(fi) {
			files = append(files, File{Name: name, Size: fi.Size()})
		}
	}
	return files, nil
}

// Read verifies the open descriptor, never reopening a checked path.
func (d *Dir) Read(name string) (*os.File, os.FileInfo, error) {
	if !d.allowed(name, false) {
		return nil, nil, ErrName
	}
	// Reject special nodes before touching the device. A fresh descriptor
	// check below protects against a replacement after the lookup.
	root := d.Root
	st, err := root.Lstat(name)
	if err == nil && st.Mode()&os.ModeSymlink != 0 && d.Links != nil {
		root, name, err = d.Links.LinkTarget(filepath.Join(d.Path, name))
		if err != nil {
			return nil, nil, errors.New("链接目标不可用")
		}
		defer root.Close()
		st, err = root.Lstat(name)
	}
	if err != nil || !d.regular(st) {
		return nil, nil, errors.New("文件不可用")
	}
	f, err := root.OpenFile(name, os.O_RDONLY|readFlags, 0)
	if err != nil {
		return nil, nil, errors.New("文件不可用")
	}
	fi, err := f.Stat()
	if err != nil || !d.regular(fi) || !os.SameFile(st, fi) {
		f.Close()
		return nil, nil, errors.New("无法读取此文件")
	}
	return f, fi, nil
}

const temporaryPrefix = ".upload-"

// Hide our own unfinished transfers, not every file starting with a dot.
func Temporary(name string) bool {
	suffix, ok := strings.CutPrefix(name, temporaryPrefix)
	return ok && len(suffix) == 26 && strings.Trim(suffix, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") == ""
}

type Upload struct {
	*os.File
	dir       *Dir
	tmp, name string
}

func (d *Dir) CreateUpload(name string) (*Upload, error) {
	if d.ReadOnly {
		return nil, ErrReadOnly
	}
	if !d.allowed(name, false) {
		return nil, ErrName
	}
	if _, err := d.Root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
		return nil, ErrExists
	}
	tmp := temporaryPrefix + rand.Text()
	f, err := d.Root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return nil, errors.New("无法创建文件")
	}
	return &Upload{f, d, tmp, name}, nil
}

func (u *Upload) Cleanup() { u.Close(); u.dir.Remove(u.tmp) }

// Publish cannot overwrite a file created concurrently with the transfer.
func (u *Upload) Publish() (string, error) {
	if err := u.Close(); err != nil {
		return "", errors.New("写入失败")
	}
	if err := publishExclusive(u.dir.Root, u.tmp, u.name); err != nil {
		if errors.Is(err, os.ErrExist) {
			return "", ErrExists
		}
		return "", errors.New("无法保存文件")
	}
	return filepath.Join(u.dir.Path, u.name), nil
}
