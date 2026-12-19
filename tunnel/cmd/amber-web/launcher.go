package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

const label = "local.amber.web.service"

func openApp(o options, exe string, args []string) error {
	if runtime.GOOS != "darwin" {
		return errors.New("-open 仅支持 macOS，其他平台请直接以前台方式启动")
	}
	r, err := o.inspect()
	if err != nil {
		return err
	}
	if !r.complete() {
		if _, err = os.Stat(o.path); os.IsNotExist(err) {
			if err = createConfig(o.path); err != nil {
				return err
			}
		}
		// Pass through CLI overrides and use the absolute config path under launchd.
		launch := []string{"submit", "-l", label, "--", exe}
		launch = append(launch, args...)
		launch = append(launch, "-config", o.path, "-open=false")
		if exec.Command("/bin/launchctl", "print", fmt.Sprintf("gui/%d/%s", os.Getuid(), label)).Run() != nil {
			if output, err := exec.Command("/bin/launchctl", launch...).CombinedOutput(); err != nil {
				return fmt.Errorf("启动 Amber Web 失败 %w %s", err, output)
			}
		}
		for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); {
			ok := true
			if o.local {
				ok = status("127.0.0.1", o.Listen.Port).Ready
			}
			if r.Remote != nil && r.Remote.URL != "" {
				ip := strings.Split(strings.TrimPrefix(r.Remote.URL, "http://"), ":")[0]
				ok = ok && status(ip, o.Listen.Port).Ready
			}
			if r.External != nil {
				ok = ok && status("127.0.0.1", o.External.Port).Ready
			}
			if ok {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		r, err = o.inspect()
		if err != nil {
			return err
		}
	}
	if r.Local != nil && !r.Local.Ready {
		return errors.New("本机入口未就绪，修改配置后请重启服务")
	}
	if r.External != nil && r.Local == nil && (r.Remote == nil || !r.Remote.Ready) {
		if !r.External.Ready {
			return errors.New("公网入口未就绪")
		}
		return exec.Command("/usr/bin/open", r.External.URL).Run()
	}
	if r.Remote == nil {
		return exec.Command("/usr/bin/open", r.Local.URL).Run()
	}
	if !r.Remote.Ready && r.Local == nil {
		return errors.New("NetBird 监听未就绪，请检查网络和端口")
	}
	var choices []string
	message := "Amber Web"
	if r.Local != nil {
		message += "\\n本机  " + r.Local.URL
		choices = append(choices, `"本机打开"`)
	}
	if r.Remote.Ready {
		message += "\\nNetBird  " + r.Remote.URL
		choices = append(choices, `"复制地址"`)
	} else {
		message += "\\n正在等待 NetBird 入口"
	}
	dialog := exec.Command("/usr/bin/osascript")
	// Only generated IPv4 URLs and integer ports appear in the dialog.
	dialog.Stdin = strings.NewReader(fmt.Sprintf(`set choice to display dialog "%s" buttons {"关闭",%s} default button "关闭" with title "Amber Web"
if button returned of choice is "复制地址" then set the clipboard to "%s"
return button returned of choice
`, message, strings.Join(choices, ","), r.Remote.URL))
	choice, err := dialog.Output()
	if err != nil {
		return err
	}
	if strings.TrimSpace(string(choice)) == "本机打开" && r.Local != nil {
		return exec.Command("/usr/bin/open", r.Local.URL).Run()
	}
	return nil
}
