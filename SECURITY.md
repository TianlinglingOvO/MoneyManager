# 安全政策 / Security Policy

SMB 保存的是个人财务数据，安全问题会被优先处理。

## 报告漏洞

请**不要**在公开的 Issue、讨论区或 PR 里贴出漏洞细节。

1. 首选：在本仓库的 **Security → Report a vulnerability** 提交私密报告（GitHub 私密漏洞报告）。
2. 如果看不到这个入口：开一个不含任何细节的 Issue，标题写“安全问题，请联系我”，维护者会与你私下沟通。

报告里请尽量写清：受影响的版本（`package.json` 或 `/health` 里的版本号）、复现步骤、你认为的影响范围，以及是否需要登录或特定配置才能触发。请不要附带任何真实的账目、令牌或域名。

## 支持的版本

只有最新发布的版本会得到安全修复。升级步骤见 [CHANGELOG](CHANGELOG.md) 中每个版本的“Upgrade notes”。

## 范围说明

这些属于安全问题：

- 绕过 Cloudflare Access 校验或 `MCP_API_TOKEN` 校验访问 `/api/v1` 或 `/mcp`
- 跨站写入、注入，或让日志、状态接口泄露金额、备注、凭据、路径
- 让账本数据被静默篡改或破坏的缺陷，包括备份与恢复流程

这些通常不属于：

- 本机 `AUTH_MODE=disabled` 时可以免登录访问。这是只监听 `127.0.0.1` 的本地模式的预期行为
- 只影响开发工具（测试、构建、lint）且不会进入 `dist-server` 的依赖公告
- 需要先拿到运行 SMB 的那台电脑的完整控制权才能利用的问题

---

**English summary.** Please report vulnerabilities privately through **Security → Report a vulnerability** on this repository, not in public issues. If that entry is unavailable, open an issue with no details asking the maintainer to contact you. Only the latest release receives security fixes. Bypassing the Cloudflare Access or MCP token checks, cross-site writes, injection, leaking amounts, notes, or credentials through logs or status endpoints, and silent ledger corruption are in scope; unauthenticated access in the loopback-only `AUTH_MODE=disabled` mode is expected behaviour.
