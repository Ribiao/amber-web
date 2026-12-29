# Amber Web

[![CI](https://github.com/Ribiao/amber-web/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Ribiao/amber-web/actions/workflows/ci.yml) · [构建、演练与发布](deploy/ci/README.md)

在浏览器里连接自己的电脑。Amber Web 提供终端、工作区和文件管理，终端程序由 [Herdr Core（hc）](https://github.com/herdrdev/herdr-core) 独立运行。关闭网页或升级 Amber Web 后，可以重新接入同一个 HC 会话。

电脑端底栏显示 Amber Web 所在主机的 CPU、内存和系统盘使用率。将鼠标停在内存或磁盘上可查看已用和总容量。页面可见时约每 5 秒更新，CPU 首次读数需要两次采样。窗口变窄时先隐藏用量条，空间不足时整组收起。手机和后台页面不请求这些数据。

[下载安装包](https://github.com/Ribiao/amber-web/releases/latest) · [部署与回退](deploy/README.md) · [操作手册](design/web/README.md) · [构建参数](deploy/README.md#ci-构建版本) · [前端开发和测试](web-terminal/README.md)

> **仓库迁移提示**　1.0.0 及更早版本使用旧更新地址，无法跟随仓库迁移。请在新版发布后，从本仓库的 Releases 手动安装一次新版，保留原配置。

> **默认入口免登录。** 本机和 NetBird 入口只适用于可信设备，请勿转发到公网。1.0.0 起可选用[独立的 HTTPS 扫码入口](deploy/README.md#独立扫码入口)，需要支持配对的 Amber Android。每台获准设备都能操作运行账号的终端和文件。推荐使用普通系统账号。

## 快速开始

在目标电脑安装 HC，运行 `hc --version` 确认可用。通过 NetBird 访问时，在两端登录 NetBird。发布包不包含 HC、NetBird、登录凭据或个人设置。请用同一版本的 `SHA256SUMS` 核对下载文件。

| 平台 | 发布包 | 启动方式 |
| --- | --- | --- |
| Windows x64 | `amber-web-windows-amd64.zip` | 解压后在普通桌面 PowerShell 运行 `.\windows.ps1 Install -StartAtLogon`，详见 [Windows 安装](deploy/README.md#windows) |
| macOS Apple 芯片 | `amber-web-darwin-arm64.zip` | 解压得到 `Amber Web.app`，使用本地临时签名，未经公证。也可以按 [macOS 说明](deploy/README.md#macos) 从源码构建 |
| Linux x64 / ARM64 | `amber-web-linux-amd64.tar.gz` 或 `amber-web-linux-arm64.tar.gz` | 解压后运行 `./amber-web`。参阅 [Linux 部署](deploy/README.md#linux) |

默认在 IPv4 回环地址和本机活动的 NetBird IPv4 分别监听 TCP 1469。用浏览器打开[本机工作区](http://127.0.0.1:1469/) 或在已授权的其他设备上打开 `http://<电脑的 NetBird IPv4>:1469/`。本机入口在 NetBird 离线时仍能使用。端口和地址均可在 [TOML](tunnel/cmd/amber-web/amber-web.example.toml) 中调整。同一台 Amber Web 上的工作区分组由服务器保存。原有浏览器的目录、标签别名和偏好按站点保留。

## 日常使用

- **工作区**　绑定项目目录，一键新建 Shell、Codex、Claude、Kimi 或 agy 终端。可以切换标签、重命名和调整分组。结束远端程序需单独确认。旧版用户可在已有分组的浏览器侧栏点「导入本机分组」，确认后与其他已授权设备共享。
- **系统代理**　macOS 和 Windows 上，新建的 Agent 和更新下载可读取当前用户的静态 HTTP/HTTPS 代理。HC 已配置代理的 Agent 保留原设置。支持常见域名和 IP 绕过规则，具体匹配由各 CLI 决定。不会执行 PAC 脚本，也不会更改系统设置、Shell 或已运行的进程。
- **对话视图**　新建 Codex、Claude 或 Kimi 时，默认打开「对话」，也可以选「终端」。分屏直接打开终端。已有标签可点右上角对话图标，或右键、长按标签选择「查看对话」。切回终端不会结束程序。电脑按 Enter 发送、Shift + Enter 换行，手机点箭头发送。审批、命令和工具详情在终端处理。
  - 消息按 UTF-8 计算，单条最多 16 KiB。点发送箭头旁的 `/` 或输入 `/` 查看命令。只输入 `/` 后按回车不会执行命令。点选命令或用方向键选中后按回车即可执行。只有一个匹配项时可以直接按回车，例如在 Codex 输入 `/res` 后按回车会打开 `/resume` 选择器。带参数和其他命令请在终端执行。Windows 上优先使用当前用户安装的 Kimi Code 独立程序。
  - 支持 Codex 分页分支记录。仅在能核对父会话、账号、目录与分支边界时显示分叉前的近期历史。原会话后续消息不会加入分支。
  - 视图读取当前账号默认目录中能与前台进程唯一匹配的主会话。只显示最近 2 MiB 原始记录内的最多 100 条消息、128 KiB 正文，不另存聊天记录。模型回复本身可能包含敏感信息。
  - 在同一页面切换标签或回到终端时，草稿、阅读位置和发送提示仅暂存在内存中。切回对话并确认是同一会话后恢复。未确认送达时请先核对终端，Amber 不会自动重发。关闭标签、刷新页面或更换会话会清空草稿。
  - 从两个入口新建 Codex 都使用 `--no-daemon`。若切换会话后同时存在多个交互会话、旧版 Kimi 缺少在线标记，或通过 Shell 间接启动而无法安全发送，请继续使用终端。agy 仅支持终端。
- **终端标签**　每个标签保留终端编号和状态灯。支持的 Agent 显示产品图标，其他程序显示短名。电脑悬停查看名称，右键打开菜单。手机长按标签打开菜单，可以新建终端、重命名、移动或关闭标签。
- **网页标题**　在「设置 → 外观 → 服务器名称」命名。浏览器标签显示「服务器名称 · 工作区名称」，同一工作区内切换终端时标题保持不变。
- **分屏**　电脑上将标签拖到终端边缘，或点右上角的分屏按钮，在同一标签内最多并排查看四个终端。手机点标签里的 `1/3` 切换，平板根据可用空间自动调整。[查看分屏操作](design/web/README.md#终端分屏)
- **终端**　Ghostty 渲染、Kitty 静态图像、输入法预编辑、滚轮速度和常用按键。桌面侧栏可调宽度，手机抽屉覆盖在终端上方。按键收到实际回显后优先绘制，大量输出自动分批，远程终端可协商 Zstd 流式压缩。
- **文件**　从项目目录开始浏览，支持预览、下载、断点续传和目录选择。普通上传需确认目标且不覆盖同名文件。终端截图保存在对应项目的 `.amber/screenshots/`，建议将其加入项目的忽略规则。
- **版本与更新**　在「设置 → 关于」查看版本、检查 GitHub 正式版并确认升级。自动升级默认关闭，可按服务器开启。0.9.0 需要先[手动安装一次支持更新的版本](deploy/README.md#在网页中升级)。

## 从源码运行

使用 Go 1.26 或兼容工具链，在仓库根目录执行以下命令。Web 资源随程序嵌入。

```sh
cd tunnel
go mod download
go test ./...
go run ./cmd/amber-web --local-only
```

服务入口在 `tunnel/cmd/amber-web/`，HC 接口和工作区服务分别位于 `tunnel/hc/` 与 `tunnel/internal/desktop/`，Web 前端位于 `tunnel/internal/desktop/ui/`。打包脚本及部署工具见 `deploy/`。

## 开源许可

Amber Web 自有源代码采用 [Apache License 2.0](LICENSE)（`Apache-2.0`）。第三方代码、依赖和品牌标识保留各自的许可及权利。分发包内的 `LICENSE-amber` 包含本项目的许可证全文。

## 第三方组件

Ghostty、ghostty-web、二维码组件和 Zstandard 的许可文件随 [前端资源](tunnel/internal/desktop/ui/) 提供。可执行发布包还附带 Go 运行时与直接依赖的许可说明。仓库仅包含 Amber Web 及相关构建、测试、部署文件。
