//go:build !darwin && !linux && !windows

package conversation

func openFiles(int) ([]string, error) { return nil, errUnbound }
