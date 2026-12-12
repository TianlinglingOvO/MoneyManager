# 备份与恢复

以下命令在应用根目录执行，适用于 macOS、Linux 和 Windows。Windows PowerShell 可将 `npm` 写成 `npm.cmd`。

## 本地快照

```sh
npm run backup:snapshot -- pre-deploy
node scripts/verify-sqlite.mjs "backups/local/money-pre-deploy-时间.sqlite"
```

用第一条命令返回的文件路径替换示例。命令通过 SQLite 生成一致性快照，再检查完整性和外键。默认保存在 `backups/local/`，设置了 `BACKUP_LOCAL_DIR` 时使用配置目录。生产应用也会按账本时区每天创建本地快照，可以在设置页点「立即备份」。迁移或恢复应使用快照文件。运行中的 SQLite 账本可能有 `-wal` 文件，单独复制主文件容易漏掉最新写入。

手动备份和恢复演练使用与服务相同的配置读取规则。如果服务通过 `DOTENV_CONFIG_PATH` 或 `dotenv_config_path=...` 指定了环境文件，运行备份和演练时也要指定同一文件，并沿用服务的 `DATABASE_PATH`、`BACKUP_LOCAL_DIR` 和 `DOTENV_CONFIG_OVERRIDE` 设置。显式指定的配置文件无法读取时，命令会停止。

## Google Drive 加密备份（可选）

1. 安装 `age` 和 `rclone`。macOS 使用 Homebrew 时执行 `brew install age rclone`。Windows 可用 `winget install --id FiloSottile.age` 和 `winget install --id Rclone.Rclone`。
2. 已配置的账户可以迁移 rclone 配置。用 `rclone config file` 确定源和目标路径，仅把配置安全地放到实际运行 SMB 的账户下。授权失效时用 `rclone config reconnect money-drive:` 重新授权。首次配置可在 Google Cloud 启用 Drive API，创建自己的 OAuth 桌面应用客户端，再用 `rclone config` 创建名为 `money-drive` 的远端，使用 `drive.file` 权限。Windows 也可以使用 `配置Google Drive授权.cmd`。 [rclone Google Drive 指南](https://rclone.org/drive/) · [迁移 rclone 配置](https://rclone.org/remote_setup/)
3. 已有 age 恢复密钥则继续使用对应的公钥。首次配置可在离线介质上用 `age-keygen -o "<新私钥文件>"` 生成，再用 `age-keygen -y "<私钥文件>"` 查看公钥。将公钥写到 SMB 的 `BACKUP_AGE_RECIPIENT`，将远端名写到 `RCLONE_REMOTE`。应用运行时只需要公钥，离线保管私钥，丢失后将无法解密 Drive 上的备份。
4. 重启 SMB，在设置页点「立即备份」。分别确认本地快照和加密上传成功。建议再下载一份 `.sqlite.age` 做恢复演练，以确认私钥有效。

## 恢复到新文件

可以从本地的 `.sqlite` 快照恢复，或者先用 rclone 下载需要的 `.sqlite.age` 文件。指定一个尚未使用的目标文件，旧文件会被保留。建议把目标放到本机磁盘的持久目录。

```sh
npm run backup:restore -- "backups/local/money-时间.sqlite" --to "data/restored.sqlite"
npm run backup:restore -- "/path/to/money-时间.sqlite.age" --identity "/path/to/recovery-key.txt" --to "/path/to/restored.sqlite"
```

恢复命令会在目标目录下暂存快照并解密（如需），按快照记录的迁移版本核对账本表和列，再运行完整性和外键检查。校验并同步到磁盘后，命令用硬链接一次性创建完整的目标文件。请选择支持硬链接且可写的本机磁盘，例如 APFS、NTFS 或 ext4。进程被强制中止时，目标路径要么不存在，要么已有完整快照，目标目录下可能留有 `.smb-restore-*` 临时目录。每次演练都用新的文件名。

旧版 Windows 脚本 `scripts/restore-backup.ps1` 在确认后会**替换目标账本**，默认目标是项目内的 `data\money-manager.sqlite`。需要保留原账本时，使用上面的跨平台命令。

## 演练与切换正式账本

用发布包或先构建源码，再运行演练：

```sh
npm run backup:verify-restore
npm run backup:verify-restore -- "data/restored.sqlite" --no-record-status
```

省略路径会选择 `BACKUP_LOCAL_DIR` 中最新的 `.sqlite` 文件。演练在临时目录和随机回环端口启动应用，核对主要表的记录数和主键摘要，并创建、读回和清理一笔临时账目。已启用资金追踪的快照使用启用日前的临时账目，以免产生资金流水。默认只在账本中记录演练状态，使用 `--no-record-status` 可跳过这项写入。

### 修改服务实际使用的配置

1. 确认恢复文件正确后，暂停网页和所有 MCP 客户端的写入。记下当前账本路径，保留旧账本和启动配置副本，再停止应用。macOS 服务启停命令见 [开机自启](DEPLOYMENT-MACOS.md#开机自启)。
2. 根据服务的启动参数和运行环境判断哪处 `DATABASE_PATH` 会生效。

   - 默认读取应用目录的 `.env`。设置了 `DOTENV_CONFIG_PATH` 时，编辑它指向的文件。启动参数包含 `dotenv_config_path=...` 时，以该参数指定的文件为准。
   - 启动脚本或系统服务直接设置了 `DATABASE_PATH` 时，默认以进程环境中的值为准，应修改提供该变量的启动配置。
   - `DOTENV_CONFIG_OVERRIDE` 或启动参数 `dotenv_config_override=...` 只要有非空值就会开启覆盖，`false` 和 `0` 也会开启。此时如果所选环境文件定义了 `DATABASE_PATH`，应修改文件里的值。要关闭覆盖，请从启动环境中移除 `DOTENV_CONFIG_OVERRIDE`，并去掉启动参数中的 `dotenv_config_override=...`。
3. 将实际生效的 `DATABASE_PATH` 改为恢复文件的绝对路径，用原来的启动方式启动应用。检查 `/health` 和最近账目、启用日期、账户余额与流水、借款、订阅、计划、预算及账本体检。核对后再恢复写入。恢复旧版快照时，启动程序会先校验迁移前快照，再应用缺少的迁移，并保留原始备份以便回退。

SQLite 快照包含资金基线、流水、事项、预算和 OpenClaw 撤销记录。个人背景图保存在各设备的浏览器。较旧的快照也可能包含后来永久删除的账目，正式恢复前需核对快照时间。

### 回退到旧版 SMB

SMB 2.13.0 升级过的账本需要支持迁移 15 的版本。回退到 2.12.0 时，先暂停写入并保留升级后的账本及最新快照，再选一份迁移版本不高于 13 的快照，例如从 2.12.0 升级时自动保存的 `money-pre-migration-*.sqlite`。把快照还原到新路径，将旧版服务的 `DATABASE_PATH` 指向该文件。需要带着升级后的新账继续记账时，请使用兼容新版账本的 SMB。
