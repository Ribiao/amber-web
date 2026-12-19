# Amber Web 部署与回滚

适用于 Amber Web 1.0.0 的部署方式。命令以项目根目录为起点。部署前先检查已有进程、正在传输的文件、目标账号和 NetBird 访问策略。升级或切换端口时，网页会短暂断开，HC 中的终端继续运行。

## 交给部署工具或 AI 的步骤

1. 使用拥有目标 HC 会话的普通登录用户。确认 `hc --version` 能运行，需要远程访问时再确认 `netbird status` 显示本机已连接及实际 IPv4。源码构建需要 Go 1.26 或兼容工具链。安装已有包无需 Go 或 Android 工具。
2. 查阅当前配置和监听。Mac 已安装时运行 `python3 deploy/macos.py status`。保留已有 TOML，包括自定义端口、应用路径、会话和指定对端。新机器默认选择 `localhost` 与 `netbird` 共用 TCP 1469。不要把另一台电脑的 NetBird IP 或目录复制到新主机。
3. 按下文安装或重启。端口冲突先定位占用者，选择其他空闲端口时同步更新书签、Android 和 NetBird 策略。不要直接终止占用端口的未知进程。
4. 分别验收本机和另一台已连接的设备。记录实际网址、配置路径、服务版本和回退方式。如果没有在线对端，明确记录远程链路待验。无需改 HC 官方协议、安装 SSH 服务或启动旧版 7822 Agent。

**访问权限跟随运行账号。** 默认两个入口都免登录。本机进程及获准访问的 NetBird 对端都能操作终端，读写账号可访问的数据，包括隐藏文件。设置 NetBird 策略时仅放行可信设备到服务端口。免登录入口使用 HTTP 和 WebSocket，严禁向其他网络转发。

## 独立扫码入口

默认关闭。以下配置适用于只有 HTTPS 域名的单机部署，未启用本机或 NetBird 免登录端口。混合部署可恢复默认 `listen.addresses`，两个端口必须不同。仅使用一个实例管理同一份配置。

```toml
[listen]
addresses = []

[external]
enabled = true
port = 1470
origin = "https://amber.example.com"
session_hours = 4
```

反向代理和 Amber 运行在同一台机器。为专用域名配置有效 TLS，在 HTTPS 虚拟主机中加入下面的 Nginx 配置。来源必须和地址栏完全一致，不带路径、尾斜线或默认端口。非标准端口要保留在 Host 中。不要缓存响应或记录敏感请求、凭据和下载地址。

```nginx
location = /auth/control { return 404; }
location / {
    proxy_pass http://127.0.0.1:1470;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Amber-Control "";
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 1d;
    proxy_buffering off;
    client_max_body_size 512M;
    access_log off;
}
```

1. 运行 `amber-web --check-config`，启动服务并检查 `amber-web --status` 的 `external` 字段。未登录访问 HTTPS 首页应显示扫码界面，访问 `/version.json` 应返回 401。首次配对前网页不能自助注册。
2. 在运行服务的账号下，通过可信终端或 SSH 执行 `amber-web auth setup`。自定义路径时在命令后附加 `-config /path/to/amber-web.toml`。用 Amber Android 的「扫码与设备」扫描配对码，核对域名。一次性配对码五分钟内有效，重新签发会替换上一次。请勿录屏、转发或把配对码留在日志里。
3. 电脑访问 HTTPS 首页，用已绑定手机扫描两分钟内有效的登录码，核对域名和六位数字再确认。配合 Android 0.21.8，已绑定手机会先请求预览，网页显示「已扫码」。此时尚未登录。拒绝请求或用倒计时旁的换码按钮更换二维码后，旧码失效。登录有效期为 1 至 24 个整小时，默认 4 小时，刷新或重开浏览器不会续期。离开公用电脑前请主动退出。服务重启后重新扫码，HC 任务独立运行。
4. 从工作区侧栏「设备」或「设置 → 关于 → 安全与访问」管理会话和设备。公网网页需用已绑定手机单独批准添加、移除和重置操作。免登录入口拥有管理权限。重置会移除所有设备、撤销所有会话并显示新配对码。丢失所有手机时通过 SSH 执行 `amber-web auth reset --confirm`。移除设备还需检查独立的 NetBird 放行策略。
5. 服务将设备公钥、名称和标识持久化在配置文件旁的 `amber-web.toml.auth/devices.json`。保留配置、该私有目录和相同 HTTPS 来源即可保留配对。请勿公开此目录或还原包含已撤销设备的过期备份。`control` 是每次启动更新的本机管理凭据。认证记录损坏会阻止启动，缺失时外部入口保持未配对。升级前先确认新版支持当前配置。

所有设备平权。持有 Shell 的人可以修改相同系统账号管理的文件和认证记录。只给互相信任的操作者授权。公共服务器建议仅启用独立扫码入口，避免其他本机进程通过免登录入口进入工作区。

## 监听配置

[完整模板](../tunnel/cmd/amber-web/amber-web.example.toml) 随可执行文件内嵌。以下最小配置适合作为首次部署的起点。

```toml
[listen]
addresses = ["localhost", "netbird"]
port = 1469
```

| 配置项 | 含义 |
| --- | --- |
| `listen.addresses` | 仅开启独立扫码入口时可以设为空数组。`localhost` 与 `127.0.0.1` 都表示同一个 IPv4 回环套接字，只写一个。`netbird` 从系统 NetBird 客户端和活动隧道网卡获取 IPv4。只需要一种入口时删去另一项 |
| 固定远程 IP | 把 `"netbird"` 换成本机实际 IP，例如 `"100.64.0.23"`。必须属于当前活动的 NetBird 网卡，地址不符时不会改绑其他网卡。仅支持回环和已确认的 NetBird IPv4，不接受 `0.0.0.0`、普通局域网或 IPv6 通配地址 |
| `listen.port` | 1 到 65535 的整数，缺省 1469。两个入口使用同一端口。建议选择当前账号能绑定且两侧均空闲的端口 |
| `listen.peer` | 可选，只允许一个指定的已连接 NetBird 对端，例如 `"100.64.0.25"`。不填时按已连接节点和 NetBird 组网策略放行。仅适用于远程入口 |
| `hc.executable` | 可选，填写绝对路径或 `~/.local/bin/hc`。默认查找 `~/.local/bin/hc`、`PATH` 及常见安装路径。后台服务的 PATH 可能与终端不同 |
| `hc.session` | 可选的 HC 会话名。Windows 首次生成的配置指定 amber-web。没有显式配置时，用户提供的 TOML 沿用 HC 默认会话。不会从启动终端继承 `HC_*` 环境变量 |
| `files.releases` | 可选，必须指向已有的真实 `dist` 目录，如 `"~/Projects/Amber/dist"`。只读的「Amber 安装包」入口展示版本目录内的 APK。留空时沿用旧版 `dist.path` 等发现方式。账号正常访问文件的范围不受该设置限制 |

NetBird 管理服务器和登录身份不写入这份 TOML。服务端使用这台电脑已经登录的系统客户端。浏览设备自行配置网络。

### 路径和命令行

优先级从高到低为 `-config`、`AMBER_WEB_CONFIG`、系统默认路径。任选一份配置，命令行字段在读入后覆盖对应项。显式指定的文件不存在会报错。未指定路径且系统文件不存在时，直接运行二进制使用内嵌默认值。部署工具首次安装会创建配置，后续保留。

- Windows 安装器使用 `%APPDATA%\Amber Web\amber-web.toml`。
- macOS 使用 `~/Library/Application Support/Amber Web/amber-web.toml`。
- Linux 二进制默认使用 `$XDG_CONFIG_HOME/amber-web/amber-web.toml`，未设置时使用 `~/.config/amber-web/amber-web.toml`。随附的 systemd 用户服务显式指定后一个路径。
- 直接运行二进制时，`-print-config` 输出模板，`-init-config` 独占创建文件，`-check-config` 校验配置并输出 JSON，`-status` 要求配置的入口均就绪。每次只指定一种操作。检查不启动服务。未知字段、错误类型、重复地址、无效路径均会报错。
- 临时覆盖可使用 `-listen localhost,netbird -port 1469`、`-local-only` 或 `-netbird-only`。三种地址选择方式互斥。另有 `-hc`、`-session` 和 `-peer`。正式部署应把选定值写入 TOML，修改后检查并重启。

双入口运行时，NetBird 暂时不可用不会中断本机服务。隧道正常时每 30 秒检查网卡，发现地址或网卡变化后重新绑定。尚无网卡时按 2 秒到 60 秒间隔退避重试。`-status` 若有入口未就绪会非零退出。`-check-config` 在双入口且暂缺隧道时仍能给出本机入口与远程错误，只有远程入口且隧道缺失时会报错。固定 IP 与实测地址不匹配时应先修正配置。

## CI 构建版本

正式发布和演练由 GitHub Actions 完成。日常改动通过 PR 合入，推送版本标签后再人工批准发布。具体步骤、校验和故障处理见[从 PR 到 GitHub Release](ci/README.md)。

Windows、macOS 和 Linux 打包脚本共用 [构建参数](../tunnel/cmd/amber-web/build-env.sh)。本地构建的默认版本和编号在 [version.go](../tunnel/internal/desktop/version.go)。一次发布的不同平台任务应传入同一组值。构建时只读取下列显式变量，用户的主机名、仓库路径和分支名不会出现在「关于」里。

| 环境变量 | 值 |
| --- | --- |
| `AMBER_VERSION` | 三段数字，例如 `0.9.0` 或 `v0.9.0`。会去掉开头的 v。 |
| `AMBER_BUILD` | 1 至 9 位正整数。建议使用该次发布的统一构建编号。 |
| `AMBER_COMMIT` | 可选的十六进制提交标识，允许 7 至 40 位或完整 64 位。只嵌入前 12 位，未提供时隐藏。 |

以下示例在 CI 中用发布标签、统一构建编号和提交 ID 替换示例值。打包不涉及网络凭据或目标机 TOML。macOS 包从实际编译出的程序生成 Info.plist。Linux 包清除归档者、组和扩展属性，使用压缩后的最终文件生成校验值。

```sh
export AMBER_VERSION=v1.0.0 AMBER_BUILD=50
export AMBER_COMMIT="$(git rev-parse --verify HEAD)"

# 生成 Windows x64 发布包，打包脚本需要 Python 3
deploy/build-windows.sh "$PWD/out/windows"

# 在 Mac 构建当前架构的发布包或直接构建应用
deploy/build-macos.sh "$PWD/out/mac"
tunnel/cmd/amber-web/build.sh "$PWD/out/Amber Web.app"
"$PWD/out/Amber Web.app/Contents/MacOS/AmberWeb" --version-json

# 在 Mac 或 Linux 构建两个 Linux 架构的包
deploy/build-linux.sh "$PWD/out/linux"
```

程序支持 `--version` 和 `--version-json`，无需 HC、NetBird 或配置文件即可核对安装包。部署后打开「设置 → 关于」，或从该机执行 `curl --noproxy '*' -fsS http://127.0.0.1:1469/version.json`，端口以实际配置为准。JSON 包含 `version`、`build`、可选 `commit`、`os`、`arch` 和前端资源标识 `assets`。同一组源码的前端标识可跨架构核对，服务端改动仍需核对版本与构建编号。

为更新客户端准备发布时，将四个最终压缩包放进同一目录，生成文件名为 `SHA256SUMS` 的汇总清单。不要把目录名、构建机路径或旧版本包写入清单。例如在这个目录执行以下命令。

```sh
shasum -a 256 amber-web-darwin-arm64.zip amber-web-windows-amd64.zip \
  amber-web-linux-amd64.tar.gz amber-web-linux-arm64.tar.gz > SHA256SUMS
shasum -a 256 -c SHA256SUMS
```

先把四个压缩包和清单上传到同一份 GitHub Release 草稿中，确认文件都已上传，再发布为最新正式版。标签使用 `v主版本.次版本.修订号`，必须和包内版本一致。客户端只接受更高的三段数字版本，单独增加构建号或重新上传相同版本不会触发安装。发布后可在 `tunnel` 下执行 `AMBER_TEST_RELEASES=1 go test -count=1 -run '^TestLivePackages$' -v ./internal/update` 验收。

## 在网页中升级

**从 0.9.0 迁移需要手动安装一次。** 按本页对应平台的步骤安装含更新组件的版本并刷新网页。只有按下表部署的实例能够自助安装。源码运行、临时目录中的程序和同一安装的其他实例仍可检查版本，无法替换正在使用的程序。

| 平台 | 托管位置 | 切换和回退 |
| --- | --- | --- |
| Windows x64 | 运行解压目录中的 `windows.ps1 Install`，安装在当前用户的 `%LOCALAPPDATA%\Programs\AmberWeb` | 沿用普通用户管理脚本并核对当前版本。新服务启动检查失败时重新启动原版，支持 `Rollback` |
| macOS Apple 芯片 | `~/Applications/Amber Web.app` | 检查应用签名和标识，原子交换整个应用，旧版保留在 `~/Applications/.amber-web-update/previous.app` |
| Linux x64 / ARM64 | `~/.local/bin/amber-web` | 在支持 `RENAME_EXCHANGE` 的文件系统上原子交换二进制，保留 `~/.local/bin/.amber-web-update/previous`。保留本机 systemd 单元或 BusyBox 启动脚本 |

在「设置 → 关于」点「检查更新」，选择新版并确认。操作权限与控制终端相同。一次只处理一个更新，安装时不打断正在进行的文件传输。下载由服务器执行，关掉网页不会取消已确认的升级。网络中断时自动重试，下载中断后保留按摘要标识的部分文件。若服务器不支持续传，就从头下载。

**自动升级默认关闭。** 开关按安装位置立即保存，所有浏览器和两个监听入口共享。开启后每天检查一次，所有网页连接断开且连续 10 分钟无文件传输、工作区操作时才安装。切换前会再次确认空闲。关闭自动升级会取消正在进行的自动下载，不会取消主动确认的手动升级。

网络重试耗尽或 GitHub 限流时，开启了自动升级的服务器会在一小时后重新检查。安装包校验失败或新版启动回退后，暂停自动安装该包，可以手动重试。更新状态保存在上述回退目录的 `state.json` 中，Windows 使用安装目录下的 `updates\state.json`。不改动 TOML、HC、NetBird 或浏览器偏好。

发布源固定为 [Weakcat/amber-web 最新正式版](https://github.com/Weakcat/amber-web/releases/latest)。服务器需能通过 HTTPS 访问 GitHub API、发布页和下载节点。客户端核对 GitHub 资产摘要、清单中的 SHA-256、解压目录、平台、程序版本和配置。清单和摘要来自同一发布源，信任边界包括该仓库的发布权限。请保护发布账号及 CI 凭据，尤其是运行在高权限账号下的设备。

macOS 和 Linux 在原进程中切换版本，保留服务管理器跟踪的进程号。如果新程序报告首次启动失败，会检查旧程序摘要并尝试恢复。若进程被系统直接终止或断电，先手动查看当前版本和日志，再按平台步骤使用保留副本恢复。网页更新不替换 HC，重新连接后可以继续使用原终端。

## Windows

支持 Windows x64。用将要运行终端的账号登录 Windows 桌面，在普通权限的 PowerShell 中执行。先安装 [HC](https://github.com/herdrdev/herdr-core)，确认 `hc --version` 可用。首次运行会优先查找 `%LOCALAPPDATA%\Programs\herdr-core\hc.exe`，也能使用 PATH 中的 `hc.exe`。需要远程访问时安装系统 NetBird 并确认 `netbird status` 已连接。

下载 `amber-web-windows-amd64.zip` 与同一版本的 `SHA256SUMS`，在下载目录核对 SHA-256，再解压到一个新目录。发布包未做 Authenticode 签名。请遵循本机脚本执行策略。如组织限制脚本，核验后直接运行解压目录中的 `.\amber-web.exe`，关闭窗口会停止网页服务。

```powershell
$zip = "amber-web-windows-amd64.zip"
$line = (Select-String -LiteralPath .\SHA256SUMS -Pattern "  amber-web-windows-amd64\.zip$").Line
if (!$line -or (Get-FileHash $zip).Hash -ne ($line -split ' ')[0]) { throw "SHA256 mismatch" }
Expand-Archive -LiteralPath $zip -DestinationPath .\AmberSetup
Set-Location .\AmberSetup\amber-web-windows-amd64
.\windows.ps1 Install -StartAtLogon
```

`Install` 安装到 `%LOCALAPPDATA%\Programs\AmberWeb` 并立即启动。可省略 `-StartAtLogon`。指定该项会在当前用户的「启动」目录放入 Amber Web 快捷方式，登录桌面后启动。没有注册系统服务，不需要保存密码。退出登录或重启后，须再次登录桌面。直接运行 `amber-web.exe` 时同样支持 `--init-config`、`--check-config` 和 `--status`。

首次安装在 `%APPDATA%\Amber Web\amber-web.toml` 生成配置，指定 HC 会话 `amber-web`。保留已有配置。要从本机终端查看相同会话，可在新的普通 PowerShell 中运行 `$env:HC_SESSION='amber-web'` 和 `hc ls`。使用自定义会话时替换名称。不同会话中的终端相互独立。

```powershell
$manager = "$env:LOCALAPPDATA\Programs\AmberWeb\windows.ps1"
& $manager Status
& $manager Restart
# 按需选择 Stop、Start、EnableStartup 或 DisableStartup
```

升级前备份 TOML，并在新发布包的解压目录再次运行 `.\windows.ps1 Install`。安装器按程序哈希保留版本，切换失败时尝试重新启动上一版。需要人工回退时运行 `& $manager Rollback`。回退只切换程序版本。如果改过 TOML 且旧版本无法读取，先恢复匹配的配置。日志位于安装目录的 `server.log`。停止和升级只操作该目录中当前版本的 Amber Web 进程，HC 会话由 HC 自己管理。

### Windows 终端与 Codex 排查

- 使用桌面普通账号启动 HC 和 Web。远程管理服务的非交互会话、管理员窗口和普通桌面之间可能无法共用同一个 HC 管道。遇到管道拒绝访问，先核对会话名、进程账号和登录会话，保留有活动终端的旧核心。
- 在目标项目目录检查 `Get-Acl . | Format-List Owner`。如果 Codex 报沙箱配置刷新失败并提示 `WRITE_DAC`，检查项目顶层目录的归属和权限。建议用当前桌面用户创建新项目。不要批量重置整盘权限。
- 可在对应目录用 `codex sandbox --include-managed-config --permission-profile :workspace -- cmd.exe /d /c echo SANDBOX_OK` 单独验证沙箱。详见 [Windows 沙箱文档](https://developers.openai.com/codex/windows)。若该命令在桌面可用、在远程管理服务里超时，改为桌面登录后启动。安装器不会修改项目权限或关闭沙箱。
- 文件选择器支持本地盘符，例如 `D:\Projects`。TOML 中手写 Windows 路径可用单引号或正斜杠。上传使用同卷临时文件和独占发布，建议使用 NTFS。

## macOS

使用当前图形登录用户、Python 3.9 或更高版本。脚本通过 `launchctl submit` 管理当前登录会话中的 `local.amber.web.service`，不注册开机启动。Mac 重启或用户重新登录后可以打开「Amber Web」应用或运行 `start`。两种入口共用一个服务进程。

```sh
# 从源码构建并安装
python3 deploy/macos.py install

# 已有已构建的应用时，改用此命令
# python3 deploy/macos.py install --app "dist/web/Amber Web.app"

python3 deploy/macos.py status
tunnel/cmd/amber-web/check-local.sh
```

安装脚本先检查签名、应用标识与配置，再保留运行中的应用和上次生效的 TOML，安装到 `~/Applications/Amber Web.app` 并同步 `dist/web/Amber Web.app`。首次部署需要预设其他端口时，在安装之前运行以下操作。

```sh
stage="$(mktemp -d)"
tunnel/cmd/amber-web/build.sh "$stage/Amber Web.app"
bin="$stage/Amber Web.app/Contents/MacOS/AmberWeb"
"$bin" -init-config
# 编辑上一步打印的配置路径。文件已有时跳过初始化。
"$bin" -check-config
python3 deploy/macos.py install --app "$stage/Amber Web.app"
```

若使用自定义路径，在管理命令前统一导出 `AMBER_WEB_CONFIG` 为绝对路径。Finder 直接打开应用时通常使用系统默认路径。配置、日志和回退副本位于 `~/Library/Application Support/Amber Web/`，目录应由当前用户独占，配置文件建议权限 0600。

| 操作 | 项目根目录命令 |
| --- | --- |
| 修改 TOML 后先校验 | `python3 deploy/macos.py check` |
| 应用改动并检查首页 | `python3 deploy/macos.py restart` |
| 启动已安装应用，配置不变时可重复 | `python3 deploy/macos.py start` |
| 查看各入口网址与就绪状态 | `python3 deploy/macos.py status` |
| 读取最近日志 | `tail -50 "$HOME/Library/Application Support/Amber Web/service.log"` |
| 停止当前用户的 Amber Web 服务 | `python3 deploy/macos.py stop` |
| 回到上一次部署前的版本和配置 | `python3 deploy/macos.py rollback` |

部署中目标端口冲突导致新服务未就绪时，脚本会尝试恢复旧应用、配置和任务。校验阶段报错时原服务仍在运行，修正 TOML 后再试。`backups/` 内保留部署副本，`previous` 指向最近一次成功变更前的备份。首次安装前没有可恢复的旧应用。切换至旧版后可能需要用旧端口访问。

### 从 7823 迁移

从旧版双进程部署切换时，可以用 `python3 deploy/macos.py install --keep-legacy` 先并行验证不同端口。确认后用 `python3 deploy/macos.py retire-legacy` 停止匹配的 `local.amber.web` 与 `local.amber.web.loopback`。普通 `install` 会在验证新入口后直接停掉这两个旧任务。脚本只操作程序路径匹配的 Amber Web 任务，独立的历史 7822 Agent 不属于它。

**浏览器按协议、主机名和端口分别保存设置。** 在 `127.0.0.1:7823` 保存的工作区和快捷键不会自行出现在 `127.0.0.1:1469` 或 `localhost:1469`。迁移之前尽量先不要在新入口写入配置。

```sh
python3 deploy/macos.py migrate --from-port 7823 --hostname 127.0.0.1
```

请在原浏览器的原用户配置中打开命令打印的一次性本机网址，检查数量并点「复制设置」。若旧地址是 `localhost` 就使用 `--hostname localhost`。迁移会短暂停止当前用户的 Web 服务，在两个回环端口开启临时静态页面，完成或 120 秒超时后恢复新版。临时页面没有终端和文件接口。复制范围只有 `amber.layout`、`amber.tools`、`amber.replies`，不覆盖新入口已有的项，保留旧数据。数据在浏览器内传递。不同浏览器、WebView 或远程 NetBird 地址不能用此命令跨设备迁移。

## Linux

[打包脚本](build-linux.sh) 在 Mac 或 Linux 上创建 amd64 和 arm64 两个独立归档，每个含可执行文件、示例配置、许可及 [systemd 用户服务](amber-web.service)。不会修改本机服务。电脑端需要同一账号可用的 HC，远程入口还需本机 NetBird 命令和活动隧道。ARM64 已在使用 BusyBox 的设备上验证本机及 NetBird 访问。systemd 用户单元与 amd64 包仍须在目标环境验收。

```sh
# 在源码根目录构建
deploy/build-linux.sh
# 把 dist/web 下两个 tar.gz 与 SHA256SUMS-linux 带到目标机，在同一目录执行
sha256sum -c SHA256SUMS-linux
case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo "不支持该架构" >&2; exit 1 ;;
esac
tar -xzf "amber-web-linux-$arch.tar.gz"
cd "amber-web-linux-$arch"
```

首次部署时先确认不存在同名安装。以普通用户运行以下命令，若已有同名文件请先备份或走升级流程。

```sh
set -e
umask 077
cfg="$HOME/.config/amber-web/amber-web.toml"
bin="$HOME/.local/bin/amber-web"
unit="$HOME/.config/systemd/user/amber-web.service"
mkdir -p "$HOME/.local/bin" "$HOME/.config/systemd/user"
test ! -e "$bin" && test ! -e "$unit" || exit 1
if [ ! -e "$cfg" ]; then ./amber-web -config "$cfg" -init-config; fi
# 如需改端口、HC 路径或指定 dist，在这里编辑 "$cfg"
./amber-web -config "$cfg" -check-config
install -m 0755 amber-web "$bin"
install -m 0644 amber-web.service "$unit"
systemctl --user daemon-reload
systemctl --user start amber-web.service
"$bin" -config "$cfg" -status
```

需要随用户会话启动时另执行 `systemctl --user enable amber-web.service`。如无用户级 systemd，可前台执行 `"$bin" -config "$cfg"`。安装包不带 HC 或 NetBird 客户端。

更新前保存当前可执行文件、配置和用户服务文件。用新二进制先校验现有配置。校验成功后将新程序放在目标目录的暂存文件，分别替换程序和服务文件，执行 `systemctl --user daemon-reload` 与 `systemctl --user restart amber-web.service`。只改 TOML 时无需 daemon-reload。状态异常时检查 `journalctl --user -u amber-web.service -n 50`，必要时恢复三份备份并重新加载和启动。

### BusyBox

没有 systemd 时，可以用发布包里的 `amber-web.busybox` 管理一个账号的实例。需要 `/proc`、`readlink` 和带 `-b -m -p -x` 的 `start-stop-daemon`。使用运行 HC 的账号，明确设置其 HOME 和 PATH。启动脚本不会杀死 HC，也不会创建系统账号。

```sh
set -e
umask 077
mkdir -p "$HOME/.local/bin" "$HOME/.config/amber-web"
bin="$HOME/.local/bin/amber-web"
cfg="$HOME/.config/amber-web/amber-web.toml"
ctl="$HOME/.local/bin/amber-web.busybox"
test ! -e "$bin" && test ! -e "$ctl" || exit 1
install -m 755 amber-web "$bin"
install -m 755 amber-web.busybox "$ctl"
if [ ! -e "$cfg" ]; then "$bin" --config "$cfg" --init-config; fi
"$bin" --config "$cfg" --check-config
"$ctl" start
"$ctl" status
```

首次使用前确认服务账号及网络范围。以 root 运行会把 root 终端和文件权限开放给所有获准接入的设备。支持普通账号时优先使用普通账号。需要随设备启动时，让设备自身的 init 脚本在正确的用户环境下调用 `"$ctl" start` 或 `"$ctl" stop`。升级前先停止网页服务，保留旧程序、控制脚本和 TOML，替换后重新启动并验收。回退时停止新版并恢复原文件。

## 验收和故障定位

- `-status` 和 Mac 的 `status` 在标准输出返回 JSON。`local.url`、`netbird.url` 是实际地址。`ready` 通过本机监听锁检查运行状态，不能证明另一个设备能连通，也不代表 HC 已接入。读取配置但尚未启动时 `ready=false` 是正常的。
- 本机优先打开 `http://127.0.0.1:1469/`。实际使用其他端口时换成配置值。Mac 运行 `tunnel/cmd/amber-web/check-local.sh`，或显式传入端口，比对工作区和终端静态资源。没有回环入口时跳过该项。在网页确认终端列表和已有终端可进入，避免给真实会话发送测试输入。
- 另一台已经连入同一网络的设备使用 `netbird.url`。确认页首能显示工作区，独立 `/?files` 可读文件。检查 NetBird 双方的连接状态和目标 TCP 端口策略。远程入口只绑定本机 NetBird IP 和对应接口，本机访问自己的组网地址可能超时。
- 需要发布 APK 时设置 `files.releases` 并核实 `dist/<版本>/Amber-<版本>.apk`，从 `/?files` 点击「Amber 安装包」。普通浏览器需要设备系统路由可达。仅有 Amber 内置的 NetBird 隧道时在 App 内打开网址。
- Mac 验证安装与回滚可运行 `python3 -B deploy/check-macos.py`，需要已有 `dist/web/Amber Web.app`。测试使用独立临时目录、随机任务名和回环端口。配置好 Playwright 后执行 `node deploy/migration-check.cjs`，在两个临时站点验证迁移和端口释放。
