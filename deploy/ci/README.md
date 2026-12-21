# 从 PR 到 GitHub Release

Amber Web 的正式渠道是 [Ribiao/amber-web 的最新正式版](https://github.com/Ribiao/amber-web/releases/latest)。发布后，已开启自动升级且满足安装条件的服务器会自行跟进。GitHub Actions 只构建和发布文件，不连接个人电脑。

## 日常开发

1. 从最新的 `main` 创建分支，提交改动并打开面向 `main` 的 PR。工作流也检查文档改动。
2. 查看 [CI](../../.github/workflows/ci.yml) 的 `CI required`。所有依赖任务必须成功。如果主分支已更新，先更新 PR 分支再等待新一轮检查。
3. 通过后，作者可以自行合并。合并后的提交在 `main` 再跑一次 CI，不会发布。

| 检查 | 覆盖范围 |
| --- | --- |
| 工作流与发布策略 | actionlint、版本规则、审批记录、标签变更、文件被替换、上传不完整 |
| Go | 格式、模块一致性、vet、Linux 竞态检测，另在 macOS、Windows 和 Linux ARM64 跑原生测试 |
| 前端 | Node 单测和 Chromium 的桌面与手机视口，覆盖输入、标签、设置、迁移、文件、图片和输出流 |
| 升级与回退 | Linux 临时目录中启动独立 HC，验证损坏下载、手动升级、启动失败回退、空闲自动升级与会话连续性 |
| 安装包 | 在各自系统运行包内程序，核对版本、构建编号、提交、嵌入资源、许可与模板。另检查 macOS 临时签名、Windows 安装脚本语法 |
| 汇总 | 仅接受四个约定文件名，生成 `SHA256SUMS`。通过生产升级器逐个选择、校验、下载到临时目录并解包 |

## 演练

在 [Release 工作流](https://github.com/Ribiao/amber-web/actions/workflows/release.yml) 选择 **Run workflow** 和 `main`，也可以在仓库执行以下命令。

```sh
gh workflow run release.yml --ref main
```

演练使用当前正式版的下一补丁号，运行同一套构建、验证和制品复核。不会创建标签、进入发布审批或修改 GitHub Release。运行摘要里的 `amber-web-release` 含四个包和校验清单，普通 CI 和演练保留 3 天，版本标签构建保留 30 天。演练包会带有测试版本号，请勿安装到日常使用或启用自动升级的服务器。

## 正式发布

1. 确认目标提交已经合入 `main` 且检查通过，选择一个高于当前正式版、从未使用的 `vX.Y.Z` 标签。下面的 `v1.2.3` 仅作示例。命令直接标记已拉取的远端主分支，不依赖本地工作树。
2. 推送这一个标签后，打开 [Release 运行记录](https://github.com/Ribiao/amber-web/actions/workflows/release.yml)。在摘要核对版本、提交、构建号、候选文件和校验值。
3. 点击 **Review deployments → production → Approve and deploy**。这次确认允许工作流公开发布。想停止时选择拒绝或取消运行。

```sh
git fetch origin main --tags
git tag -a v1.2.3 origin/main -m "Amber Web 1.2.3"
git push origin refs/tags/v1.2.3
```

[Release](../../.github/workflows/release.yml) 检查标签指向和 `main` 历史，统一注入标签版本、构建号与提交 ID。首次演练后本地测试使用了 37 和 38。第 2 次运行起，构建号为 37 加上 Release 运行序号。演练占用序号，重跑同一次构建保留原编号。版本比较只看三段版本号。

通过审批后，发布任务核对本次运行的审批记录、标签、制品 ID 与 SHA-256，使用同一批文件生成 GitHub 构建证明。上传草稿后，核对五个附件的名称、大小、上传状态与摘要，再将草稿设为最新正式版。最后使用公开更新地址逐个平台下载、校验和解包。下载后的文件可在本地验证。

```sh
# 在同一版本的四个包和 SHA256SUMS 所在目录执行
shasum -a 256 -c SHA256SUMS
gh attestation verify SHA256SUMS --repo Ribiao/amber-web --signer-workflow Ribiao/amber-web/.github/workflows/release.yml
```

构建证明从启用这套流程的首个正式版开始提供。macOS 仍使用临时签名，Windows 没有 Authenticode 签名。以上测试不安装系统服务，也不验证真实 NetBird 链路。

## 故障处理

- **CI 失败**　打开失败的任务定位原因。修复代码后重新提交 PR。仅因托管运行器或下载故障失败时，可用 **Re-run failed jobs**。
- **标签已移动、版本过旧或缺少审批**　停止发布。核对运行来源、当前正式版与环境配置。保留已公开标签和附件，不通过改写历史重发同版本。
- **上传中断**　检查 Releases 中同名草稿。仅在确认是本次失败产生且尚未公开时清理草稿，保留标签，重新运行原工作流并审批。制品过期时重新运行全部任务。
- **发布后检查失败**　先核对最新正式版和 GitHub 下载可用性。公开后不会自动删除或降级。安装故障按[部署与回退](../README.md)恢复，修复通过新版本发出。

## 仓库设置

这些保护保存在 GitHub 仓库中，复制源码时需要单独配置。

- `main` 要求 PR，所需批准数为 0。要求分支与基线同步，并将 GitHub Actions 的 `CI required` 设为必需检查。对管理员同样生效，禁止强推和删除。
- 组织名和审批人分开配置。更换审批人时，同步更新 GitHub 环境、`release.py` 的 `PRODUCTION_REVIEWER` 和审批测试。
- `production` 只接受类型为 tag 的 `v*.*.*`，指定 `Weakcat` 为审批人，允许本人审批，关闭管理员绕过。版本格式还要经过脚本的严格校验。
- 工作流使用 GitHub 标准托管运行器。构建和测试仅有读取权限。只有获批的发布任务申请写入发布、构建证明及 OIDC 所需权限，无需个人令牌或内网凭据。第三方下载固定校验值，Actions 固定完整提交。
- 托管端使用 Go 1.26 系列、Node 24 与锁定的 Playwright。更新 HC 或 actionlint 时一并核实上游归档摘要。前端和安装脚本变更后可按[本地测试说明](../../web-terminal/README.md#测试)复查。发布策略的离线单测命令为 `python3 -m unittest discover -s deploy/ci -v`。
