//go:build darwin && cgo

package conversation

/*
#include <libproc.h>
#include <sys/proc_info.h>
#include <stdlib.h>

static int amber_list_fds(int pid, struct proc_fdinfo **out_fds, int *out_count) {
	int size = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, NULL, 0);
	if (size <= 0) return -1;
	// Leave headroom so newly opened descriptors do not silently truncate.
	int cap = size + (int)(16 * sizeof(struct proc_fdinfo));
	struct proc_fdinfo *fds = (struct proc_fdinfo *)malloc((size_t)cap);
	if (!fds) return -1;
	int ret = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, cap);
	if (ret <= 0) {
		free(fds);
		return -1;
	}
	if (ret >= cap) {
		// Table grew past headroom; caller retries or fails closed.
		free(fds);
		return 1;
	}
	*out_fds = fds;
	*out_count = ret / (int)sizeof(struct proc_fdinfo);
	return 0;
}

static int amber_vnode_path(int pid, int32_t fd, char *dst, int dst_len) {
	struct vnode_fdinfowithpath vi;
	int r = proc_pidfdinfo(pid, fd, PROC_PIDFDVNODEPATHINFO, &vi, (int)sizeof(vi));
	if (r <= 0) return 0;
	const char *p = vi.pvip.vip_path;
	int n = 0;
	while (n < dst_len && n < MAXPATHLEN && p[n] != 0) {
		dst[n] = p[n];
		n++;
	}
	return n;
}
*/
import "C"

import (
	"errors"
	"unsafe"
)

func openFiles(pid int) ([]string, error) {
	if pid <= 0 {
		return nil, errors.New("invalid pid")
	}
	var fds *C.struct_proc_fdinfo
	var count C.int
	status := C.int(-1)
	for attempt := 0; attempt < 4; attempt++ {
		status = C.amber_list_fds(C.int(pid), &fds, &count)
		if status != 1 {
			break
		}
	}
	if status != 0 {
		return nil, errors.New("unable to enumerate open files")
	}
	defer C.free(unsafe.Pointer(fds))

	entries := unsafe.Slice(fds, int(count))
	var pathBuf [C.MAXPATHLEN]byte
	paths := make([]string, 0, 16)
	for _, entry := range entries {
		if entry.proc_fdtype != C.PROX_FDTYPE_VNODE {
			continue
		}
		n := int(C.amber_vnode_path(C.int(pid), entry.proc_fd, (*C.char)(unsafe.Pointer(&pathBuf[0])), C.MAXPATHLEN))
		if n > 0 && pathBuf[0] == '/' {
			paths = append(paths, string(pathBuf[:n]))
		}
	}
	return paths, nil
}
