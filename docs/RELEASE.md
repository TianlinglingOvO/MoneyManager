# SMB 发布包

GitHub Releases 的预构建包包含网页、服务端、运行依赖和运维脚本。解压后需要本机安装 Node.js 22 LTS 的最新补丁版。要自己编译或开发，请使用源码。

| 系统 | 选择的文件 |
| --- | --- |
| Apple 芯片 Mac | `smb-<版本>-macos-arm64.tar.gz` |
| Intel Mac | `smb-<版本>-macos-x64.tar.gz` |
| Windows x64 | `smb-<版本>-windows-x64.zip` |
| Linux x64 | `smb-<版本>-linux-x64.tar.gz` |

macOS 归档还包含 `macOS/` 下的三个 Finder 控制入口。专用隧道需要自行安装 cloudflared 和配置凭据。

每个文件附有 `.sha256` 校验值。macOS 可用 `shasum -a 256 -c <归档文件>.sha256`，Linux 用 `sha256sum -c <归档文件>.sha256`。Windows 可用 `Get-FileHash <归档文件> -Algorithm SHA256` 与校验文件比对。

解压后，Windows 可双击 `打开 SMB.cmd`。macOS 或 Linux 在解压所得目录执行 `cp -n .env.example .env` 和 `npm start`，再打开 `http://127.0.0.1:8788`。Mac mini 长期部署见 [macOS 指南](DEPLOYMENT-MACOS.md)，外网和数据迁移见 [Cloudflare 指南](DEPLOYMENT.md) 与 [恢复指南](RECOVERY.md)。

已有账本升级时，先做一致性快照并验证恢复，再停止旧服务。在单独目录解压新包，核对 `.env`、账本与备份的实际路径。换目录时可以更新 macOS 开机配置并保留上一份配置。启动后核对 `/health` 版本和实际账本，再恢复写入。 [macOS 换目录与回退](DEPLOYMENT-MACOS.md#换部署目录与回退)

## 维护者打包

在与目标系统和架构一致的环境运行：

```sh
npm ci
npm run check
npm run build
npm run package:release
```

归档和 SHA-256 文件写入 `output/release/`。打包在临时目录保留已安装的生产依赖，并从解压后的包启动随机本机端口和临时 SQLite 账本，检查主页、版本和快照恢复。归档只收录预构建产物、依赖、模板、脚本与部署说明，个人配置和运行数据留在部署主机。

## GitHub 发布

1. PR 审查与合并后，等目标提交在 `main` 上通过 CI，再为该提交创建并推送与 `package.json` 一致的 `v<版本>` 标签。
2. 在 **Actions → Prepare release → Run workflow** 输入标签，或用 `gh workflow run release.yml -f tag=v$(node -p "require('./package.json').version")`（换成实际标签）。工作流会核对标签所指的提交已经通过 `main` 的 CI，所有平台使用同一个提交构建。创建或更新草稿前，会核对标签是否被移动，并要求四份归档及其 SHA‑256 校验文件全部齐备且匹配。
3. 附件上传失败时，在原 Actions 运行中选择 **Re-run failed jobs**。工作流会保留 SHA‑256 一致的附件，继续上传缺失项。GitHub 若留下空的上传占位，会先确认状态再清理。发现已上传附件校验不一致时，工作流会停止并保留该文件。请使用原运行的构建产物重试，并保留草稿中的提交标记。
4. 上传成功后，在 Releases 核对草稿说明、四份归档和四份校验文件，再由维护者发布。
