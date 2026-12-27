//go:build !darwin && !windows

package sysproxy

import "context"

func system(context.Context) settings { return settings{} }
