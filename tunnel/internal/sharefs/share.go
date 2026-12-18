// Package sharefs handles the local Amber share for both transports.
// No network client, terminal session or running Agent is needed.
package sharefs

import (
	"amber/internal/transferfs"
	"amber/internal/workspacefs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const Releases = "Amber 安装包"

var version = regexp.MustCompile(`^[0-9]+[.][0-9]+[.][0-9]+$`)
var apk = regexp.MustCompile(`^Amber(-TS)?-[0-9]+[.][0-9]+[.][0-9]+[.]apk$`)

type Dir = transferfs.Dir

var ErrName = transferfs.ErrName
var ErrDirectory = transferfs.ErrDirectory
var ErrReadOnly = transferfs.ErrReadOnly

func validShareName(name string) bool {
	return len(name) <= 240 && !strings.HasPrefix(name, ".") && !strings.Contains(name, ":") && workspacefs.ValidName(name)
}

func Open(share, apps, folder string, write bool) (*Dir, error) {
	var parts []string
	if folder != "" {
		parts = strings.Split(folder, "/")
	}
	if len(parts) > 16 {
		return nil, ErrName
	}
	for _, p := range parts {
		if !validShareName(p) {
			return nil, ErrName
		}
	}
	depth := len(parts)
	d := &Dir{Path: share, MaxRead: transferfs.MaxUpload}
	d.Visible = func(name string, folder bool) bool {
		if !validShareName(name) || name == Releases || depth >= 16 {
			return false
		}
		if !d.ReadOnly {
			return true
		}
		if folder {
			return depth == 1 && version.MatchString(name)
		}
		return depth == 2 && apk.MatchString(name)
	}
	if len(parts) > 0 && parts[0] == Releases {
		if write || apps == "" || len(parts) > 2 || (len(parts) == 2 && !version.MatchString(parts[1])) {
			return nil, ErrReadOnly
		}
		parts = parts[1:]
		d.Path, d.ReadOnly = apps, true
	} else {
		if err := os.Mkdir(share, 0700); err != nil && !os.IsExist(err) {
			return nil, ErrDirectory
		}
		if len(parts) == 0 && apps != "" {
			info, err := os.Lstat(apps)
			if err == nil && info.IsDir() {
				d.Virtual = []transferfs.File{{Name: Releases, Size: -1}}
			}
		}
	}
	st, err := os.Lstat(d.Path)
	if err != nil || !st.IsDir() || (!d.ReadOnly && !workspacefs.PrivateDir(st)) {
		return nil, ErrDirectory
	}
	d.Root, err = os.OpenRoot(d.Path)
	if err != nil {
		return nil, ErrDirectory
	}
	for _, part := range parts {
		fi, err := d.Root.Lstat(part)
		if err != nil || !fi.IsDir() {
			d.Close()
			return nil, ErrDirectory
		}
		next, err := d.Root.OpenRoot(part)
		d.Close()
		if err != nil {
			return nil, ErrDirectory
		}
		d.Root = next
		d.Path = filepath.Join(d.Path, part)
	}
	return d, nil
}
