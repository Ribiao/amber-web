//go:build !darwin

package transferfs

import "os"

func publishExclusive(root *os.Root, from, to string) error { return root.Link(from, to) }
