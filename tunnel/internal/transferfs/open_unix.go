//go:build darwin || linux

package transferfs

import "syscall"

const readFlags = syscall.O_NOFOLLOW | syscall.O_NONBLOCK
