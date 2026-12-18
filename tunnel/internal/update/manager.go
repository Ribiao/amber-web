package update

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	interval = 24 * time.Hour
	quiet    = 10 * time.Minute
)

// A single manager is shared by both listeners and survives NetBird rebinds.
// Only the automatic policy and the handoff journal are durable. Download
// progress, check results and browser activity are scoped to this process.
type Manager struct {
	mu                 sync.Mutex
	once               sync.Once
	ctx                context.Context
	source             feed
	install            *deployment
	disabled           string
	saved              state
	candidate          release
	phase, message     string
	checked            time.Time
	next               time.Time
	idle               time.Time
	sockets, transfers int
	received           int64
	automatic          bool
	cancel             context.CancelFunc
	wake               chan struct{}
}

type Status struct {
	Current   string `json:"current"`
	Phase     string `json:"phase"`
	Message   string `json:"message,omitempty"`
	Disabled  string `json:"disabled,omitempty"`
	Auto      bool   `json:"auto"`
	Checked   int64  `json:"checked,omitempty"`
	Latest    string `json:"latest,omitempty"`
	ID        string `json:"id,omitempty"`
	Size      int64  `json:"size,omitempty"`
	Received  int64  `json:"received,omitempty"`
	Scheduled bool   `json:"scheduled,omitempty"`
}

func New(ctx context.Context, version, config string, hold func(string) (*os.File, error)) *Manager {
	m := &Manager{ctx: ctx, source: github(version, runtime.GOOS, runtime.GOARCH), phase: "idle", wake: make(chan struct{}, 1), idle: time.Now()}
	if m.source.name == "" {
		m.disabled = "当前平台没有可用的正式安装包"
		return m
	}
	d, err := installed(config)
	if err != nil {
		m.disabled = err.Error()
		return m
	}
	lease, err := hold(filepath.Join(d.work, "manager.lock"))
	if err != nil {
		m.disabled = "另一个实例正在管理此安装"
		return m
	}
	context.AfterFunc(ctx, func() { lease.Close() })
	if m.saved, err = d.read(); err != nil {
		m.disabled = errLocal.Error()
		return m
	}
	m.install = d
	if m.saved.Pending != nil {
		m.phase = "restarting"
	}
	return m
}

// Ready runs only after a configured listener bound and acquired its lease.
// On Windows the external installation manager also checks HTTP and HC
// before committing active.txt, so it must be allowed to talk to this server.
func (m *Manager) Ready() {
	m.once.Do(func() {
		if m.install == nil {
			return
		}
		if m.saved.Pending != nil && !m.install.active() {
			go func() {
				deadline := time.Now().Add(2 * time.Minute)
				for !m.install.active() {
					if time.Now().After(deadline) {
						m.mu.Lock()
						m.disabled = "无法确认安装状态，请检查安装日志"
						m.phase = "error"
						m.mu.Unlock()
						return
					}
					select {
					case <-m.ctx.Done():
						return
					case <-time.After(500 * time.Millisecond):
					}
				}
				m.confirm()
			}()
		} else {
			m.confirm()
		}
	})
}

func (m *Manager) confirm() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.saved.Pending; p != nil {
		next := m.saved
		next.Pending = nil
		if p.Version == m.source.current {
			next.Failed = ""
			m.phase = "updated"
		} else {
			next.Failed = p.ID
			m.phase = "rollback"
			m.message = "新版启动失败，已恢复原版本"
		}
		if m.install.write(next) != nil {
			m.disabled = errLocal.Error()
			return
		}
		m.saved = next
	}
	// Stages are always inside our private, leased work directory. A Windows
	// installer cannot delete its own script while it is still running.
	if files, err := os.ReadDir(m.install.work); err == nil {
		for _, entry := range files {
			if entry.IsDir() && strings.HasPrefix(entry.Name(), ".stage-") {
				_ = os.RemoveAll(filepath.Join(m.install.work, entry.Name()))
			}
		}
	}
	if m.saved.Checked > 0 {
		m.checked = time.UnixMilli(m.saved.Checked)
	}
	m.next = maxTime(time.Now().Add(time.Minute), m.checked.Add(interval))
	if m.next.After(time.Now().Add(interval)) {
		m.next = time.Now().Add(time.Minute)
	}
	go m.schedule()
}

func maxTime(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

func (m *Manager) signal() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

func (m *Manager) scheduled() bool {
	return m.saved.Auto && m.candidate.id() != "" && m.candidate.id() != m.saved.Failed
}
func (m *Manager) status() Status {
	s := Status{Current: m.source.current, Disabled: m.disabled, Phase: m.phase, Message: m.message, Auto: m.saved.Auto, Latest: m.candidate.Version, Received: m.received}
	if !m.checked.IsZero() {
		s.Checked = m.checked.UnixMilli()
	}
	if m.disabled == "" {
		s.ID = m.candidate.id()
		s.Size = m.candidate.Package.Size
		s.Scheduled = m.scheduled()
	}
	return s
}

// Begin counts a WebSocket once, never per terminal frame. An explicitly
// confirmed upgrade may disconnect sockets, but never cuts a file transfer
// or a pending HC mutation in half.
func (m *Manager) Begin(socket bool) (func(), bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.phase == "restarting" && m.cancel != nil {
		return nil, false
	}
	if socket {
		m.sockets++
	} else {
		m.transfers++
	}
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if socket {
			m.sockets--
		} else {
			m.transfers--
		}
		m.idle = time.Now()
		if m.scheduled() && m.sockets+m.transfers == 0 {
			m.signal()
		}
	}, true
}

func (m *Manager) available(now time.Time) bool {
	return m.sockets+m.transfers == 0 && !now.Before(m.idle.Add(quiet))
}

// With automatic upgrades disabled there is no timer and no network work.
func (m *Manager) schedule() {
	for {
		m.mu.Lock()
		var timer *time.Timer
		var tick <-chan time.Time
		if m.saved.Auto && m.disabled == "" && m.cancel == nil {
			due := m.next
			if m.scheduled() && m.sockets+m.transfers == 0 {
				if t := m.idle.Add(quiet); t.Before(due) {
					due = t
				}
			}
			timer = time.NewTimer(time.Until(due))
			tick = timer.C
		}
		m.mu.Unlock()
		select {
		case <-m.ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case <-m.wake:
			if timer != nil {
				timer.Stop()
			}
		case <-tick:
			m.mu.Lock()
			m.onTimer(time.Now())
			m.mu.Unlock()
		}
	}
}
func (m *Manager) onTimer(now time.Time) {
	if !m.saved.Auto || m.disabled != "" || m.cancel != nil {
		return
	}
	if !now.Before(m.next) {
		m.startCheck(true)
	} else if m.scheduled() && m.available(now) {
		m.startInstall(true)
	}
}

func (m *Manager) policy(enabled bool) error {
	if m.disabled != "" || m.install == nil || m.phase == "restarting" {
		return errUnmanaged
	}
	next := m.saved
	next.Auto = enabled
	if err := m.install.write(next); err != nil {
		return err
	}
	m.saved = next
	if !enabled && m.automatic && m.cancel != nil {
		m.cancel()
	}
	if enabled && m.cancel == nil && (m.checked.IsZero() || !time.Now().Before(m.next)) {
		// Return the checking state in the same response so an open About
		// panel follows the first automatic check without idle polling.
		m.startCheck(true)
	}
	m.signal()
	return nil
}

func (m *Manager) begin(phase string, auto bool) context.Context {
	ctx, cancel := context.WithCancel(m.ctx)
	m.cancel = cancel
	m.phase, m.automatic, m.message, m.received = phase, auto, "", 0
	return ctx
}
func (m *Manager) end() {
	m.cancel()
	m.cancel = nil
	m.automatic = false
	m.signal()
}

func (m *Manager) startCheck(auto bool) {
	ctx := m.begin("checking", auto)
	m.candidate = release{}
	go func() {
		r, err := m.source.latest(ctx)
		m.mu.Lock()
		defer m.mu.Unlock()
		defer m.end()
		if ctx.Err() != nil {
			m.phase = "idle"
			return
		}
		if err != nil {
			m.phase, m.message = "error", err.Error()
			m.next = time.Now().Add(time.Hour)
			return
		}
		m.candidate = r
		m.checked = time.Now()
		m.next = m.checked.Add(interval)
		m.saved.Checked = m.checked.UnixMilli()
		if m.saved.Auto && m.install != nil && m.install.write(m.saved) != nil {
			m.disabled = errLocal.Error()
		}
		if r.id() == "" {
			m.phase = "current"
		} else {
			m.phase = "available"
			if m.saved.Failed == r.id() {
				m.message = "上次安装失败，请手动重试"
			}
		}
	}()
}

func (m *Manager) startInstall(auto bool) {
	ctx := m.begin("downloading", auto)
	r := m.candidate
	go func() {
		err := m.installRelease(ctx, r, auto)
		m.mu.Lock()
		defer m.mu.Unlock()
		defer m.end()
		// A successful switch replaces this process and never reaches this point.
		if m.ctx.Err() != nil {
			return // A new process may already own the journal.
		}
		m.saved.Pending = nil
		if ctx.Err() != nil {
			m.phase, m.message = "available", "已取消下载"
		} else if errors.Is(err, errBusy) {
			m.phase, m.message = "available", err.Error()
		} else {
			m.phase, m.message = "error", err.Error()
			// A transient channel failure says nothing about the package.
			if errors.Is(err, errNetwork) || errors.Is(err, errThrottled) || errors.Is(err, errStale) {
				m.candidate = release{}
				m.next = time.Now().Add(time.Hour)
			} else {
				m.saved.Failed = r.id()
			}
		}
		if m.install.write(m.saved) != nil {
			m.disabled = errLocal.Error()
		}
	}()
}

var errBusy = errors.New("正在使用工作区，请稍后再升级")

func (m *Manager) installRelease(ctx context.Context, r release, auto bool) error {
	// Revalidate the exact identity shown to the user, including checksums,
	// before downloading. A changed or withdrawn release needs a new check.
	fresh, err := m.source.latest(ctx)
	if err != nil {
		return err
	}
	if fresh != r {
		return errStale
	}
	if err = m.source.verifyManifest(ctx, r); err != nil {
		return err
	}
	d := m.install
	archive, err := m.source.download(ctx, r, d.work, func(n int64) {
		m.mu.Lock()
		m.received = n
		m.mu.Unlock()
	})
	if err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	m.mu.Lock()
	m.phase = "verifying"
	m.mu.Unlock()
	p, err := d.prepare(ctx, r, archive)
	if err != nil {
		return err
	}
	defer os.RemoveAll(p.stage)
	if err := m.beginSwitch(ctx, &p.attempt, auto); err != nil {
		return err
	}
	_ = os.Remove(archive)
	return d.activate(p)
}

// This check and closing admission to new requests must be atomic. Someone
// may have opened a workspace or started a transfer during a slow download.
func (m *Manager) beginSwitch(ctx context.Context, attempt *pending, auto bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ctx.Err() != nil || m.transfers != 0 || auto && (!m.saved.Auto || !m.available(time.Now())) {
		return errBusy
	}
	next := m.saved
	next.Pending = attempt
	if err := m.install.write(next); err != nil {
		return err
	}
	m.saved = next
	m.phase = "restarting"
	return nil
}
