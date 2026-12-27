package main

import (
	"amber/hc"
	"amber/internal/access"
	"amber/internal/desktop"
	"amber/internal/meshnet"
	"amber/internal/update"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/BurntSushi/toml"
)

//go:embed amber-web.example.toml
var example string

var template = defaultConfig(runtime.GOOS)

// A Windows machine can already have a default core owned by a different
// logon token. Give new deployments their own named core. A user-supplied
// TOML without a session keeps the official HC default on every platform.
func defaultConfig(platform string) string {
	if platform == "windows" {
		return strings.Replace(example, "[hc]", "[hc]\nsession = \"amber-web\"", 1)
	}
	return example
}

type config struct {
	External struct {
		Enabled bool   `toml:"enabled"`
		Port    int    `toml:"port"`
		Origin  string `toml:"origin"`
		Hours   int    `toml:"session_hours"`
	} `toml:"external"`
	Listen struct {
		Addresses []string `toml:"addresses"`
		Port      int      `toml:"port"`
		Peer      string   `toml:"peer"`
	} `toml:"listen"`
	HC struct {
		Executable string `toml:"executable"`
		Session    string `toml:"session"`
	} `toml:"hc"`
	Files struct {
		Releases string `toml:"releases"`
	} `toml:"files"`
}

type options struct {
	auth *access.Manager
	config
	panes         *desktop.PaneGroups
	workspaces    *desktop.Workspaces
	updates       *update.Manager
	path          string
	local, remote bool
	pinned        string
}

func configPath() (string, error) {
	if path := os.Getenv("AMBER_WEB_CONFIG"); path != "" {
		return filepath.Abs(path)
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	name := "Amber Web"
	if runtime.GOOS == "linux" {
		name = "amber-web"
	}
	return filepath.Join(dir, name, "amber-web.toml"), nil
}

func createConfig(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(template)
	return errors.Join(err, f.Close())
}

func decodeConfig(contents string) (config, error) {
	var c config
	c.Listen.Port = 1469
	c.External.Port = 1470
	c.External.Hours = 4
	meta, err := toml.Decode(contents, &c)
	if err != nil {
		return c, err
	}
	if extra := meta.Undecoded(); len(extra) > 0 {
		return c, fmt.Errorf("未知配置项 %q", extra[0].String())
	}
	return c, nil
}

func loadConfig(path string, required bool) (config, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && !required {
		return decodeConfig(template)
	}
	if err != nil {
		return config{}, err
	}
	c, err := decodeConfig(string(data))
	if err != nil {
		return c, fmt.Errorf("%s %w", path, err)
	}
	return c, nil
}

func absolute(path string) (string, error) {
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		path = filepath.Join(home, path[2:])
	}
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("请使用绝对路径或以 ~/ 开头的路径 %q", path)
	}
	return filepath.Clean(path), nil
}

func hcPath(path string) (string, error) {
	if path != "" {
		bin, err := absolute(path)
		if err != nil {
			return "", err
		}
		if bin, err = exec.LookPath(bin); err != nil {
			return "", fmt.Errorf("hc 无法执行 %w", err)
		}
		return bin, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	candidates := []string{filepath.Join(home, ".local/bin/hc"), "hc", "/opt/homebrew/bin/hc", "/usr/local/bin/hc", "/usr/bin/hc"}
	if runtime.GOOS == "windows" {
		candidates = []string{"hc.exe"}
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			candidates = append([]string{filepath.Join(local, "Programs", "herdr-core", "hc.exe")}, candidates...)
		}
	}
	for _, candidate := range candidates {
		if bin, err := exec.LookPath(candidate); err == nil && filepath.IsAbs(bin) {
			return bin, nil
		}
	}
	return "", errors.New("找不到 hc，请设置 hc.executable")
}

func (o *options) validate() error {
	if o.Listen.Port < 1 || o.Listen.Port > 65535 {
		return errors.New("listen.port 必须在 1 到 65535 之间")
	}
	if o.External.Enabled {
		if err := access.Validate(o.External.Origin, o.External.Hours); err != nil {
			return err
		}
		if o.External.Port < 1 || o.External.Port > 65535 || o.External.Port == o.Listen.Port {
			return errors.New("external.port 必须使用独立有效端口")
		}
	}
	if len(o.Listen.Addresses) == 0 && !o.External.Enabled {
		return errors.New("请在 listen.addresses 指定至少一个监听地址")
	}
	o.local, o.remote, o.pinned = false, false, ""
	for _, value := range o.Listen.Addresses {
		switch value {
		case "localhost", "127.0.0.1":
			if o.local {
				return errors.New("重复的本机监听地址")
			}
			o.local = true
		default:
			if value != "netbird" && !meshnet.Address(value) {
				return fmt.Errorf("无效监听地址 %q，请使用 localhost、127.0.0.1、netbird 或本机 NetBird IPv4", value)
			}
			if o.remote {
				return errors.New("只能配置一个 NetBird 监听地址")
			}
			o.remote = true
			if value != "netbird" {
				o.pinned = value
			}
		}
	}
	if p := o.Listen.Peer; p != "" && (!o.remote || !meshnet.Address(p) || p == o.pinned) {
		return errors.New("listen.peer 需要有效的 NetBird 对端地址和远程监听")
	}
	if !hc.ValidLocalSession(o.HC.Session) {
		return errors.New("无效的 hc.session")
	}
	bin, err := hcPath(o.HC.Executable)
	if err != nil {
		return err
	}
	o.HC.Executable = bin
	if o.Files.Releases != "" {
		dir, err := absolute(o.Files.Releases)
		if err != nil {
			return err
		}
		if st, err := os.Lstat(dir); err != nil || !st.IsDir() || filepath.Base(dir) != "dist" {
			return fmt.Errorf("files.releases 应指向现有的 dist 目录 %q", dir)
		}
		o.Files.Releases = dir
	}
	return nil
}

type flags struct {
	version, versionJSON                            bool
	path, addresses, bin, session, peer             string
	port                                            int
	local, remote, open, init, check, status, print bool
}

func parse(args []string, bundle bool) (options, flags, error) {
	var o options
	var f flags
	defaultPath, err := configPath()
	set := flag.NewFlagSet("amber-web", flag.ContinueOnError)
	set.BoolVar(&f.version, "version", false, "显示 Amber Web 版本并退出")
	set.BoolVar(&f.versionJSON, "version-json", false, "以 JSON 输出构建信息并退出")
	set.StringVar(&f.path, "config", defaultPath, "TOML 配置路径，可用 AMBER_WEB_CONFIG 指定")
	set.BoolVar(&f.init, "init-config", false, "写入默认 TOML，不替换已有文件")
	set.BoolVar(&f.print, "print-config", false, "打印 TOML 示例")
	set.BoolVar(&f.check, "check-config", false, "检查配置，并输出解析后的监听信息")
	set.BoolVar(&f.status, "status", false, "检查每个监听是否就绪，输出 JSON")
	set.StringVar(&f.addresses, "listen", "", "临时覆盖地址，多个地址用逗号分隔")
	set.IntVar(&f.port, "port", 0, "临时覆盖 TCP 端口")
	set.BoolVar(&f.local, "local-only", false, "仅监听本机 IPv4 回环地址")
	set.BoolVar(&f.remote, "netbird-only", false, "仅使用 NetBird 监听")
	set.BoolVar(&f.open, "open", bundle && len(args) == 0, "在 macOS 当前登录会话启动服务并显示地址")
	set.String("assets", "", "兼容旧的启动参数，资源已内嵌")
	set.StringVar(&f.bin, "hc", "", "hc 路径")
	set.StringVar(&f.session, "session", "", "HC 会话")
	set.StringVar(&f.peer, "peer", "", "仅允许指定的 NetBird IPv4")
	if err := set.Parse(args); err != nil {
		return o, f, err
	}
	if set.NArg() > 0 {
		return o, f, fmt.Errorf("多余参数 %q", set.Arg(0))
	}
	actions := 0
	for _, enabled := range []bool{f.open, f.init, f.check, f.status, f.print, f.version, f.versionJSON} {
		if enabled {
			actions++
		}
	}
	if actions > 1 {
		return o, f, errors.New("请每次只选择一个操作")
	}
	if f.version || f.versionJSON {
		return o, f, nil
	}
	if err != nil {
		return o, f, err
	}
	if f.path == "" {
		return o, f, errors.New("配置路径不能为空")
	}
	o.path, err = filepath.Abs(f.path)
	if err != nil || f.print || f.init {
		return o, f, err
	}
	visited := map[string]bool{}
	set.Visit(func(fl *flag.Flag) { visited[fl.Name] = true })
	o.config, err = loadConfig(o.path, visited["config"] || os.Getenv("AMBER_WEB_CONFIG") != "")
	if err != nil {
		return o, f, err
	}
	if (f.local && f.remote) || ((f.local || f.remote) && visited["listen"]) {
		return o, f, errors.New("监听参数冲突")
	}
	if visited["port"] {
		o.Listen.Port = f.port
	}
	if visited["listen"] {
		o.Listen.Addresses = strings.Split(f.addresses, ",")
		for i := range o.Listen.Addresses {
			o.Listen.Addresses[i] = strings.TrimSpace(o.Listen.Addresses[i])
		}
	}
	if f.local || f.remote {
		o.External.Enabled = false
	}
	if f.local {
		o.Listen.Addresses = []string{"localhost"}
		o.Listen.Peer = ""
	}
	if f.remote {
		ip := "netbird"
		for _, v := range o.Listen.Addresses {
			if meshnet.Address(v) {
				ip = v
			}
		}
		o.Listen.Addresses = []string{ip}
	}
	if visited["peer"] {
		o.Listen.Peer = f.peer
	}
	if visited["hc"] {
		o.HC.Executable = f.bin
	}
	if visited["session"] {
		o.HC.Session = f.session
	}
	err = o.validate()
	return o, f, err
}
