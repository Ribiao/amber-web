package desktop

import (
	"amber/internal/transferfs"
	"amber/internal/workspacefs"
	"archive/zip"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
)

// An eprj3 index is not a standalone design. Deliver its known document
// trees in one archive. Do not include unrelated files in the project root.
func reviewEDA(w http.ResponseWriter, r *http.Request, d *transferfs.Dir, name string) {
	if !strings.EqualFold(path.Ext(name), ".eprj3") {
		fileError(w, transferfs.ErrName)
		return
	}
	f, fi, err := d.Read(name)
	if err != nil {
		fileError(w, err)
		return
	}
	defer f.Close()
	const maxBytes = 128 << 20
	left, count := int64(maxBytes), 0
	var files []string
	var collect func(*transferfs.Dir, string, int) error
	collect = func(dir *transferfs.Dir, prefix string, depth int) error {
		if depth > 4 {
			return transferfs.ErrName
		}
		entries, err := dir.List()
		if err != nil {
			return err
		}
		for _, entry := range entries {
			count++
			if count > 2048 {
				return transferfs.ErrName
			}
			rel := path.Join(prefix, entry.Name)
			if entry.Size < 0 {
				child, err := workspacefs.Child(dir.Root, entry.Name)
				if err != nil {
					return err
				}
				err = collect(&transferfs.Dir{Root: child, Visible: d.Visible}, rel, depth+1)
				child.Close()
				if err != nil {
					return err
				}
				continue
			}
			switch strings.ToLower(path.Ext(entry.Name)) {
			case ".epcb2", ".esch2", ".epan2", ".ecfg":
				left -= entry.Size
				files = append(files, rel)
			}
		}
		return nil
	}
	left -= fi.Size()
	for _, folder := range []string{"sch", "pcb", "panel"} {
		child, err := workspacefs.Child(d.Root, folder)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			fileError(w, transferfs.ErrDirectory)
			return
		}
		err = collect(&transferfs.Dir{Root: child, Visible: d.Visible}, folder, 1)
		child.Close()
		if err != nil {
			fileError(w, err)
			return
		}
	}
	if left < 0 || len(files) == 0 {
		http.Error(w, "图纸缺失或工程超过 128 MiB，请下载源文件", 422)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name + ".zip"}))
	if r.Method == http.MethodHead {
		return
	}
	z := zip.NewWriter(w)
	left = maxBytes
	add := func(file *os.File, rel string) error {
		dest, e := z.Create(rel)
		if e != nil {
			return e
		}
		n, e := io.Copy(dest, io.LimitReader(file, left+1))
		left -= n
		if left < 0 {
			return transferfs.ErrName
		}
		return e
	}
	if add(f, name) != nil {
		return
	}
	for _, rel := range files {
		if r.Context().Err() != nil {
			return
		}
		dir, err := d.Root.OpenRoot(path.Dir(rel))
		if err != nil {
			return
		}
		entry := transferfs.Dir{Root: dir, Visible: d.Visible}
		file, _, err := entry.Read(path.Base(rel))
		dir.Close()
		if err != nil {
			return
		}
		err = add(file, rel)
		file.Close()
		if err != nil {
			return
		}
	}
	z.Close()
}
