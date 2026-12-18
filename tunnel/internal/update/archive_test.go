package update

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func testArchive(t *testing.T, platform string, extra string, link bool) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "test")
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	prefix := "amber-web-" + platform + "-amd64/"
	if platform == "linux" {
		zw := gzip.NewWriter(f)
		w := tar.NewWriter(zw)
		for i, name := range []string{prefix + "amber-web", extra} {
			if name == "" {
				continue
			}
			h := &tar.Header{Name: name, Size: 4, Mode: 0755, Typeflag: tar.TypeReg}
			if i == 1 && link {
				h.Typeflag = tar.TypeLink
				h.Linkname = "../a"
				h.Size = 0
			}
			if err = w.WriteHeader(h); err != nil {
				t.Fatal(err)
			}
			if h.Size > 0 {
				if _, err = w.Write([]byte("test")); err != nil {
					t.Fatal(err)
				}
			}
		}
		if w.Close() != nil || zw.Close() != nil {
			t.Fatal("tar close")
		}
	} else {
		w := zip.NewWriter(f)
		var names []string
		if platform == "windows" {
			names = []string{prefix + "amber-web.exe", prefix + "windows.ps1", prefix + "licenses/LICENSE-go", prefix + "README.md", prefix + "amber-web.example.toml"}
		} else {
			names = []string{"Amber Web.app/Contents/MacOS/AmberWeb", "Amber Web.app/Contents/Info.plist", "Amber Web.app/Contents/_CodeSignature/CodeResources"}
		}
		if extra != "" {
			names = append(names, extra)
		}
		for i, name := range names {
			h := zip.FileHeader{Name: name}
			h.SetMode(0644)
			if link && i == len(names)-1 {
				h.SetMode(os.ModeSymlink | 0777)
			}
			dst, err := w.CreateHeader(&h)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = io.WriteString(dst, "test"); err != nil {
				t.Fatal(err)
			}
		}
		if w.Close() != nil {
			t.Fatal("zip close")
		}
	}
	if f.Close() != nil {
		t.Fatal("close")
	}
	return p
}

func TestReleaseFormats(t *testing.T) {
	for _, platform := range []string{"darwin", "windows", "linux"} {
		dest := t.TempDir()
		path, err := unpack(testArchive(t, platform, "", false), dest, platform, "amd64")
		if err != nil {
			t.Fatal(platform, err)
		}
		st, err := os.Stat(path)
		if err != nil || st.Size() != 4 || runtime.GOOS != "windows" && st.Mode().Perm() != 0700 {
			t.Fatal(platform, st, err)
		}
	}
}
func TestRefuseUnsafeArchives(t *testing.T) {
	for _, bad := range []struct {
		platform, extra string
		link            bool
	}{
		{"windows", "../outside.exe", false},
		{"windows", `amber-web-windows-amd64/licenses/..\outside`, false},
		{"windows", "amber-web-windows-amd64/licenses/x:y", false},
		{"windows", "amber-web-windows-amd64/licenses/a", true},
		{"windows", "amber-web-windows-amd64/windows.ps1", false},
		{"windows", "amber-web-windows-amd64/amber-web.toml", false},
		{"darwin", "Amber Web.app/Contents/Resources/key", true},
		{"darwin", "Amber Web.app/Contents/Resources/../../../unsafe", false},
		{"linux", "amber-web-linux-amd64/licenses/link", true},
		{"linux", "/etc/unknown", false},
		{"linux", "amber-web-linux-amd64/../unknown", false},
		{"linux", "amber-web-linux-amd64/amber-web", false},
	} {
		stage := filepath.Join(t.TempDir(), "stage")
		if err := os.Mkdir(stage, 0700); err != nil {
			t.Fatal(err)
		}
		_, err := unpack(testArchive(t, bad.platform, bad.extra, bad.link), stage, bad.platform, "amd64")
		if err == nil {
			t.Fatal("accepted", bad)
		}
		if _, err = os.Stat(filepath.Join(stage, "../outside.exe")); !os.IsNotExist(err) {
			t.Fatal("unexpected file outside stage")
		}
	}
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	u := unpacker{root: r, seen: map[string]bool{}, prefix: "app", platform: "linux", executable: "amber-web", left: 3}
	if err = u.add("app/amber-web", 0700, 4, strings.NewReader("test")); err == nil {
		t.Fatal("ignored unpacked size limit")
	}
}

func TestOnlyManagedLocations(t *testing.T) {
	home := t.TempDir()
	app := filepath.Join(home, "Local")
	for _, v := range []struct{ platform, exe string }{
		{"darwin", filepath.Join(home, "Applications", "Amber Web.app", "Contents", "MacOS", "AmberWeb")},
		{"windows", filepath.Join(app, "Programs", "AmberWeb", "versions", strings.Repeat("C", 64), "amber-web.exe")},
		{"linux", filepath.Join(home, ".local", "bin", "amber-web")},
	} {
		d, ok := layout(v.platform, home, app, v.exe)
		if !ok || d.live == "" || d.work == "" {
			t.Fatal(v, d)
		}
		if _, ok = layout(v.platform, home, app, filepath.Join(home, "Downloads", filepath.Base(v.exe))); ok {
			t.Fatal("writable download directory considered installed")
		}
	}
}
