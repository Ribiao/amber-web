package hc

import (
	"amber/internal/localcore"
	"amber/internal/sysproxy"
	"bufio"
	"context"
	"errors"
	"os"
	"time"
)

func ValidLocalSession(name string) bool { return name == "" || sessionName.MatchString(name) }

// Only the short-lived "hc connect" adapter belongs to the browser.
func (c *Client) ConnectLocal(bin, session string) error {
	if !ValidLocalSession(session) {
		return errors.New("无效的 HC 会话名")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	c.probe = func() (sysproxy.Inherited, error) { return localcore.ProxyEnvironment(c.ctx, bin, home, session) }
	cmd := localcore.Command(c.ctx, bin, home, session)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return err
	}
	if err = cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return err
	}
	context.AfterFunc(c.ctx, func() {
		in.Close()
		out.Close()
		cmd.Wait()
	})
	c.reader = bufio.NewReaderSize(out, 64<<10)
	c.writer = in
	timer := time.AfterFunc(10*time.Second, c.Close)
	defer timer.Stop()
	if err = c.hello(); err != nil {
		c.Close()
	}
	return err
}

func (c *Client) SubscribeLocal() error { return c.subscribe() }

// Only forward a change signal or a category. Events can contain command
// lines, paths and other data that don't belong in browser notifications.
func (c *Client) LocalChange() (address, kind string, err error) {
	for {
		var msg watchEvent
		if err = c.feed.decoder.Decode(&msg); err != nil {
			return
		}
		if notice := c.feed.apply(msg); notice != nil {
			return notice.Address, notice.Kind, nil
		}
		if msg.Method == "missed" {
			return "", "refresh", nil
		}
		if msg.Method == "event" {
			switch msg.Params.Type {
			case "created", "restarted", "removed", "status", "turn", "labels", "foreground", "title", "cwd", "finished", "lost":
				return msg.Params.Terminal, "refresh", nil
			}
		}
	}
}
