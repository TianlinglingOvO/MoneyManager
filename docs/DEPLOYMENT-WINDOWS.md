# 在 Windows 部署 SMB

本机使用可直接双击 `打开 SMB.cmd`。该入口会创建初始 `.env`，并在源码首次运行时安装依赖和构建。发布包已经带有构建产物和运行依赖。保持 SMB Service 窗口打开即可继续使用。

如需外网访问，先按 [Cloudflare 配置指南](DEPLOYMENT.md) 准备 Access 应用。全新部署可使用以下命令：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\initialize-local-config.ps1 `
  -AllowedEmail "你的邮箱" `
  -CloudflareTeamDomain "你的团队名.cloudflareaccess.com" `
  -WebAudience "网页应用 Audience Tag" `
  -McpAudience "MCP 应用 Audience Tag"
```

已有 `.env` 时编辑现有配置，迁移时保留客户端依赖的令牌。按 Cloudflare 控制台的 Windows 连接器说明安装 `cloudflared` 服务。Windows 本地管理的隧道可参考 [配置模板](../deploy/cloudflared-config.yml.example)。

验证前台生产服务后，先关闭该进程，再按需注册登录启动任务：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-production.ps1
# 前台验证后关闭该进程，再运行下一条
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1
```

默认任务名为「寸金记账」。任务在当前 Windows 用户登录后启动，失败时自动重试。Cloudflare Tunnel 用自己的 Windows 服务运行。快照与恢复使用 [跨平台命令](RECOVERY.md)。如果计划换到 Mac mini，按 [迁移步骤](DEPLOYMENT-MACOS.md#从-windows-迁移) 保留旧服务直到切换。
