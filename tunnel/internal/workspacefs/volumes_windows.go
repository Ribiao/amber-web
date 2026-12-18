package workspacefs

import (
	"golang.org/x/sys/windows"
)

// Drives are offered by letter, without enumerating their contents. An
// unavailable drive is handled by normal open errors when selected.
func drives() []string {
	bits, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var result []string
	for i := 0; i < 26; i++ {
		if bits&(1<<i) == 0 {
			continue
		}
		root := string(rune('A'+i)) + ":\\"
		p, _ := windows.UTF16PtrFromString(root)
		switch windows.GetDriveType(p) {
		case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_RAMDISK, windows.DRIVE_CDROM:
			result = append(result, root)
		}
	}
	return result
}
