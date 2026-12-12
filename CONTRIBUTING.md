# 参与贡献

感谢你愿意改进 SMB。这是一个单人自用的私人账本，所以最看重的是：**不丢数据、不猜数字、改动可验证**。

## 准备环境

需要 Node.js 22 或更高版本。

```bash
npm ci
cp .env.example .env     # 默认 AUTH_MODE=disabled，只监听本机
npm run dev              # API 在 8788，Vite 在 5173
```

`npm run dev` 和正式服务读取同一个 `.env`。如果这台机器上已经在用 SMB 记真实的账，请先看 [CLAUDE.md](CLAUDE.md) 里“Dev and production share `.env`”一节，用单独的 `DATABASE_PATH` 和 `PORT` 起一个临时服务，不要对着真实账本开发。

## 提交前检查

```bash
npm run check    # 格式检查 + lint + 两套类型检查 + 全部测试
npm run build    # 字体 → 类型检查 → Vite 构建 → 打包服务端
```

- 格式由 Prettier 统一，改完运行 `npm run format`；ESLint 只查正确性（未使用的变量、Hooks 规则等），不管风格。
- 测试只使用临时目录里的 SQLite，不会读写真实账本，也不会访问 Google Drive 或 OpenClaw。
- 看得见的界面改动，请在 1440×900、1024×768 和 412×915 三种宽度下都看一遍，并在 PR 里附截图。

## 代码放在哪里

| 位置 | 内容 |
| --- | --- |
| `shared/` | Zod 校验、类型，以及前后端必须一致的纯规则（如订阅周期推算） |
| `server/*.ts`、`server/<服务>/` | 领域服务。账本（`repository/`）、资金（`funds/`）、事项（`matters/`）、OpenClaw 控制（`openclaw-control/`）各是一个目录：`index.ts` 导出对外的那个类，方法按职责分在不同文件里，下层不调用上层 |
| `server/routes/` | REST 路由，只做校验和调用服务 |
| `server/mcp/` | MCP 工具，按领域分文件，同样只调用服务 |
| `db/migrations.ts` | 数据库迁移，只能追加新编号；`db/schema.ts` 是当前结构的参考，由测试保证两者一致 |
| `src/pages/` | 页面；页面文件只留查询和状态，表单、分栏和卡片放在同名子目录（`matters/`、`funds/`、`insights/`） |
| `src/components/` | 跨页面复用的组件 |
| `src/styles/` | 样式按区域分成带编号的文件，由 `src/styles.css` 按顺序导入。编号就是层叠顺序：后面的文件会覆盖前面同等权重的规则，所以新规则写进对应区域的文件，不要靠调整导入顺序来“赢” |
| `tests/` | Vitest，接口用 Supertest，界面用 React Testing Library |

业务规则写在服务里，路由和 MCP 工具共用同一套方法；不要在路由或工具里各写一份。

## 必须遵守的约束

完整列表在 [AGENTS.md](AGENTS.md)，动手前请读一遍。最容易踩到的几条：

- 金额一律用整数“分”；外币账户必须填实际金额，不查也不猜汇率。
- “今天”和周期边界以账本时区为准，不用浏览器或服务器的本地时钟。
- 账户余额只由期初余额加追加式流水得出，不新增可直接修改的余额字段。
- 普通删除都是软删除；不使用 `window.confirm` / `alert` / `prompt`。
- 改动数据库结构时新增一条迁移，同时更新 `db/schema.ts` 和 `AGENTS.md` 里的“当前版本”。
- 改了某条约束，就在同一次改动里更新 `AGENTS.md`、`CHANGELOG.md` 和相关的 `docs/*.md`。

## 不要提交的内容

真实域名、邮箱、Cloudflare AUD、令牌、数据库、备份和个人截图都不进仓库，测试数据也一样；示例请用 `money.example.com` 这类占位符。

## 提交与 PR

- 提交信息用祈使句英文，例如 `Refine insights navigation`。
- PR 说明里写清：行为或数据上的变化、如何验证、是否涉及迁移或配置，以及界面截图。
- 版本号只在 `package.json` 维护：修复递增补丁版本，向后兼容的新功能递增次版本。
- 部署与发布的变更在 macOS、Linux、Windows 上跑 CI。合并审查通过的 PR 后可按 [发布流程](docs/RELEASE.md) 生成 GitHub Release 草稿。
