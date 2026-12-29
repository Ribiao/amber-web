//go:build !darwin && !linux

package conversation

import "context"

func WatchFile(ctx context.Context, path string, onChange func()) {}
