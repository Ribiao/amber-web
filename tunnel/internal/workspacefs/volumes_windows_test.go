package workspacefs

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsVolumes(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b := New(home)
	for input, want := range map[string]string{
		"c:/": "C:\\", "D:\\": "D:\\", "D:/工程/有 空格/": "D:\\工程\\有 空格", "~/demo": filepath.Join(home, "demo"), "~\\demo": filepath.Join(home, "demo"),
	} {
		got, err := b.Resolve(input)
		if err != nil || got != want {
			t.Errorf("resolve %q: %q, %v", input, got, err)
		}
	}
	for _, bad := range []string{"D:relative", "\\path", "\\\\host\\share", "\\\\?\\C:\\dir", "C:\\Windows\\..\\Temp", "C:\\foo:stream", "C:\\AUX.txt", "C:\\dir.", "C:\\dir ", "c:/../dir", "~\\..\\dir"} {
		if _, err = b.Resolve(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	for _, name := range []string{"AUX.txt", "prn.log", "LPT1", "COM3.file", "NUL", "con", "file:stream", "name.", "name ", ".."} {
		if ValidName(name) {
			t.Errorf("device or alias name allowed: %q", name)
		}
	}
	for _, name := range []string{"COMMIT.md", ".amber", "AUXILIARY.txt", "profile 1.txt"} {
		if !ValidName(name) {
			t.Errorf("invalid ordinary name: %q", name)
		}
	}
	scoped := Browser{Home: home, Root: home}
	if _, err = scoped.Resolve("Z:\\other"); err == nil {
		t.Error("cross-volume escape")
	}
	if err = os.Mkdir(filepath.Join(home, "中文 空格"), 0700); err != nil {
		t.Fatal(err)
	}
	here, err := b.List(t.Context(), "~", true)
	if err != nil || len(here.Drives) == 0 || len(here.Directories) != 1 || here.Directories[0] != "中文 空格" {
		t.Fatal(here, err)
	}
	root, err := b.Check(b.RootFor(home))
	if err != nil || root.Parent != "" {
		t.Fatal(root, err)
	}
}
