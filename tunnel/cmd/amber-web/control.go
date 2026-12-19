package main

import (
	"amber/internal/access"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/skip2/go-qrcode"
)

// The CLI addresses the live process, never edits its state out of band.
func control(args []string) error {
	if len(args) < 1 || (args[0] != "setup" && args[0] != "reset") {
		return errors.New("用法 amber-web auth setup 或 amber-web auth reset --confirm")
	}
	op := args[0]
	args = args[1:]
	if op == "reset" {
		if len(args) == 0 || args[0] != "--confirm" {
			return errors.New("重置将移除全部设备并撤销会话。请使用 auth reset --confirm")
		}
		args = args[1:]
	}
	o, _, e := parse(args, false)
	if e != nil {
		return e
	}
	if !o.External.Enabled {
		return errors.New("请配置并启动 external 入口")
	}
	key, e := os.ReadFile(filepath.Join(access.Directory(o.path), "control"))
	if e != nil {
		return e
	}
	addr := fmt.Sprintf("http://127.0.0.1:%d/auth/control", o.External.Port)
	r, e := http.NewRequest("POST", addr, strings.NewReader(`{"op":"`+op+`"}`))
	if e != nil {
		return e
	}
	r.Host = strings.TrimPrefix(o.External.Origin, "https://")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Forwarded-Proto", "https")
	r.Header.Set("Amber-Control", string(key))
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, e := client.Do(r)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	var reply struct{ QR string }
	if resp.StatusCode != 200 || json.NewDecoder(resp.Body).Decode(&reply) != nil || !strings.HasPrefix(reply.QR, "amber:1|pair|"+o.External.Origin+"|") {
		return errors.New("无法生成配对码，已有设备请使用手机分享，或确认重置")
	}
	qr, e := qrcode.New(reply.QR, qrcode.Medium)
	if e != nil {
		return e
	}
	fmt.Println("使用 Amber 扫码绑定，5 分钟内有效，仅限一次。请勿转发或留存。")
	fmt.Print(qr.ToSmallString(false))
	return nil
}
