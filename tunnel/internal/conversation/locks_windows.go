package conversation

import (
	"golang.org/x/sys/windows"
	"os"
	"strings"
	"unsafe"
)

// Query the OS for owners of Codex writer locks, not the contents of other
// processes. Fail closed if the filesystem cannot supply a complete result.
func writer(root *os.Root, pid int) (string, string) {
	dir, err := root.Open("thread-writer-locks")
	if err != nil {
		return "", ""
	}
	defer dir.Close()
	names, err := dir.Readdirnames(513)
	if err != nil || len(names) > 512 {
		return "", ""
	}
	found := ""
	for _, name := range names {
		id, ok := strings.CutSuffix(name, ".lock")
		if !ok || !uuid.MatchString(id) {
			continue
		}
		f, err := regular(root, "thread-writer-locks/"+name)
		if err != nil {
			return "", ""
		}
		var stat windows.IO_STATUS_BLOCK
		var owners struct {
			Count uint32
			IDs   [64]uintptr
		}
		const fileProcessIDsUsingFileInformation = 47
		err = windows.NtQueryInformationFile(windows.Handle(f.Fd()), &stat, (*byte)(unsafe.Pointer(&owners)), uint32(unsafe.Sizeof(owners)), fileProcessIDsUsingFileInformation)
		f.Close()
		if err != nil || owners.Count > uint32(len(owners.IDs)) {
			return "", ""
		}
		for _, p := range owners.IDs[:owners.Count] {
			if p == uintptr(pid) {
				if found != "" && found != id {
					return "", ""
				}
				found = id
			}
		}
	}
	return found, ""
}
