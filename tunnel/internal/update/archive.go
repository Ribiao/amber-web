package update

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

var errArchive = errors.New("安装包的文件结构异常，已停止升级")

const maxExpanded = 160 << 20

// Only materialize the release layout built by deploy/. In particular,
// archives cannot install a new user configuration, link or path outside stage.
type unpacker struct {
	root               *os.Root
	prefix, executable string
	platform           string
	left               int64
	seen               map[string]bool
}

func (u *unpacker) add(name string, mode fs.FileMode, size int64, body io.Reader) error {
	name = strings.TrimSuffix(name, "/")
	if !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") || len(name) > 240 || len(u.seen) >= 256 || u.seen[strings.ToLower(name)] {
		return errArchive
	}
	u.seen[strings.ToLower(name)] = true
	if mode.IsDir() {
		if name != u.prefix && !strings.HasPrefix(name, u.prefix+"/") {
			return errArchive
		}
		return nil
	}
	if !mode.IsRegular() || size < 0 || size > u.left || !strings.HasPrefix(name, u.prefix+"/") {
		return errArchive
	}
	rel := strings.TrimPrefix(name, u.prefix+"/")
	switch u.platform {
	case "darwin":
		if rel != "Contents/Info.plist" && rel != u.executable && rel != "Contents/_CodeSignature/CodeResources" && !strings.HasPrefix(rel, "Contents/Resources/") {
			return errArchive
		}
	case "windows":
		if rel != "windows.ps1" && rel != u.executable && rel != "amber-web.example.toml" && rel != "README.md" && !strings.HasPrefix(rel, "licenses/") {
			return errArchive
		}
	case "linux":
		// Keep local init scripts intact, including appliance-specific wrappers.
		if rel != u.executable && rel != "amber-web.busybox" && rel != "amber-web.service" && rel != "amber-web.example.toml" && !strings.HasPrefix(rel, "licenses/") {
			return errArchive
		}
	default:
		return errArchive
	}
	u.left -= size
	local, err := filepath.Localize(name)
	if err != nil || !filepath.IsLocal(local) {
		return errArchive
	}
	if err = u.root.MkdirAll(filepath.Dir(local), 0700); err != nil {
		return errLocal
	}
	perm := fs.FileMode(0600)
	if rel == u.executable {
		perm = 0700
	}
	dst, err := u.root.OpenFile(local, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
	if err != nil {
		return errLocal
	}
	n, err := io.Copy(dst, io.LimitReader(body, size+1))
	closeErr := errors.Join(dst.Sync(), dst.Close())
	if closeErr != nil {
		return errLocal
	}
	if err != nil || n != size {
		return errArchive
	}
	return nil
}
func (u *unpacker) unzip(archive string) error {
	z, err := zip.OpenReader(archive)
	if err != nil {
		return errArchive
	}
	defer z.Close()
	if len(z.File) > 256 {
		return errArchive
	}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			return errArchive
		}
		err = u.add(f.Name, f.Mode(), int64(f.UncompressedSize64), r)
		r.Close()
		if err != nil {
			return err
		}
	}
	return nil
}
func (u *unpacker) untar(archive string) error {
	f, err := os.Open(archive)
	if err != nil {
		return errLocal
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return errArchive
	}
	defer z.Close()
	stream := &io.LimitedReader{R: z, N: maxExpanded + (2 << 20)}
	reader := tar.NewReader(stream)
	for {
		h, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil || (h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeDir) {
			return errArchive
		}
		if err = u.add(h.Name, h.FileInfo().Mode(), h.Size, reader); err != nil {
			return err
		}
	}
	if _, err = io.Copy(io.Discard, stream); err != nil || stream.N == 0 {
		return errArchive
	}
	return nil
}

func unpack(archive, stage, platform, arch string) (string, error) {
	root, err := os.OpenRoot(stage)
	if err != nil {
		return "", errLocal
	}
	defer root.Close()
	u := unpacker{root: root, platform: platform, prefix: "amber-web-" + platform + "-" + arch, executable: "amber-web", left: maxExpanded, seen: map[string]bool{}}
	switch platform {
	case "darwin":
		u.prefix = "Amber Web.app"
		u.executable = "Contents/MacOS/AmberWeb"
	case "windows":
		u.executable = "amber-web.exe"
	case "linux":
	default:
		return "", errArchive
	}
	if platform == "linux" {
		err = u.untar(archive)
	} else {
		err = u.unzip(archive)
	}
	if err != nil {
		return "", err
	}
	required := []string{u.executable}
	switch platform {
	case "windows":
		required = append(required, "windows.ps1", "README.md", "amber-web.example.toml")
	case "darwin":
		required = append(required, "Contents/Info.plist", "Contents/_CodeSignature/CodeResources")
	}
	for _, path := range required {
		st, err := root.Lstat(filepath.Join(u.prefix, path))
		if err != nil || !st.Mode().IsRegular() || st.Size() == 0 {
			return "", errArchive
		}
	}
	return filepath.Join(stage, u.prefix, u.executable), nil
}
