# 在 Mac mini 部署 SMB

## 安装和本机检查

1. 安装 Node.js 22 LTS 的最新补丁版。使用 Homebrew 时执行 `brew install node@22`，再执行 `export PATH="$(brew --prefix node@22)/bin:$PATH"`，用 `node -v` 和 `npm -v` 验证。
2. 把发布包解压到长期使用的目录，例如 `$HOME/Services/SMB`。Apple 芯片选 `macos-arm64`，Intel 选 `macos-x64`。若用源码，在该目录执行 `npm ci` 和 `npm run build`。
3. 新装时执行 `umask 077`、`cp -n .env.example .env`，并按需设置 `APP_TIMEZONE`。迁移旧账本时使用原有配置，按下文检查路径。用 `chmod 600 .env` 限制配置文件的读取权限。
4. 执行 `npm start`，在另一个终端检查 `curl -fsS http://127.0.0.1:8788/health`。在本机免登录模式下可以直接打开该地址的首页。使用 `AUTH_MODE=cloudflare` 时，通过受保护域名登录网页和访问 API。验证后用 Ctrl+C 停止前台服务。

服务默认监听本机的 `127.0.0.1:8788`。可以通过 `DATABASE_PATH` 和 `BACKUP_LOCAL_DIR` 把账本和快照存放在应用目录之外。相对路径以应用目录为基准。填写绝对路径时使用实际完整路径，Node 不会展开 `~` 或 `$HOME`。账本保存在本地磁盘，异地保存的是一致性备份。 [备份和恢复指南](RECOVERY.md)

## 开机自启

在应用目录，用负责运行 SMB 的普通账户执行。若已通过用户级 LaunchAgent 启动过同一服务，先卸载并移走旧启动项，避免端口冲突。安装系统配置时会请求管理员权限。

```sh
npm run service:install:macos -- --node "$(command -v node)"
sudo launchctl print system/com.sutady.moneybook
curl -fsS http://127.0.0.1:8788/health
```

脚本会将 `com.sutady.moneybook.plist` 安装到 `/Library/LaunchDaemons`。系统在开机后加载，应用以该普通用户的权限运行并沿用 SMB 的 Node 启动器。服务的 `PATH` 包含 Homebrew 标准目录，便于调用 `age` 和 `rclone`。日志位于应用目录的 `logs/smb.log` 和 `logs/smb-error.log`。如需先检查配置，可给安装命令加 `--print`。

如果配置已写入而 `launchctl` 加载失败，处理报错后，用同一账户和同一条命令重试。脚本会沿用相同的配置；若应用路径、Node 路径或账户变了，先用 `--print` 核对配置。

### 日常开关

安装系统服务后，在 Finder 中打开项目的 `macOS/` 文件夹，双击所需文件。打开和关闭时如提示 Password，输入 Mac 管理员密码并按回车，输入过程不显示字符。

| Finder 文件 | 终端命令 | 效果 |
| --- | --- | --- |
| 查看状态.command | `npm run service:macos -- status` | 检查本机服务和已安装的专用隧道 |
| 完全关闭SMB.command | `npm run service:macos -- stop` | 先停止专用隧道，再停止账本，重启后仍保持关闭。保留账本和备份 |
| 开启SMB.command | `npm run service:macos -- start` | 先启动账本，确认身份验证后再启动已安装的专用隧道，恢复开机自启 |

这些操作仅管理本目录对应的 `com.sutady.moneybook` 和 `com.sutady.moneybook.tunnel`。其他方式运行的服务和通用 cloudflared 需单独管理。关闭期间自动备份和提醒暂停。状态检查只验证本机，开通后还要从外网登录域名验证。

### 换部署目录与回退

保留旧目录、旧版 Node 路径和配置。准备好新目录的 `.env` 与生产构建，确认新旧配置指向预期的账本与备份目录。换目录时可以使用绝对路径继续使用原账本。先做一次快照并暂停写入，再进入新目录执行：

```sh
npm run service:install:macos -- --update --node "$(command -v node)"
curl -fsS http://127.0.0.1:8788/health
```

命令先暂存当前 plist，再卸载旧服务并加载新配置。加载成功后，才用已写好内容和权限的文件原子替换 `/Library/LaunchDaemons/com.sutady.moneybook.plist.previous`。写入候选文件或重命名失败时，上一份回退配置仍可用，脚本会尝试恢复切换前的配置和加载状态。若系统已加载新配置，但验收发现应用状态异常，从包含新版脚本的目录执行以下命令回到上一次保存的配置：

```sh
npm run service:install:macos -- --rollback
```

回退只切换自启配置。若换目录时也升级了数据库结构，先确认旧程序兼容当前账本。需要退回 2.12.0 时，先按恢复指南准备升级前的快照。 [回退到旧版 SMB](RECOVERY.md#回退到旧版-smb)

只修改服务当前读取的环境文件时，用 `sudo launchctl kickstart -k system/com.sutady.moneybook` 重启。切换恢复账本时，先暂停写入并卸载服务，更新实际生效的 `DATABASE_PATH`，再从原 plist 路径重新加载。 [如何找到生效配置](RECOVERY.md#修改服务实际使用的配置)

```sh
sudo launchctl bootout system/com.sutady.moneybook
# 在这里更新服务实际使用的 DATABASE_PATH
sudo launchctl bootstrap system /Library/LaunchDaemons/com.sutady.moneybook.plist
```

在「系统设置 → 节能」检查防止自动睡眠和断电后来电启动选项。实际重启一次，在未登录桌面时验证服务。启用了 FileVault 的设备要把冷启动解锁纳入验收。 [Apple 节能设置](https://support.apple.com/en-by/guide/mac-help/mchlp1168/mac) · [Apple FileVault 文档](https://support.apple.com/en-gb/guide/security/sec8447f5049/web)

## 手机外网访问

按 [Cloudflare 和 MCP 指南](DEPLOYMENT.md) 确认应用使用 `AUTH_MODE=cloudflare`，再把 `cloudflared` 安装为独立开机服务。

- **Cloudflare 控制台管理的隧道**从现有 Tunnel 获取 macOS 连接器命令，按控制台指引安装为系统服务。公共域名、Access 规则和指向 `http://127.0.0.1:8788` 的路由可以沿用。
- **本地管理的隧道**将配置和隧道凭据安全地放入 `/etc/cloudflared`，核对凭据路径后用 `sudo cloudflared service install` 安装为开机服务。凭据和含令牌的命令仅在本机使用。 [macOS 配置模板](../deploy/cloudflared-macos.yml.example) · [Cloudflare macOS 服务指南](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/macos/)

### 安装 SMB 专用隧道（云端管理）

在 Cloudflare 中配置受 Access 保护的主机名，服务指向本机实际地址（默认 `http://127.0.0.1:8788`）。先设置 `.env` 中的 `AUTH_MODE=cloudflare` 和验证参数并重启 SMB。确认旧主机连接器已停止，且本机没有其他服务运行同一隧道。仅在 Mac 上还没有 cloudflared 时用 Homebrew 安装它。

在 zsh 中执行以下命令。按提示仅粘贴隧道令牌，不要粘贴整条安装命令。令牌文件应归当前用户所有且权限为 600。已保存令牌时跳过创建步骤，避免覆盖原文件。

```zsh
umask 077
mkdir -p data
read -rs 'tunnel_token?Cloudflare Tunnel token: ' && print -rn -- "$tunnel_token" > data/cloudflared.token
unset tunnel_token
npm run tunnel:install:macos -- --cloudflared "$(command -v cloudflared)"
npm run service:macos -- status
```

可用 `--token-file /绝对路径` 指定其他私有令牌文件。安装器会检查本机健康接口和未登录请求是否被拒绝。使用 `--print` 仅预览配置。专用服务以当前普通用户运行，使用回环地址 `127.0.0.1:20249` 检查连接，日志为 `logs/tunnel.log` 和 `logs/tunnel-error.log`。更换目录时还需对隧道安装命令加 `--update` 并核对令牌路径。停用 Access 前先关闭并卸载专用隧道，避免公开免登录账本。

迁移同一个域名前，在 Mac 本机演练。正式切换时，让原域名只有一份承接写入的账本。

## 从 Windows 迁移

1. **演练。** 用 `npm.cmd run backup:snapshot -- mac-rehearsal` 生成一致性快照。在 Mac 上把快照还原到单独路径，并用 `npm run backup:verify-restore -- "data/rehearsal.sqlite" --no-record-status` 验证（替换为实际路径）。Windows 可以继续记账，Mac 的演练副本只供本机检查。 [跨平台恢复命令](RECOVERY.md)
2. **迁移配置。** 私下迁移 Windows 服务实际读取的环境文件，把由启动配置提供的设置带到 Mac 对应的配置里。核对数据库路径、备份路径和可选代理地址。沿用原域名时，保留 Access 配置、`MCP_API_TOKEN` 和 `MCP_REQUIRE_CF_ACCESS` 的当前值。已启用 Drive 备份时，迁移 rclone 授权并妥善保管原 age 恢复私钥的离线副本。账本时区随 SQLite 数据库迁移。 [如何找到生效配置](RECOVERY.md#修改服务实际使用的配置)
3. **正式切换。** 暂停网页和 AI 客户端写入，停止 Windows 的 SMB 进程和自启任务（如果注册过），再停掉旧 Tunnel 连接器。用 Windows 原配置生成最后一份 `npm.cmd run backup:snapshot -- mac-cutover`。把快照还原到 Mac 上的新路径，更新 Mac 服务实际使用的 `DATABASE_PATH` 并启动 SMB，最后启用 Mac 的连接器。
4. **验收。** 核对 `/health` 版本、手机蜂窝网络登录、最近账单、账户余额、预算、借款、订阅和计划。用 OpenClaw 和已接入的其他 MCP 客户端做只读查询。检查手动快照和已启用的加密上传，再做一次恢复演练。验收后恢复正常写入。

浏览器里的个人背景保存在原设备。使用相同域名时，原浏览器和已安装的 PWA 可以继续访问同一地址。

OpenClaw 可以稍后一起迁移。它和 SMB 同在 Mac 时，只要网关在原端口提供 hook，就可以继续用 `http://127.0.0.1:18789/hooks/agent`。每日待办提醒是可选功能，Muse AI 等客户端通过 `/mcp` 查询或记账无需启用提醒，可以等 OpenClaw 迁完再补 hook 配置。

### 回退到 Windows

1. 暂停网页和所有 AI 客户端写入，停用 Mac 的 Tunnel 连接器和 SMB 服务，防止它们自动重启。此时 Windows 的 SMB 和连接器继续保持停用。
2. 如果 Mac 上没有需要带回的新写入，沿用原 Windows 账本，直接进入第 4 步。如果 Mac 已有新账、账单改动或其他需要保留的写入，用 Mac 服务原来生效的配置执行 `npm run backup:snapshot -- mac-rollback`。把这份最新快照传回 Windows。
3. 在 Windows 准备支持该快照数据库版本，并同时提供 `backup:restore` 和 `backup:verify-restore` 命令的 SMB 发布包或构建。优先使用与 Mac 上相同版本的 Windows 发布包。如果旧 Windows 版本缺少任一命令，先准备符合这两个条件的版本。然后在该版本的应用目录执行下面的命令，把快照恢复到本机磁盘上的新路径并验证，原 Windows 账本继续保留。

   ```powershell
   npm.cmd run backup:restore -- "C:/迁移/money-mac-rollback-时间.sqlite" --to "data/mac-rollback.sqlite"
   npm.cmd run backup:verify-restore -- "data/mac-rollback.sqlite" --no-record-status
   ```

   用实际快照路径替换示例，确保目标路径尚未使用。演练通过后，把 Windows 服务实际使用的 `DATABASE_PATH` 指向恢复的新文件。 [恢复与切换配置](RECOVERY.md#修改服务实际使用的配置)

4. 先在 Windows 启动 SMB，检查本机 `/health`。通过后再启用 Windows Tunnel 连接器，登录核对最后几笔账目和余额。如果带回了 Mac 的快照，确认能查到 Mac 上的最后写入。验收通过后再恢复网页和 MCP 写入。
