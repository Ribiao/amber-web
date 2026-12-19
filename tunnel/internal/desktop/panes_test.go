package desktop

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sync"
	"testing"
)

func paneFixture(t *testing.T) (*PaneGroups, []tab, []string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "panes.json")
	var tabs []tab
	var ids []string
	for _, addr := range []string{"t1", "t2", "t3", "t4", "t5", "t6"} {
		tabs = append(tabs, tab{Address: addr, Created: 321, Folder: "private-path", Title: "private-title"})
		ids = append(ids, addr+"#321")
	}
	return &PaneGroups{file: file, changed: make(chan struct{})}, tabs, ids
}

func TestPaneGroupsSharedAcrossListenersAndRestart(t *testing.T) {
	p, tabs, ids := paneFixture(t)
	if ch := (*PaneGroups)(nil).watch(); ch != nil {
		t.Fatal("unexpected signal for legacy listeners")
	}
	local, mesh := p.watch(), p.watch()
	groups, err := p.snapshot(tabs, &paneChange{Keys: ids[:3], Groups: [][]string{ids[:3]}})
	if err != nil {
		t.Fatal(err)
	}
	for _, ch := range []<-chan struct{}{local, mesh} {
		select {
		case <-ch:
		default:
			t.Fatal("missed layout change")
		}
	}
	b, err := os.ReadFile(p.file)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != "[[\"t1#321\",\"t2#321\",\"t3#321\"]]" {
		t.Fatalf("unexpected metadata %s", b)
	}
	if info, err := os.Stat(p.file); err != nil || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		t.Fatal("metadata is not private")
	}
	restarted := &PaneGroups{file: p.file, changed: make(chan struct{})}
	got, err := restarted.snapshot(tabs, nil)
	if err != nil || !reflect.DeepEqual(got, groups) {
		t.Fatal(got, err)
	}
	tabs[1].Created++
	got, err = restarted.snapshot(tabs, nil)
	if err != nil || !reflect.DeepEqual(got, [][]string{{ids[0], ids[2]}}) {
		t.Fatal(got, err)
	}
	if _, err = p.snapshot(tabs, &paneChange{Keys: ids[:2]}); err == nil {
		t.Fatal("accepted reused address")
	}
	if got, err = p.snapshot(tabs, &paneChange{Keys: []string{ids[0], ids[2]}}); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
}

func TestPaneGroupsInvalidChangeCannotReplaceSavedState(t *testing.T) {
	p, tabs, ids := paneFixture(t)
	original, err := p.snapshot(tabs, &paneChange{Keys: ids[:2], Groups: [][]string{ids[:2]}})
	if err != nil {
		t.Fatal(err)
	}
	ch := p.watch()
	for _, bad := range []paneChange{
		{}, {Keys: ids[:1]}, {Keys: []string{ids[0], ids[0]}},
		{Keys: ids[:5], Groups: [][]string{ids[:5]}},
		{Keys: ids[:2], Groups: [][]string{ids[1:3]}},
		{Keys: ids[:2], Groups: [][]string{{ids[1], ids[1]}}},
		{Keys: ids[:4], Groups: [][]string{ids[:2], ids[1:3]}},
		{Keys: ids, Groups: [][]string{ids[:2], ids[2:4], ids[4:]}},
		{Keys: []string{ids[0], "t2#123"}}, {Keys: []string{ids[1], "private-title"}},
	} {
		if _, err := p.snapshot(tabs, &bad); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if got, err := p.snapshot(tabs, nil); err != nil || !reflect.DeepEqual(got, original) {
		t.Fatal(got, err)
	}
	select {
	case <-ch:
		t.Fatal("invalid update notified clients")
	default:
	}
}

func TestPaneGroupsConcurrentEditsAndCleanup(t *testing.T) {
	p, tabs, ids := paneFixture(t)
	var wg sync.WaitGroup
	for _, group := range [][]string{ids[:2], ids[2:4], ids[4:]} {
		wg.Go(func() {
			if _, err := p.snapshot(tabs, &paneChange{Keys: group, Groups: [][]string{group}}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	got, err := p.snapshot(tabs, nil)
	if err != nil || len(got) != 3 {
		t.Fatal(got, err)
	}
	got, err = p.snapshot(tabs, &paneChange{Keys: ids[2:], Groups: [][]string{ids[2:]}})
	if err != nil || !reflect.DeepEqual(got, [][]string{ids[:2], ids[2:]}) {
		t.Fatal(got, err)
	}
	// Never serve unverified text from a manually edited metadata file.
	b, _ := json.Marshal([][]string{{"not-a-terminal", ids[1], ids[0], ids[0]}, ids[:5], ids[1:4]})
	if err := os.WriteFile(p.file, b, 0600); err != nil {
		t.Fatal(err)
	}
	p.groups = nil
	got, err = p.snapshot(tabs, nil)
	if err != nil || !reflect.DeepEqual(got, [][]string{{ids[1], ids[0]}, ids[2:4]}) {
		t.Fatal(got, err)
	}
}
