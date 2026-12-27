package desktop

import (
	"amber/hc"
	"context"
	"errors"
	"sync"
	"time"
)

// The mobile client and desktop bridge use fixed request IDs. A control
// connection therefore has exactly one request in flight. Never put an
// interactive attachment or an event reader on this stream.
type control struct {
	mu     sync.Mutex
	client *hc.Client
	idle   *time.Timer
}

func (p *control) release() {
	if p.idle != nil {
		p.idle.Stop()
		p.idle = nil
	}
	if p.client != nil {
		p.client.Close()
		p.client = nil
	}
}

func (s *server) request(parent context.Context, a action) (any, error) {
	if a.Op != "list" && a.Op != "new" && a.Op != "kill" && a.Op != "chat" {
		return nil, errors.New("不支持此操作")
	}
	ctx, cancel := context.WithTimeout(parent, 12*time.Second)
	defer cancel()
	p := &s.control
	p.mu.Lock()
	defer p.mu.Unlock()
	// Only a read can be retried on a broken idle pipe. Lost replies to
	// run / kill are ambiguous; never replay those requests.
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		reused := p.client != nil
		if p.idle != nil {
			p.idle.Stop()
			p.idle = nil
		}
		if !reused {
			p.client = hc.NewClient()
		}
		c := p.client
		stop := context.AfterFunc(ctx, c.Close)
		if !reused {
			if err := c.ConnectLocal(s.bin, s.session); err != nil {
				stop()
				p.release()
				return nil, errors.New("无法连接本机 HC")
			}
		}
		result, err := run(c, a)
		if !stop() || err != nil {
			p.release()
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if reused && (a.Op == "list" || a.Op == "chat") {
				continue
			}
			return nil, err
		}
		var timer *time.Timer
		timer = time.AfterFunc(90*time.Second, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			if p.idle == timer {
				p.release()
			}
		})
		p.idle = timer
		return result, nil
	}
}

type signal [2]string
type stream struct {
	client    *hc.Client
	ready     bool
	listeners map[chan signal]bool
}
type eventHub struct {
	mu     sync.Mutex
	active *stream
}

func (s *server) subscribe() (chan signal, func()) {
	hub := &s.events
	hub.mu.Lock()
	defer hub.mu.Unlock()
	q := make(chan signal, 32)
	if hub.active == nil {
		hub.active = &stream{client: hc.NewClient(), listeners: make(map[chan signal]bool)}
		go s.feed(hub.active)
	}
	feed := hub.active
	feed.listeners[q] = true
	if feed.ready {
		q <- signal{"", "ready"}
	}
	return q, func() {
		hub.mu.Lock()
		defer hub.mu.Unlock()
		delete(feed.listeners, q)
		if len(feed.listeners) == 0 && hub.active == feed {
			hub.active = nil
			feed.client.Close()
		}
	}
}

// Never hold up HC for a suspended browser. A subscriber falling behind
// reconnects and requests a current snapshot, not a replay of old alerts.
func (h *eventHub) publish(f *stream, msg signal) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.active != f {
		return false
	}
	if msg[1] == "ready" {
		f.ready = true
	}
	for q := range f.listeners {
		select {
		case q <- msg:
		default:
			delete(f.listeners, q)
			close(q)
		}
	}
	if len(f.listeners) == 0 {
		h.active = nil
		return false
	}
	return true
}

func (s *server) feed(f *stream) {
	h := &s.events
	c := f.client
	defer func() {
		c.Close()
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.active == f {
			h.active = nil
		}
		for q := range f.listeners {
			close(q)
		}
	}()
	timer := time.AfterFunc(15*time.Second, c.Close)
	defer timer.Stop()
	if c.ConnectLocal(s.bin, s.session) != nil || c.SubscribeLocal() != nil {
		return
	}
	timer.Stop()
	if !h.publish(f, signal{"", "ready"}) {
		return
	}
	for {
		addr, kind, err := c.LocalChange()
		if err != nil || !h.publish(f, signal{addr, kind}) {
			return
		}
	}
}
