# Amber Web 前端

生产源码只在 `tunnel/internal/desktop/ui/`。工作区由 `index.html` 与 `app.js` 管理，每个终端使用 `surface.html`、`surface.js`、`screen.js` 和 Kitty 图层。Go 将整套资源内嵌到同一份可执行文件。发布前核对 [构建与验证](../design/web/README.md)。无需运行 Android、Gradle 或 7822 Agent。

## 终端解析与故障隔离

每个终端视图有独立的 Web Worker。工作区负责连接和流控，按需编译一次 WASM。每个 Worker 单独实例化 Ghostty，独占解析器、屏幕和历史。前台实例只用于按键编码。`ui/vt-client.js` 顺序提交尺寸、输出和历史请求，`ui/vt-worker.js` 返回可转移的二进制网格、光标、模式、换行、组合字符和链接。每格 16 字节，升级引擎时要核对字段偏移并运行像素对比。

- 画布、输入法、手势、选区与 Kitty 图层继续使用前台网格。绘制前合并所有已完成批次的脏行。历史不超过 8192 个单元格时随当前画面返回，更多历史按滚动位置加载。
- 解析线程只导入同源引擎脚本。服务端在 Worker 的响应中禁止网络连接和嵌套 Worker。解析内容仅在内存中处理，故障提示不包含原文。退出工作区页面或淘汰视图时终止 Worker。暂存的后台标签仍会保留内存中的画面。
- 前台初始化限时 12 秒，每项解析请求限时 5 秒。页面隐藏时暂停计时。错误或超时后销毁故障视图，用户可重试。不会重放输入或终止 HC 进程。Worker 是响应性隔离机制，同源页面之间仍共享信任边界。

## 触屏滚动和启动绘制

- 普通终端的滚动距离按历史长度增量加本次回收行数计算。读取 Worker 返回值时使用手势的最新位置。阅读期间在内存中暂存最多三份旧历史，按单元格缓冲区合计上限 6 MiB 淘汰，回到底部即释放。历史容量有限，早于保留范围的行无法恢复。
- 触摸开始时读取本站点已保存的偏好。普通终端拖动和惯性共用 historySpeed，全屏触摸使用 tuiSpeed 和 tuiImmediate，鼠标与触控板使用 wheelSpeed。三种倍率独立，范围 0.25× 至 4×，默认 1×。
- 全屏程序开启 SGR 鼠标跟踪时，竖向拖动或换向达到 8 个 CSS 像素就发送一个滚轮刻度。默认每两行高度对应一个刻度，同向发送间隔至少 30 毫秒，距离和间隔均除以全屏倍率。「优先响应」将起步和换向门槛降低到 6 个 CSS 像素并取消间隔。每次触摸移动最多发送一次，保留不足一刻度的余量，松手不补发。远端程序决定每刻度滚动距离，网络往返和重绘耗时仍影响画面响应。
- `ui/appearance.js` 在样式加载前应用保存的主题和强调色。恢复标签必须在新工作区列表中核对终端身份。首次绘制前隐藏尚未初始化的布局，加载失败时显示工作区和错误提示。

## 设置、工作区与文件模块

| 要调整的行为 | 实现位置 |
| --- | --- |
| 主机资源栏 | `ui/app.js` 在服务端声明支持后通过现有 `/events` 请求整机读数。平台采样见 `internal/desktop/resources*.go`。Linux 读取 /proc，原生 macOS 包通过 cgo 使用 Mach 接口，禁用 cgo 的 macOS 构建仅显示磁盘数据。|
| 关于与构建信息 | `ui/settings.js` 按需读取同源的 `/version.json`。`tunnel/internal/desktop/version.go` 提供可公开的字段，和部署状态分开 |
| 服务端更新 | `ui/updates.js` 通过同源 `POST /updates` 检查进度、确认安装、切换自动升级。两个监听入口共享 `tunnel/internal/update` 中同一份状态 |
| 设置面板、搜索、主题和保存 | `ui/settings.js`、`ui/settings.css`、`ui/index.html`。与终端共用的主题变量在 `ui/app.css` |
| 按键编辑与执行 | `ui/key-editor.js` 编辑设置草稿，`ui/keys.js` 只在正常操作时派发按键和附件 |
| 工作区改名、目录绑定、新终端默认路径 | `ui/workspaces.js` 保存本地分组和目录，启动时使用 HC 现有的 cwd 字段 |
| 分屏 | `ui/panes.js` 维护二叉树、最小尺寸及窗格坐标。`ui/pane-ui.js` 与 `ui/panes.css` 负责拖拽、分隔线与自适应显示。`app.js` 按终端身份管理可见连接、焦点与缓存 |
| Mac 目录选择与新建 | `ui/folders.js`、`ui/folders.css`，由 `directoryClient` 调用 `POST /workspace/directories` |
| 路径展开、链接和目录句柄 | `tunnel/internal/workspacefs/` 由目录选择和普通文件浏览共用，实际读写遵循服务进程的系统权限 |
| 路由、请求格式、错误状态 | `tunnel/internal/desktop/server.go` 校验来源，`directories.go` 处理目录请求，`files.go` 处理文件请求 |
| 文件浏览和传输 | `ui/files.js` 管理导航、预览、上传目标与队列。`ui/file-client.js` 按目录创建独立的传输客户端 |
| 终端附件与预览 | `ui/workspaces.js` 的 `fileContext` 确定项目，`ui/keys.js` 记录发起会话和草稿，`ui/images.js` 按会话与项目选原图 |
| 当前目录和项目截图 | `tunnel/internal/projectfs/` 管理目录身份、路径栏、磁盘入口和截图目录。桌面服务通过 `POST /workspace/files` 返回目录标识和可选文件列表 |
| 流式传输和文件发布 | `tunnel/internal/transferfs/` 通过已打开的目录句柄列出、读取、暂存并发布文件。macOS 发布时用独占重命名 |
| 旧书签和安装包 | `tunnel/internal/sharefs/` 保留原有相对路径和只读安装包入口，共用文件传输代码 |

表中 `ui/` 均位于 `tunnel/internal/desktop/`。工作区是浏览起点。普通文件操作和明确打开的链接使用运行 Amber 的账号权限。截图只写入发起项目的真实 `.amber/screenshots` 目录。目录标识把已选路径与实际目录绑定，服务重启或目录被替换后需重新打开。切换标签、导航和迟到的网络响应不得重定向上传或把路径送入其他会话。

下载使用浏览器链接，只有小文件的预览读取响应体。普通上传需要确认目标，重名不会覆盖。工作区下载不设 512 MiB 上限，修改上传或旧共享文件上限时同时核对 `internal/transferfs.MaxUpload`、`fileTransfer.limits` 和错误提示。

## 终端链接

手机直接轻触链接即可，不必先开悬浮鼠标。桌面可单击或用 Ctrl / ⌘ 加单击。当前站点的 `/download?name=…` 交给浏览器或 Android 下载管理器，保留原来的目录、工作区和文件名参数。其他 HTTP / HTTPS 网址先显示目标地址，可以复制或确认打开。

`ui/screen.js` 统一判断轻触、鼠标、滚动和取消。`ui/surface.js` 按绝对行和列读取 Ghostty 的 OSC 8 目标，支持历史区和双宽字符。没有目标时才在指针位置识别明文网址、Markdown 和站内下载路径。物理指针停稳后仅更新 CSS 光标，点击时重新读取目标。Ghostty Web 0.4.0 的异步链接检测会把悬停范围固定在屏幕行上，因此 Web 适配层停用其链接检测器。升级组件时请运行 `TestFileBrowser` 核对悬停、滚动及原生下划线像素。

手机默认按触摸偏好操作。启用鼠标模式后，左键优先在本地打开链接和图片，显式选择右键只对下一次轻点生效。仅向已启用 1006 和 1000、1002、1003 之一的实时终端发送按字符格定位的 SGR 鼠标报告。1016 像素模式、历史区和取消的手势不发送点击。切换终端或屏幕缓冲区时清空鼠标状态。

HC 回放可能不保留链接目标和软换行标记。独占一行且填满行宽的站内下载网址，如果下一行只有文件名片段，会先让用户核对再下载。只有标题且没有目标的旧文本无法恢复网址。分享同一台 Amber 服务器的文件时，可另列短路径 `/download?name=example.zip`。

常规构建直接使用 `ui/ghostty-web.js` 和 `ui/ghostty-vt.wasm`。首次打开终端时，工作区并行加载渲染页面和带资源版本的 WASM，优先使用流式编译。各标签共享编译后的模块，单独创建实例、内存、历史区和键盘编码器。请求失败会清空加载状态，点击重试即可重新加载。升级前已打开的旧页面仍可通过渲染页加载同源模块。

更新终端引擎时，用 Zig 0.15.2 在仓库根目录运行 `web-terminal/ghostty/build.sh`。可传入包含 `ghostty-web.tar.gz` 和 `ghostty.tar.gz` 的目录，Zig 依赖另由其缓存或网络提供。脚本校验 ghostty-web v0.4.0 和对应 Ghostty 源码，应用上游补丁、`history.patch` 和 `links.zig`，用 `ReleaseSafe` 编译并去除调试信息，核对 JS 包装器、导入、导出和重绘测试后只替换独立的 WASM 文件。HC 消息和 OSC 8 编码保持原样。

WASM 分配器可复用旧内存。`ReleaseSafe` 启用 Ghostty 在创建和扩容时清空屏幕页的逻辑。`ghostty/page-reuse.cjs` 反复滚入带链接和组合字符的内容，再检查整屏普通文字，独立进程超时会阻止构建和测试继续。更新 JS 包装器时核对 `KeyEncoder.encode` 的内存生命周期。当前版本保留 UTF-8 缓冲区直到按键编码完成，释放后不得再读取。运行 `node --test web-terminal/*.test.mjs` 覆盖软键盘与硬件快捷键。

在 `tunnel` 目录运行 `AMBER_BROWSER_TEST=1 go test -count=1 -run '^TestFileBrowser$' -v ./internal/desktop`，验证链接命中、跨行确认、拖动和长按、文件字节以及鼠标事件互斥。

## 终端输出传输

每个标签可以包含 1 至 4 个终端。窗口变窄、最大化和切换窗格时，按 HC 地址和创建时间复用已接入的 iframe。每个终端独立解码、确认输出、重连。前台优先处理回显，其他可见终端将小批输出合并约 160 毫秒，首屏、交互或积压达到 32 KiB 时提前处理。隐藏窗格暂停解码和绘制，沿用有界缓存与到期回收。

手机首次接入和恢复有积压的终端时，仍按顺序解析所有收到的输出。队列和在途解析任务都完成后绘制当前画面。连续输出时最多合并 120 毫秒，手势或键盘输入会结束合并。沿用原有的阅读锚点，不强制跳到底部。`node web-terminal/recovery-check.cjs` 会核对 36,000 行积压的末行、绘制次数和确认字节数。

Amber 的 `POST /api` 列表请求可以带 `includePanes: true`，返回 `{tabs, groups}`。旧版列表仍返回数组。分屏操作只提交本次变更涉及的终端身份与分组顺序，服务端 `internal/desktop/panes.go` 根据 HC 当前列表校验后写入用户配置目录下的 `Amber Web/panes-<端口>-<会话摘要>.json`。文件不含终端内容、工作目录、输入或焦点。终端列表、输入和渲染继续使用现有 HC 接口。

`internal/desktop/terminal_output.go` 和 `ui/terminal-stream.js` 只扩展 Amber 的 `/attach` 下行。每次连接独占一条 Zstd 流，窗口 64 KiB。各标签共享编译后的 Wasm 模块，解码器、窗口和计数独立。HC、浏览器按键、控制消息和文件接口维持原有格式。

- 首条请求可带 `output: "zstd-stream-v1"`。服务端以 `{"ready":true,"output":"zstd-stream-v1"}` 确认，旧客户端与未协商的连接继续使用 `"ready"` 和原始字节。
- 解码器未就绪时同时发送 `deferOutput: true`。此时先按协商后的原始格式传输，编译成功后浏览器发送 `{"op":"enableOutput","output":"zstd-stream-v1"}`。首屏无需等待额外往返。
- 只有协商成功时才解析标记。普通原始消息保持不变，起始 NUL 加倍转义。`00 01` 表示新流，`00 02` 表示延续，后跟两字节小端原始长度减一，再跟 Zstd 数据。每段最多 65,536 字节，立即刷新。直接传输的片段不进入压缩历史。
- 小于 32 字节直接发送。连续小更新可用至多两个不超过 1 KiB 的块建立历史，每块额外支出上限 16 字节。持续无收益时跳过约 4 KiB 的短更新，大块仍可立即压缩。放弃已编码的块后，下一次压缩必须以新流开始。
- 后台标签保留压缩数据，绘制时按顺序解码并验证长度。未消费的上限 2 MiB 和 Ghostty 消费后的 HC 流控确认都按原始字节计算。解码出错时丢弃该连接的队列和历史，重新以原始模式接入，不重发输入。

常规构建直接使用内置 `ui/zstd.wasm`，无需额外安装解码工具。若要重建，在项目根目录运行 `web-terminal/zstd/build.sh`，可传入本地发布包的绝对路径。脚本校验 [Zstandard 1.5.7](https://github.com/facebook/zstd/releases/tag/v1.5.7) 归档的 SHA-256，用 Zig 编译解码器并以 Node 验证零外部导入和 640 KiB 内存上限。本次使用 Zig 0.17.0。

## 自适应输出批次

`ui/terminal-batch.js` 为每个接入的终端建立独立队列。它接收原始字节或尚未解压的块，按顺序将结果交给同一套 Ghostty 渲染器。

- 根据前台解码和提交耗时估算每字节成本。每个视图最多提交 4 批待处理数据，Worker 串行处理，完成后继续取下一批。常规批次目标 8–128 KiB，剩余数据和短回显可更小。初始解析预算为刷新周期的 40%，上限 7 毫秒、256 KiB。持续按时完成时可提高到 60%，上限 10 毫秒、512 KiB。绘制较慢或帧回调迟到时缩减预算，滚动和触控期间降到 18%。空闲时不轮询。
- 窗口内有余量时，收满一批就可以处理。首段输出和小回显不用等满。解析耗时上升时快速减小批次，恢复后逐步增大。绘制前还有小段数据时尽量在同一帧内完成。
- 每次短输入只在收到真实的少量输出时优先绘制。上次绘制不超过 1 毫秒时，后续按键的首段回复可以立即显示。拆开的字节、较慢的绘制和大段日志仍合并处理，没有回显时不显示输入。
- 密集同步更新只在批次尾部最多 8 KiB 内寻找现成的分界。终端模式始终由 Ghostty 判断。拆分后留下的字节必须在覆盖解码器内存或复用临时缓冲区前消费。关闭、断线和解压失败清空队列，暂存标签只暂停处理。
- 在 Worker 完成整批解析后才累计 HC 确认量。累计 64 KiB 立即发出，小批仍合并 4 毫秒。没有预支确认、修改窗口或重放输入。

## 测试

CI 使用 Node 24。在项目根目录执行以下命令可安装锁定的 Playwright 及其 Chromium。部署目录里的迁移测试也使用这份依赖。无需把 Node 或浏览器打包到服务端。

```sh
(cd web-terminal && npm ci --ignore-scripts && ./node_modules/.bin/playwright install chromium)
export NODE_PATH="$PWD/web-terminal/node_modules"
```

在项目根目录执行 `node --test web-terminal/*.test.mjs`。浏览器用例需要 Node 能加载 Playwright，可通过 BROWSER_PATH 指定 Chromium 或 Edge。

- `node web-terminal/updates-check.cjs` 在四种视口验证升级确认、取消下载、传输冲突、断线恢复以及另一台设备触发的升级。请求由本地测试模拟。
- `python3 deploy/check-updates.py` 在 macOS 或 Linux 的临时目录里编译四个测试版本，使用独立 HC 会话和本机发布源，测试损坏包、升级、启动失败回退与空闲时自动安装。需要安装 HC 和本机打包工具。仅测试构建会把空闲期缩短至 2 秒。
- 在 `tunnel` 目录执行 `go test -race ./internal/update` 测试版本选择、校验、断点续传、并发与策略。设置 `AMBER_TEST_RELEASES=1` 后会通过 GitHub 下载并校验四个正式包，只解压到测试目录。

- `node web-terminal/batch-bench.cjs "dist/web/Amber Web.app"` 在 Mac 上创建临时 HC 会话，使用独立回环端口和 Python 3 输出固定的日志及同步重绘。可顺次传入旧版和新版两个 .app 路径交替比较。默认开启 Zstd，每组五轮，可用 `AMBER_ROUNDS` 指定轮数。`--mobile` 模拟手机视口和 CPU 降速 4 倍，`--echo` 在输出开始约 75 毫秒后输入额外按键，`--plain` 改为直传。每轮都检查 SHA-256、流控字节数和最终画面像素。
- 用 `node web-terminal/batch-bench.cjs --keys "旧版.app" "dist/web/Amber Web.app"` 测单键回显。每版统计按键到画布绘出对应 PTY 字形、收到回包以及绘制阶段的分位数。可配合 `--plain` 或 `--mobile`。`--keys` 与 `--echo` 互斥。`AMBER_KEY_PACE` 设置按键基本间隔，默认 30 毫秒，每次另加 0 至 12 毫秒。`AMBER_KEY_HOLD` 指定按住时长，默认 0，不能超过基本间隔。见[测试结果](../design/web/README.md#080-按键回显)。

- `node web-terminal/settings-check.cjs` 在桌面、手机、小屏和横屏下验证分类、搜索、拖动排序、快捷回复、保存与取消、通知和模拟软键盘高度。测试使用真实 Ghostty 历史区核对滚轮倍率和刷新后的行数，同时检查「关于」的版本复制、重试与许可加载。
- `node web-terminal/login-check.cjs` 用合成票据验证登录资源边界、系统明暗、Android 扫码与同机路径、320px 核对码、横屏二维码和键盘焦点，不读取保存的工作区偏好。
- `node web-terminal/search-check.cjs` 在桌面 1100px 和手机 361px 验证首页关注计数、320px 布局、实时匹配数量，以及工作区与设置搜索的输入法组合键、原生 cancel、正常 Enter 和抽屉关闭行为。合成组合键必须保留原生默认动作，普通 Enter 必须阻止重复激活。
- 在 tunnel 目录执行 `AMBER_BROWSER_TEST=1 go test -count=1 -run '^TestProjectFilesBrowser$' -v ./internal/desktop`，验证工作区起点、系统目录、链接、上传选目录、截图和迟到的上传结果。
- `node web-terminal/viewport-check.cjs` 覆盖侧栏宽度持久化、拖动期间的尺寸消息、抽屉、快捷键、输入法和触屏键盘。旧 WebView 的尺寸处理脚本仅保留在 fixtures 中模拟兼容行为。
- `node web-terminal/tabs-check.cjs` 在模拟 HC 中验证桌面右键、键盘菜单、手机长按与滑动互斥、图标和状态灯、重命名、分组、关闭与重新打开、过期会话保护和二次确认。
- `node web-terminal/panes-check.cjs` 用真实渲染器和模拟会话验证分屏、拖拽、焦点与输入法、最大化、后台暂停、单个连接恢复、手机选择和宽度切换。
- macOS 可用 `AMBER_ROUNDS=5 node web-terminal/panes-bench.cjs "/path/to/Amber Web.app/Contents/MacOS/AmberWeb"`，需要本机的 hc、Python 3 和 Playwright。使用临时 HOME、独立 HC 会话和四个伪终端，在相同程序中交替测试全速与分级调度。核对每路输出字节及画布像素，再记录绘制次数、解析和绘制总耗时，以及三路输出下的按键回显。此测试使用本机回环网络，计时截止于画布绘制。
- 在 tunnel 目录执行 `AMBER_BROWSER_TEST=1 go test -count=1 -run '^TestWorkspacePickerBrowser$' -v ./internal/desktop`，使用临时目录和模拟 HC 验证目录选择、创建、绑定、工作区改名与移除。
- `node web-terminal/surface-loading-check.cjs` 延迟返回终端脚本，核对请求发现、执行顺序、Worker 版本和加载失败提示。
- `node web-terminal/chat-check.cjs` 用合成会话验证桌面和触屏对话、遮挡期间的流控、滚动列表节点复用、阅读位置及重复消息回退。
- `node web-terminal/pixel-check.cjs` 在三种设备像素倍率、两种画布读取设置和 10 至 18 号字下，逐像素对比 Worker 增量绘制和同步引擎逐字完整重绘，覆盖从对话切回终端的第一帧。
- `node web-terminal/batch-bench.cjs --scroll --plain "旧版.app" "dist/web/Amber Web.app"` 在相同历史输出上派发 120 次滚轮事件，检查每次滚动位置并分别统计事件处理、绘制及包含等待下一帧的总耗时。
- 在 tunnel 目录运行 `AMBER_BROWSER_TEST=1 go test -count=1 -run '^TestFileBrowser$' -v ./internal/desktop`，验证文件和终端交互。
- 在 tunnel 目录执行 `go test -count=1 -run '^TestOutput' ./internal/desktop` 检查协商、跨块历史、短更新、退避、流控及旧版兼容。
- 在 tunnel 目录执行 `AMBER_BROWSER_TEST=1 go test -count=1 -run '^TestOutputBrowser$' -v ./internal/desktop` 验证桌面、触屏、解码降级和恢复。在命令前增加 `AMBER_ZSTD_BENCH=1` 可改跑五轮交替开关对照，使用独立回显进程和限速代理，不接触实际终端。
- `node web-terminal/recovery-check.cjs` 使用模拟连接和真实渲染器，主动阻塞一个真实 Worker，验证其他终端仍可交互、故障视图可手动恢复、合成输出不会出现在请求或浏览器存储中。还验证桌面、触屏和低内存设备的视图保留上限、过期、后台暂停、网络恢复、无响应连接、通知订阅、浏览器前进后退和旧版服务兼容。
- `node web-terminal/switch-check.cjs 17829` 连接专用的本机测试端口。使用独立 HC 会话和四个 /bin/cat 终端 t1 到 t4。先轮换四个标签，核对两轮重复访问没有重新接入，再强制淘汰并检查重新创建渲染器时的静态资源传输。加 `--zstd` 可在回环地址测试压缩。旧版本可加 `--baseline` 仅输出结果。

## 旧版宿主兼容记录

浏览器负责标签、WebView、前后台状态、可用视口和全屏。终端页面负责连接、终端协议、输出解析、输入法与绘制。页面声明只控制显示行为，不提供原生权限。普通网页不会安装终端脚本。

### 终端页面

在主文档的静态 head 中声明版本。每次导航独立识别一次。单页应用应在首次加载时声明，动态添加标记不会触发重新识别。

```html
<meta name="amber-surface" content="terminal-v1">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  .terminal { width: var(--amber-width, 100%); height: var(--amber-height, 100dvh); }
</style>
```

Android 内置浏览器通过 `terminal-surface.js` 在文档中发布 CSS 像素尺寸。页面无须导入这个脚本。

| 信号 | 含义 |
|---|---|
| `window` 的 `amber:viewport` | `event.detail.width` 和 `height`，只在尺寸改变时发送。首次订阅时也可读取根元素的 CSS 变量。 |
| `window` 的 `amber:active` | `event.detail.active` 表示前台可见性。根元素上的 `data-amber-active` 保留最新状态。 |
| `document.visibilitychange` | 浏览器原生可见性变化，供独立浏览器使用。 |

### 绘制与会话

```js
import {createFrameRenderer} from './frame.mjs';
const renderer = createFrameRenderer(() => drawVisibleRows(model));
function receive(bytes) {
    model.consume(bytes);
    renderer.invalidate();
}
// 终端组件真正卸载时调用 renderer.dispose()
```

按顺序处理每段输出，只合并绘制请求。离开标签后保留一个待绘制标志，不在调度器中堆积原始输出。切回时使用最新模型绘制。实际终端还需要定义滚动历史上限、传输流控与重连策略。不要把键盘输入放进绘制队列。WebView 或系统可能暂停脚本，不能依赖页面在后台持续执行。

`example.html` 使用有界的 48 行模拟数据演示更新合并和键盘行为，不连接远程主机。通过 HTTP 提供此目录即可试用，运行 `node --test surface.test.mjs` 验证浏览器脚本与绘制调度。

### 现有 Ovis

原有 `ovis-dictionaries` 页面继续使用兼容分支。仅当 100dvh 实测为零时才校正 `--app-height`，不接管现有终端的数据处理或绘制。新页面无需仿造 Ovis 的 DOM。

## 工程预览开发

`review.js` 处理终端命中、文件面板入口和取消请求。终端消息只提供候选路径，点击后从工作区绑定目录，使用 `review=file` 或 `review=eda` 的只读请求。三个预览页限于独立沙箱，以一次性的 MessageChannel 接收文件内容，不传项目句柄。查看器资源仅在点击后加载。

绑定目录、读取源文件信息和下载期间，连续 12 秒没有进展会提示手动刷新。请求仍可继续。刷新、关闭或切换文件会取消旧请求。无压缩且长度已知的响应直接写入目标缓冲区，其余响应按实际接收字节执行相同的大小限制。

离线资源的入口和构建脚本在 `web-terminal/preview`。普通 Go 构建无需 npm。升级查看器时运行 `bash web-terminal/preview/build.sh`，核对两份 HTML 及 LICENSE-preview。使用 EasyEDA Viewer（Apache-2.0）和 Three.js（MIT）。

在 tunnel 目录运行 `AMBER_BROWSER_TEST=1 go test -count=1 -run 'Test(ReviewScope|TerminalReviewBrowser)$' -v ./internal/desktop`。可设置 AMBER_TEST_EPRO2、AMBER_TEST_GLB 为本地样本绝对路径，AMBER_TEST_EPRJ3 指向上游 samples/RA6E2-eprj3 目录。测试只向回环测试服务器的临时工程写入样本。

可选的 `preview/step_glb.py` 由工程 Agent 用能导入 FreeCAD、Part 和 MeshPart 的 Python 运行。例如在仓库根目录执行 `python web-terminal/preview/step_glb.py "D:\Projects\Demo\output\case.step"`。首次导出写入同目录同名 GLB，更新时追加 `--replace`。对于 FCStd，先把待展示部分导出为同名 STEP。此工具只输出单色表面网格，坐标从毫米 Z 向上转换为米 Y 向上，不保留装配树、材质或参数。Amber 服务不会执行转换。
