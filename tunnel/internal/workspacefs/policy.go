// Package workspacefs browses and creates directories for workspace selection.
// It has no dependency on HTTP, HC, or the file transfer share.
package workspacefs

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unicode"
	"unicode/utf8"
)

// Root is the highest directory a picker may visit. Home is the initial
// location and the expansion of ~. A zero value grants no access.
type Browser struct {
	Root, Home string
	allDrives  bool
}

func New(home string) Browser {
	return Browser{Root: filepath.VolumeName(home) + string(filepath.Separator), Home: home, allDrives: runtime.GOOS == "windows"}
}

// Windows uses ACLs inherited from the user profile. Unix mode bits
// returned by os.Stat on Windows do not describe those ACLs.
func PrivateDir(st os.FileInfo) bool {
	return st.IsDir() && st.Mode()&os.ModeSymlink == 0 && (runtime.GOOS == "windows" || st.Mode().Perm()&0077 == 0)
}

// RootFor keeps a scoped browser on its selected root. The normal
// Windows browser has a separate root for each local drive.
func (b Browser) RootFor(path string) string {
	if b.allDrives {
		return filepath.VolumeName(path) + string(filepath.Separator)
	}
	return b.Root
}

func (b Browser) Drives() []string {
	if b.allDrives {
		return drives()
	}
	return nil
}

// ValidName is a single component, never an absolute path or a traversal.
func ValidName(name string) bool {
	if runtime.GOOS == "windows" {
		// Check the stem independently: DOS device aliases with an extension
		// may appear local depending on the Windows API and version.
		stem, _, _ := strings.Cut(name, ".")
		stem = strings.TrimRight(stem, " ")
		if strings.ContainsAny(name, "<>:\"|?*") || strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") || (stem != "" && !filepath.IsLocal(stem)) {
			return false
		}
	}
	return name != "" && name != "." && name != ".." && len(name) <= 255 && utf8.ValidString(name) &&
		!strings.ContainsAny(name, "/\\") && strings.IndexFunc(name, func(c rune) bool {
		return unicode.IsControl(c) || unicode.Is(unicode.Cf, c)
	}) < 0
}

// Resolve normalizes user notation and enforces the configured boundary.
// It does not follow filesystem links or grant access to a file.
func (b Browser) Resolve(path string) (string, error) {
	home := b.Home
	if !filepath.IsAbs(home) || !filepath.IsAbs(b.Root) || filepath.Clean(b.Root) != b.Root {
		return "", syscall.EACCES
	}
	sep := string(filepath.Separator)
	path = filepath.FromSlash(path)
	switch {
	case path == "" || path == "~":
		path = home
	case strings.HasPrefix(path, "~"+sep):
		path = home + path[1:]
	}
	// Only accept drive-qualified paths on Windows. Device and UNC
	// namespaces must never be mistaken for local workspace directories.
	if runtime.GOOS == "windows" {
		if len(path) < 3 || path[1] != ':' || path[2] != filepath.Separator || !((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z')) {
			return "", syscall.EINVAL
		}
		path = strings.ToUpper(path[:1]) + path[1:]
	}
	if path != filepath.VolumeName(path)+sep {
		path = strings.TrimSuffix(path, sep)
	}
	if !filepath.IsAbs(path) || len(path) > 4096 || filepath.Clean(path) != path || strings.Count(path, sep) > 128 {
		return "", syscall.EINVAL
	}
	if runtime.GOOS == "windows" && len(path) > 3 {
		for _, component := range strings.Split(path[3:], sep) {
			if !ValidName(component) {
				return "", syscall.EINVAL
			}
		}
	}
	rel, err := filepath.Rel(b.RootFor(path), path)
	if err != nil || !filepath.IsLocal(rel) {
		return "", syscall.EACCES
	}
	return path, nil
}

// Physical expands links only when the user chooses an existing path.
// Store the resolved destination in the picker and the transfer handle.
// Subsequent writes use that directory's identity, never the alias.
func (b Browser) Physical(path string) (string, error) {
	path, err := b.Resolve(path)
	if err != nil {
		return "", err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	return b.Resolve(path)
}

// LinkInfo is for directory listings only. Avoid opening each component
// of every symlink target when listing a large bin directory on the Mac.
func (b Browser) LinkInfo(path string) (os.FileInfo, error) {
	if b.Root == "/" && filepath.IsAbs(b.Home) {
		return os.Stat(path)
	}
	path, err := b.Physical(path)
	if err != nil {
		return nil, err
	}
	return os.Lstat(path)
}

// LinkTarget is used for an explicit read, never for an upload.
func (b Browser) LinkTarget(path string) (*os.Root, string, error) {
	path, err := b.Physical(path)
	if err != nil {
		return nil, "", err
	}
	parent, err := OpenRoot(filepath.Dir(path))
	return parent, filepath.Base(path), err
}
