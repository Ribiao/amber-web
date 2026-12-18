package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func fileHash(name string) (string, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Keep at most one partial package, keyed by the GitHub asset digest. A
// complete file is verified from disk, including any bytes from an older run.
func (f feed) download(ctx context.Context, r release, dir string, progress func(int64)) (string, error) {
	name := "partial-" + r.Package.Digest
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", errLocal
	}
	for _, e := range entries {
		if e.Name() != name && strings.HasPrefix(e.Name(), "partial-") && validHash.MatchString(e.Name()[8:]) && e.Type().IsRegular() {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	path := filepath.Join(dir, name)
	ctx, cancel := context.WithTimeout(ctx, 2*time.Hour)
	defer cancel()
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return "", errNetwork
			case <-time.After(time.Second << (attempt - 1)):
			}
		}
		off := int64(0)
		if st, e := os.Lstat(path); e == nil {
			if !st.Mode().IsRegular() {
				return "", errLocal
			}
			off = st.Size()
		} else if !errors.Is(e, os.ErrNotExist) {
			return "", errLocal
		}
		if off > r.Package.Size {
			_ = os.Remove(path)
			return "", errIntegrity
		}
		progress(off)
		if off < r.Package.Size {
			err = f.stream(ctx, r, path, off, progress)
			if errors.Is(err, errNetwork) {
				continue
			}
			if err != nil {
				if errors.Is(err, errIntegrity) {
					_ = os.Remove(path)
				}
				return "", err
			}
		}
		sum, err := fileHash(path)
		if err != nil {
			return "", errLocal
		}
		if sum != r.Package.Digest {
			_ = os.Remove(path)
			// A damaged local prefix may be the only error. Never reuse it.
			if off > 0 && attempt < 3 {
				continue
			}
			return "", errIntegrity
		}
		return path, nil
	}
	return "", errNetwork
}

// A slow but active link can finish without a short whole-body deadline.
// If the CDN ignores Range, restart safely instead of appending a full file.
func (f feed) stream(parent context.Context, r release, path string, off int64, progress func(int64)) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	res, err := f.get(ctx, r.url(r.Package), off)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	size := r.Package.Size
	if res.StatusCode == http.StatusPartialContent {
		if res.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", off, size-1, size) {
			return errIntegrity
		}
	} else if off != 0 {
		if os.Remove(path) != nil {
			return errLocal
		}
		off = 0
		progress(0)
	}
	if res.ContentLength >= 0 && res.ContentLength != size-off {
		return errIntegrity
	}
	mode := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if off != 0 {
		mode = os.O_WRONLY | os.O_APPEND
	}
	dst, err := os.OpenFile(path, mode, 0600)
	if err != nil {
		return errLocal
	}
	defer dst.Close()
	idle := time.AfterFunc(75*time.Second, cancel)
	defer idle.Stop()
	buffer := make([]byte, 64<<10)
	for {
		n, readErr := res.Body.Read(buffer)
		if n > 0 {
			idle.Reset(75 * time.Second)
			if int64(n) > size-off {
				return errIntegrity
			}
			if _, err = dst.Write(buffer[:n]); err != nil {
				return errLocal
			}
			off += int64(n)
			progress(off)
		}
		if readErr != nil {
			if readErr != io.EOF || off != size {
				return errNetwork
			}
			break
		}
	}
	if dst.Sync() != nil {
		return errLocal
	}
	return nil
}
