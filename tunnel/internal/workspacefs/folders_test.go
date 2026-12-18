package workspacefs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

func sandbox(t *testing.T) Browser {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	b := Browser{Root: root, Home: filepath.Join(root, "demo")}
	for _, p := range []string{"Projects/应用 #1", "Projects/.hidden", "Projects/.ssh", ".config/ovis", "Library/Keychains", "Library/Application Support/Amber Web", "Downloads"} {
		if err := os.MkdirAll(filepath.Join(b.Home, p), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(b.Home, "Projects/file.txt"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(b.Home, filepath.Join(b.Home, "Projects/alias")); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{"outside": filepath.Dir(b.Root), "loop": "loop", "broken": "missing"} {
		if err := os.Symlink(target, filepath.Join(b.Home, "Projects", name)); err != nil {
			t.Fatal(err)
		}
	}
	return b
}

func TestDirectorySelection(t *testing.T) {
	b := sandbox(t)
	home, err := b.List(t.Context(), "", false)
	if err != nil || home.Path != b.Home || home.Parent != b.Root || !slices.Equal(home.Directories, []string{"Downloads", "Library", "Projects"}) {
		t.Fatal(home, err)
	}
	root, err := b.List(t.Context(), home.Parent, false)
	if err != nil || root.Parent != "" || root.Path != b.Root {
		t.Fatal(root, err)
	}
	for _, hidden := range []bool{false, true} {
		project, err := b.List(t.Context(), "~/Projects/", hidden)
		want := []string{"alias", "应用 #1"}
		if hidden {
			want = []string{".hidden", ".ssh", "alias", "应用 #1"}
		}
		if err != nil || project.Parent != b.Home || !slices.Equal(project.Directories, want) {
			t.Fatal(project, err)
		}
		dir, err := b.Check(project.Path + "/应用 #1")
		if err != nil || dir.Path != filepath.Join(project.Path, "应用 #1") || len(dir.Directories) > 0 {
			t.Fatal(dir, err)
		}
	}
	for _, sub := range []string{"", "/Downloads"} {
		dir, err := b.Check("~/Projects/alias" + sub)
		if err != nil || dir.Path != filepath.FromSlash(b.Home+sub) {
			t.Fatalf("link should display its destination: %+v %v", dir, err)
		}
	}
	for _, evil := range []string{"/", b.Root + "-extra", "Projects", "~/Projects/outside", "~/Projects/loop", "~/Projects/broken", "~/Projects/file.txt", "~/Projects/../Downloads", "~//Projects", "~/a\x00b"} {
		if _, err := b.Check(evil); err == nil {
			t.Fatal("accepted", evil)
		}
		if _, err := b.List(t.Context(), evil, true); err == nil {
			t.Fatal("listed", evil)
		}
		if _, err := b.Create(t.Context(), evil, "bad"); err == nil {
			t.Fatal("created inside", evil)
		}
	}
	if _, err := (Browser{}).Check(b.Home); err == nil {
		t.Fatal("zero value not denied")
	}
}

func TestSingleDirectoryCreation(t *testing.T) {
	b := sandbox(t)
	ctx := t.Context()
	for _, name := range []string{"", ".", "..", "../bad", "one/two", "x\\y", "\x00", "x\n", " .", "trailing ", strings.Repeat("汉", 86)} {
		if _, err := b.Create(ctx, "~/Projects", name); err == nil {
			t.Fatal(name)
		}
	}
	for _, name := range []string{"file.txt", "alias", "应用 #1"} {
		if _, err := b.Create(ctx, "~/Projects", name); !errors.Is(err, os.ErrExist) {
			t.Fatal(name, err)
		}
	}
	if _, err := b.Create(ctx, "", "accidental"); err == nil {
		t.Fatal("implicit mkdir parent")
	}
	if data, err := os.ReadFile(filepath.Join(b.Home, "Projects/file.txt")); err != nil || string(data) != "original" {
		t.Fatal("file overwritten")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := b.Create(cancelled, "~/Projects", "cancelled"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	results := make(chan error, 8)
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			out, err := b.Create(ctx, "~/Projects", "中文 & new")
			if err == nil && (out.Parent != filepath.Join(b.Home, "Projects") || out.Path != filepath.Join(out.Parent, "中文 & new")) {
				t.Error(out)
			}
			results <- err
		})
	}
	group.Wait()
	close(results)
	successful := 0
	for err := range results {
		if err == nil {
			successful++
		} else if !errors.Is(err, os.ErrExist) {
			t.Fatal(err)
		}
	}
	if successful != 1 {
		t.Fatal("duplicate creation", successful)
	}
	fi, err := os.Stat(filepath.Join(b.Home, "Projects/中文 & new"))
	if err != nil || !PrivateDir(fi) {
		t.Fatal(fi, err)
	}
}

func TestLimitedListing(t *testing.T) {
	b := sandbox(t)
	for i := 0; i <= folderLimit; i++ {
		if err := os.Mkdir(filepath.Join(b.Home, "Downloads", fmt.Sprint(i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	result, err := b.List(t.Context(), "~/Downloads", false)
	if err != nil || !result.Truncated || len(result.Directories) != folderLimit {
		t.Fatal(err, len(result.Directories))
	}
}
