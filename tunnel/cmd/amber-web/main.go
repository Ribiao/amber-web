// Amber Web serves HC on independently scoped HTTP listeners.
package main

import (
	"amber/internal/access"
	"amber/internal/desktop"
	"amber/internal/localcore"
	"amber/internal/meshnet"
	"amber/internal/sysproxy"
	"amber/internal/update"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "-hc-proxy-environment" {
		_ = json.NewEncoder(os.Stdout).Encode(sysproxy.Environment())
		return
	}
	boot := update.TakeBootToken()
	if err := run(os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		if recoverErr := update.RollbackBoot(boot); recoverErr != nil {
			log.Print(recoverErr)
		}
		log.Fatal(err)
	}
}

func run(args []string) error {
	if len(args) > 0 && args[0] == "auth" {
		return control(args[1:])
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	o, f, err := parse(args, filepath.Base(filepath.Dir(exe)) == "MacOS")
	if err != nil {
		return err
	}
	switch {
	case f.versionJSON:
		return json.NewEncoder(os.Stdout).Encode(desktop.CurrentVersion())
	case f.version:
		v := desktop.CurrentVersion()
		fmt.Printf("Amber Web %s (build %s) %s/%s\n", v.Version, v.Build, v.OS, v.Arch)
		return nil
	case f.print:
		fmt.Print(template)
		return nil
	case f.init:
		if err := createConfig(o.path); err != nil {
			return err
		}
		fmt.Println(o.path)
		return nil
	case f.check || f.status:
		report, err := o.inspect()
		if writeErr := json.NewEncoder(os.Stdout).Encode(report); writeErr != nil {
			return writeErr
		}
		if err != nil {
			return err
		}
		if f.status && !report.complete() {
			return errors.New("一个或多个入口未就绪")
		}
		return nil
	case f.open:
		return openApp(o, exe, args)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if runtime.GOOS == "windows" {
		if err := localcore.Start(ctx, o.HC.Executable, o.HC.Session); err != nil {
			return err
		}
	}
	o.updates = desktop.Updates(ctx, o.path)
	return serve(ctx, o)
}

type endpointStatus struct {
	URL   string `json:"url,omitempty"`
	Ready bool   `json:"ready"`
	Error string `json:"error,omitempty"`
}
type report struct {
	Path     string          `json:"config"`
	Port     int             `json:"port"`
	HC       string          `json:"hc"`
	Session  string          `json:"session,omitempty"`
	Local    *endpointStatus `json:"local,omitempty"`
	External *endpointStatus `json:"external,omitempty"`
	Remote   *endpointStatus `json:"netbird,omitempty"`
}

func (r report) complete() bool {
	return (r.External == nil || r.External.Ready) && (r.Local == nil || r.Local.Ready) && (r.Remote == nil || r.Remote.Ready)
}
func status(ip string, port int) *endpointStatus {
	return &endpointStatus{URL: "http://" + net.JoinHostPort(ip, strconv.Itoa(port)) + "/", Ready: desktop.Ready(ip, port)}
}
func (o options) inspect() (report, error) {
	r := report{Path: o.path, Port: o.Listen.Port, HC: o.HC.Executable, Session: o.HC.Session}
	if o.External.Enabled {
		r.External = &endpointStatus{URL: o.External.Origin + "/", Ready: desktop.Ready("127.0.0.1", o.External.Port)}
	}
	if o.local {
		r.Local = status("127.0.0.1", r.Port)
	}
	if o.remote {
		network, err := meshnet.Discover()
		if err != nil {
			r.Remote = &endpointStatus{Error: err.Error()}
			if !o.local && !o.External.Enabled {
				return r, err
			}
		} else {
			if err = o.checkIP(network.IP()); err != nil {
				r.Remote = &endpointStatus{Error: err.Error()}
				return r, err
			}
			r.Remote = status(network.IP(), r.Port)
		}
	}
	return r, nil
}
func (o options) checkIP(ip string) error {
	if o.pinned != "" && ip != o.pinned {
		return fmt.Errorf("指定的 NetBird IPv4 %s 与当前地址 %s 不符", o.pinned, ip)
	}
	if ip == o.Listen.Peer {
		return errors.New("listen.peer 不能是本机的 NetBird 地址")
	}
	return nil
}
func (o options) listener() desktop.Listener {
	return desktop.Listener{Auth: o.auth, HC: o.HC.Executable, Session: o.HC.Session, Port: o.Listen.Port, Releases: o.Files.Releases, Updates: o.updates, Panes: o.panes, Workspaces: o.workspaces}
}

func serve(parent context.Context, o options) error {
	o.panes = desktop.NewPaneGroups(o.HC.Session, o.Listen.Port)
	o.workspaces = desktop.NewWorkspaces(o.HC.Session, o.Listen.Port)
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	results := make(chan error, 3)
	count := 0
	if o.External.Enabled {
		var err error
		o.auth, err = access.Open(o.path, o.External.Origin, o.External.Hours)
		if err != nil {
			return err
		}
		external, err := o.listener().External(ctx, o.External.Port)
		if err != nil {
			return fmt.Errorf("公网入口 %w", err)
		}
		count++
		go func() { results <- external() }()
	}
	if o.local {
		local, err := o.listener().Local(ctx)
		if err != nil {
			return fmt.Errorf("本机监听失败 %w", err)
		}
		count++
		go func() { results <- local() }()
	}
	if o.remote {
		count++
		go func() { results <- serveMesh(ctx, o, findMesh, 30*time.Second) }()
	}
	var failures []error
	for range count {
		if err := <-results; err != nil {
			failures = append(failures, err)
		}
		cancel()
	}
	return errors.Join(failures...)
}

// A missing or replaced tunnel must never stop a healthy local listener.
// Recheck the interface in-process, running netbird status only to discover
// a new binding. Keep the OS-specific socket policy in meshnet.
type meshBinding struct {
	current func() bool
	serve   func() error
}
type meshFinder func(context.Context, options) (meshBinding, error)

func findMesh(ctx context.Context, o options) (meshBinding, error) {
	network, err := meshnet.Discover()
	if err != nil {
		return meshBinding{}, err
	}
	if err = o.checkIP(network.IP()); err != nil {
		return meshBinding{}, err
	}
	l := o.listener()
	l.Peer = o.Listen.Peer
	start, err := l.NetBird(ctx, network)
	if err != nil {
		return meshBinding{}, err
	}
	return meshBinding{current: network.Current, serve: start}, nil
}
func serveMesh(ctx context.Context, o options, find meshFinder, interval time.Duration) error {
	delay := min(2*time.Second, interval)
	last := ""
	for ctx.Err() == nil {
		lifetime, stop := context.WithCancel(ctx)
		binding, err := find(lifetime, o)
		if err != nil {
			stop()
			if ctx.Err() != nil {
				break
			}
			if err.Error() != last {
				log.Printf("NetBird 入口等待重试，%v", err)
				last = err.Error()
			}
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(delay):
			}
			delay = min(delay*2, 2*interval)
			continue
		}
		delay = min(2*time.Second, interval)
		last = ""
		result := make(chan error, 1)
		go func() { result <- binding.serve() }()
		ticker := time.NewTicker(interval)
		monitoring := true
		for monitoring {
			select {
			case <-ctx.Done():
				monitoring = false
			case err := <-result:
				ticker.Stop()
				stop()
				return err
			case <-ticker.C:
				if !binding.current() {
					monitoring = false
				}
			}
		}
		ticker.Stop()
		stop()
		if err := <-result; err != nil {
			return err
		}
	}
	return nil
}
