package update

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"time"
)

type request struct {
	Op      string `json:"op"`
	ID      string `json:"id,omitempty"`
	Enabled *bool  `json:"enabled,omitempty"`
}

// The caller enforces the same Host, Origin and peer checks as terminal control.
func (m *Manager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", 405)
		return
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" || r.URL.RawQuery != "" {
		http.Error(w, "expected JSON", 400)
		return
	}
	var q request
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF || q.Op == "" ||
		(q.Op == "auto") != (q.Enabled != nil) || (q.Op == "install") != (q.ID != "") {
		http.Error(w, "请求格式错误", 400)
		return
	}
	m.mu.Lock()
	err := m.dispatch(q)
	status := m.status()
	m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		w.WriteHeader(http.StatusConflict)
		status.Message = err.Error()
	}
	json.NewEncoder(w).Encode(status)
}

func (m *Manager) dispatch(q request) error {
	switch q.Op {
	case "status":
		return nil
	case "auto":
		return m.policy(*q.Enabled)
	case "cancel":
		if m.cancel == nil || m.phase != "downloading" && m.phase != "verifying" {
			return errBusy
		}
		m.cancel()
		// Do not let the scheduler immediately restart a download the user cancelled.
		m.idle = time.Now()
		return nil
	}
	if m.cancel != nil || m.phase == "restarting" {
		return errors.New("已有更新任务正在进行")
	}
	switch q.Op {
	case "check":
		if !m.checked.IsZero() && time.Since(m.checked) < 5*time.Second && m.candidate.Version != "" {
			return nil
		}
		m.startCheck(false)
	case "install":
		if m.disabled != "" || m.install == nil {
			return errUnmanaged
		}
		if q.ID == "" || q.ID != m.candidate.id() {
			return errStale
		}
		if m.transfers != 0 {
			return errors.New("文件或工作区操作正在进行，请完成后重试")
		}
		m.startInstall(false)
	default:
		return errors.New("未知更新操作")
	}
	return nil
}
