# GEMINI.md

本文件为 Gemini 智能体与模型工作流（包括 Antigravity、Gemini Code Agent 及 CLI 工具链）在本项目（MoneyManager / SMB — Sutady Moneybook）中的开发、调试与架构安全指南。

本文件全面整合了项目现存的 `AGENTS.md`（核心领域不变量与架构安全红线）与 `CLAUDE.md`（运行命令、生产拓扑与运维避坑指南），并针对 Windows 环境下的 PowerShell 7、Node 22 / uv 工具链及 Gemini 操作特点进行了专属适配。

> [!IMPORTANT]
> **权威规则声明**：`AGENTS.md` 与本文件记录了本项目的核心业务不变量与架构红线。任何行为变更必须同步更新 `AGENTS.md`、`GEMINI.md`、`CLAUDE.md`、`CHANGELOG.md` 及相关 `docs/*.md`。在开发或重构时，严禁违反或弱化任何一条安全红线。

本文的 PowerShell 示例用于 Windows 开发机。Mac mini 常驻服务、Windows 数据迁移和跨平台恢复的操作入口见 [macOS 部署](docs/DEPLOYMENT-MACOS.md)、[恢复](docs/RECOVERY.md) 和 [发布](docs/RELEASE.md)。正式服务还在使用当前目录时，在隔离副本里构建和测试。

---

## 1. 项目概览与技术定位

- **产品定位**：`SMB — Sutady Moneybook`，定位为**单人自用的私人账本**。所有账目数据只保存在用户本机 SQLite 中，支持 PC 与手机浏览器访问，并可作为 PWA 安装。
- **AI 解耦原则**：SMB 自身**不包含任何内置 AI 模型调用或外部分析请求**。AI 助手（如 OpenClaw 或其他 MCP 客户端）通过本项目提供的标准 Streamable HTTP MCP 协议接口对接；所有账目解释与建议完全由外部 AI 负责。
- **品牌与视觉资产**：外部标识统一使用 `#291D3A`、`#F06B55`、`#FFF3E4`，主题切换绝不重着色；图标由 `public/` 下 SVG 管理，PNG 资源由 `scripts/build-brand-assets.ps1` 生成。
- **技术栈架构**：
  - **前端**：React 19 + React Router 7 + TanStack Query + Vite (PWA)，图表库使用 Recharts（必须按需懒加载）。
  - **服务端**：Node.js 22+ (基于原生 `node:sqlite`) + Express 5 (ESM)，使用 esbuild 打包至 `dist-server/index.js`。
  - **持久化**：原生 `node:sqlite` `DatabaseSync` 单例，开启 WAL 模式与 `synchronous=FULL`，通过 `db/migrations.ts` 顺序执行迁移（当前版本 15）。`db/schema.ts` 维护当前 Drizzle ORM 参考镜像（由 `tests/schema-mirror.test.ts` 保障与真实库严格一致）。
  - **协议接口**：REST API (`/api/v1`) 与标准 Streamable HTTP MCP (`/mcp`，内置 70+ 个财务与系统工具)。

---

## 2. 宿主环境与 Gemini 工具链适配规范

宿主系统为 **Windows 11**，默认交互终端为 **PowerShell 7 (`pwsh`)**。Gemini Agent 必须严格遵守以下宿主与命令执行规范：

### 2.1 Node.js 生产进程保护红线（致命操作警告）
- 本机正在通过系统 Node.js 运行真实的记账服务（端口 `8788`，由用户通过 `打开 SMB.cmd` 启动，进程由 `scripts/start-server.mjs` 守护）。
- **严禁执行 `killall node`、`taskkill /f /im node.exe` 或任何无条件终止全部 Node 进程的命令**，这会导致用户的生产记账服务中断崩溃。
- 如需升级 Node 或执行冲突维护，必须先提示用户，并在停服后方可操作。

### 2.2 PowerShell 与 Windows 命令规范
- 在 Windows 环境下执行 npm 脚本，优先使用 `npm.cmd`（例如 `npm.cmd test`, `npm.cmd run dev`）。
- 路径中普遍包含空格或中文字符，所有在终端运行的命令参数与路径**必须使用双引号包裹**。
- 文件读写必须严格使用 **UTF-8** 编码。代码中的不可见字符（如 BOM `\uFEFF`、全角空格 `\u3000`）必须书写为转义字符，严禁直接输入字面量。
- 运行 `scripts/` 目录下的 PowerShell 脚本时，系统默认执行策略会拦截，必须显式附加绕过参数：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\<name>.ps1
  ```

### 2.3 Python 与其他工具链约束
- 若涉及 Python 工具，必须使用 `uv`（`uv init`、`uv add`、`uv run`、`uv sync`），每个项目使用独立的 `.venv`。**严禁向系统全局 Python 3.10 执行 `pip install`**。
- 复杂或 Linux 专属命令可委托 WSL2（Ubuntu 24.04），通过 `wsl -e bash -lc "<command>"` 调用。

### 2.4 Git 仓库安全目录
- 仓库底层所有权可能与当前执行账户不同，直接运行 `git` 可能会报 `dubious ownership` 错误。执行 Git 命令时建议附加安全目录参数：
  ```powershell
  git -c safe.directory=D:/Application/MoneyManager <command>
  ```
- 默认在本地 `main` 分支维护提交；未经用户显式要求，严禁向远程推送（push）或关联未授权的远程仓库。

### 2.5 网络代理说明
- 本机运行 v2rayN（TUN 模式，系统代理端口 `127.0.0.1:10809`）。若终端遇到网络超时或下载中断，可为当前会话注入代理环境变量：
  ```powershell
  $env:HTTPS_PROXY="http://127.0.0.1:10809"
  ```

---

## 3. 常用开发、测试与质量门禁命令

| 操作类别 | 命令（Windows pwsh） | 说明与注意事项 |
| --- | --- | --- |
| **运行全部测试** | `npm.cmd test` | 运行 Vitest 测试（测试完全在临时目录 SQLite 运行，不读写真实账本） |
| **单文件测试** | `npm.cmd test -- tests/funds.test.ts` | 针对特定测试文件进行快速验证 |
| **单用例测试** | `npm.cmd test -- tests/funds.test.ts -t "baseline"` | 针对匹配用例名称的单个测试运行 |
| **类型检查** | `npm.cmd run typecheck` | 同时校验前端 `tsconfig.json` 与服务端 `tsconfig.server.json` |
| **代码格式化** | `npm.cmd run format` | 执行 Prettier 自动格式化（规则在 `.prettierrc.json`） |
| **格式检查** | `npm.cmd run format:check` | 验证代码是否完全符合 Prettier 规范 |
| **代码检查** | `npm.cmd run lint` | 执行 ESLint 校验（typescript-eslint 与 React hooks 正确性规则） |
| **全门禁检查** | `npm.cmd run check` | 串联运行 `format:check` + `lint` + `typecheck` + `test`，提交前必须全绿 |
| **生产构建** | `npm.cmd run build` | 构建字体 -> 前端 tsc -> Vite 前端构建 -> esbuild 服务端打包 |
| **创建备份快照** | `npm.cmd run backup:snapshot -- <label>` | 导出经完整性检查（integrity_check + foreign_key_check）的本地 SQLite 快照 |
| **验证快照还原** | `npm.cmd run backup:verify-restore` | 在临时目录还原快照并校验记录数与 SQLite 数据库完整性 |

> [!WARNING]
> **npm 操作避坑指南**：本项目在执行多包同时安装、`npm update` 或 `npm audit fix` 时，容易触发 npm arborist 崩溃（`reading 'edgesOut'` 错误）。若需安装依赖，必须**单个依赖附带显式版本号**逐个安装。

> [!TIP]
> **构建环境临时目录适配**：在受限沙箱或跨驱动器权限隔离环境中执行 `npm.cmd run build` 时，`workbox-build` 底层打包器可能因回溯系统默认临时目录而产生 `EPERM` 报错。若遇到此类情况，可在构建会话中将临时目录重定向至工作区内（例如在 pwsh 中预设 `$env:TEMP="$PWD\output\temp"; $env:TMP="$PWD\output\temp"`），即可顺利完成 PWA Service Worker 生成。

---

## 4. 运行环境隔离与共享 `.env` 安全避坑

### 4.1 生产与开发共享 `.env` 的陷阱
在已部署的生产机器上，项目根目录下的 `.env` 是真实的生产配置：
- `PORT=8788`：生产服务端口。
- `DATABASE_PATH=./data/money-manager.sqlite`：**真实的生产账本数据库**。
- `AUTH_MODE=cloudflare`：生产环境的 Cloudflare 鉴权模式。

直接运行 `npm.cmd run dev` 会带来以下冲突：
1. `dev:server` 会因 `8788` 端口已被生产服务占用而报错退出；
2. `dev:web`（Vite 前端，端口 5173）硬编码将 `/api` 代理到 `127.0.0.1:8788`，意味着直接访问前端就是在调用**生产 API**！
3. 任何启动后端的行为，都会自动对 `DATABASE_PATH` 执行未执行的数据库迁移。

### 4.2 独立隔离调试服务器启动方法
严禁在未经用户允许的情况下向生产库写入测试数据。若需启动独立的后端服务进行联调，必须在终端通过会话级环境变量覆盖默认配置：
```powershell
$env:AUTH_MODE="disabled"
$env:PORT="8791"
$env:DATABASE_PATH="output/preview.sqlite"
$env:BACKUP_LOCAL_DIR="output/backups"
npm.cmd run dev
```

### 4.3 绝不泄露机密信息
**严禁读取、打印或记录 `.env` 或 `~/.openclaw/.env` 中的具体密钥值**（包括令牌、Cookie、真实域名、邮箱、Cloudflare AUD 等）；仅允许在日志或对话中提及环境变量名。

---

## 5. 项目模块结构与分层架构

```
MoneyManager/
├── src/                    # 前端代码 (React 19 + Vite PWA)
│   ├── pages/              # 页面根入口 (InsightsPage, BillsPage, MattersPage, FundsPage, etc.)
│   │   ├── matters/        # 事项子模块 (借款/还款、订阅/缴费、计划分 Tab 与表单)
│   │   ├── funds/          # 资金子模块 (账户网格、激活向导、流水明细、转账、校准)
│   │   └── insights/       # 洞察子模块 (汇总卡片、趋势图、概况列表、分类构成)
│   ├── components/         # 公共 UI 组件 (QuickEntry 记账抽屉、BottomSheet、ConfirmSheet 等)
│   │   └── entry/          # 记账抽屉拆分表单组件
│   ├── styles/             # 按区域编号的样式文件 (NN-area.css)，由 styles.css 严格按序引入
│   ├── api.ts              # 单一 Fetch 请求层，写操作强制附带 expectedUpdatedAt
│   ├── form-state.ts       # 表单脏检查 hook (useDirtyCheck)，保障未保存退出拦截
│   ├── ledger-clock.tsx    # 账本时钟 (从 /api/v1/settings 同步)，禁止直接使用本地浏览器时间
│   └── motion.ts           # 全局动效集中定义
├── server/                 # 服务端代码 (Express 5 + ESM)
│   ├── routes/             # REST 路由 (ledger, funds, budgets, matters, system)
│   ├── mcp/                # MCP 工具定义 (按领域拆分工具文件，由 transport.ts 挂载)
│   ├── repository/         # 账本核心服务 (LedgerRepository: 分类、账目、提案、回收站)
│   ├── funds/              # 资金核心服务 (FundsService: 账户、流水、转账、校准、退款)
│   ├── matters/            # 事项核心服务 (MattersRepository: 借贷、订阅、计划)
│   ├── openclaw-control/   # OpenClaw 控制服务 (提案模式、直接模式、幂等重放、操作快照)
│   ├── app.ts              # Express 组装根节点 (中间件、鉴权、路由挂载)
│   ├── database.ts         # node:sqlite 单例包装与 WAL 配置
│   └── services.ts         # 统一构建并注入全量服务图谱
├── shared/                 # 前后端共享代码 (Zod 校验模型、TypeScript 类型、账期纯算法)
├── db/                     # 数据库迁移 (migrations.ts) 与 schema.ts 参考镜像
└── tests/                  # Vitest 单元与集成测试 (覆盖率与回归测试)
```

### 服务层组织规范（分层继承模式）
服务目录（如 `server/funds/`、`server/matters/`、`server/repository/`）均遵循分层继承模式：
- 目录内的 `index.ts` 导出供外部使用的最终服务类；
- 各功能模块拆分为抽象类（如 `base.ts` → `accounts.ts` → `movements.ts` → `transfers.ts` → `adjustments.ts`），每一层仅继承下层，共享同一个数据库 savepoint 和事务上下文；
- 严禁下层反向依赖上层；跨模块的整合逻辑一律收拢在 `index.ts` 中。
- **业务规则必须写在服务中**，REST 路由与 MCP 工具仅作为入参校验和结果转发，严禁包含任何独立业务规则。

### 共享纯模块、辅助工具与私有目录
- **禁止重复实现共享规则**：
  - 前端：`src/category-composition.ts`（分类构成过滤、占比计算与扇区自适应间距）、`src/insights-comparison.ts`（同进度对比标签）、`src/appearance.tsx` + `src/device-background.ts` + `public/theme-boot.js`（外观、设备背景与首屏主题启动）、`src/utils.ts`（金额解析/格式化与 URL 日期校验）、`src/components/AccountPicker.tsx` / `CategoryFilterPicker.tsx` / `FundsMissingAccountDetails.tsx`（专用选择与复核组件）。
  - 服务端：`server/ledger-date.ts`（账本时区“今日”）、`server/stable-hash.ts`（请求指纹）、`server/csv.ts` 与 `server/exports.ts`（CSV 与全量导出）。
  - 共享层：`shared/billing.ts#addBillingPeriod`（账期周期计算纯规则）、`shared/app-metadata.ts`（对外 SMB 品牌信息与基于 `package.json` 的唯一版本号）。
- **私有与生成目录**：`data/`、`backups/`、`.env`、`output/`、`dist/`、`dist-server/`（及本地专属笔记 `CLAUDE.local.md`）均视为生成产物或私有文件，严禁提交至版本库。

---

## 6. 生产拓扑、认证机制与 MCP 规范

### 6.1 生产拓扑架构
```
Web 浏览器 / PWA ──HTTPS──► Cloudflare Access ("web", 校验邮箱 OTP)
                              │
OpenClaw (WSL)  ──HTTPS /mcp──► Cloudflare Access ("mcp", 校验 Service Token 或放行)
                              │
                    Cloudflare Tunnel ──► 主机上的 cloudflared 服务 ──► http://127.0.0.1:8788
```
- **Web UI 访问**：由 Cloudflare Access 验证 JWT 声明（`Cf-Access-Jwt-Assertion`），AUD 必须匹配 `CF_ACCESS_AUD`，且邮箱必须与 `ALLOWED_EMAIL` 完全一致。
- **MCP 访问**：必须携带 `Authorization: Bearer <MCP_API_TOKEN>` 请求头（常量时间比对，生产环境至少 32 字符），并由 `/mcp` 专属 Access 应用校验 `CF_ACCESS_MCP_AUD`（路径 `/mcp` 覆盖根路径应用）。若 `.env` 中 `MCP_REQUIRE_CF_ACCESS=false`，`/mcp` 的 Access 策略必须设为 Bypass（不可删除该应用，否则会回退受 Web 邮箱登录拦截），且该开关绝不放宽 Web UI 或 `/api/v1` 的认证。
- **Tunnel 与耦合配置**：`cloudflared` 作为应用主机上的独立服务运行，Node 服务端监听 `127.0.0.1`。模板适用于本地管理隧道，远程管理的隧道由 Cloudflare Zero Trust 控制台配置。OpenClaw 可从 WSL 或 Mac 使用 `deploy/openclaw-money-manager.json` 模板接入同一域名。变更域名、Access AUD、Team Domain、Service Token 或 `MCP_API_TOKEN` 时应核对两侧配置。 [部署指南](docs/DEPLOYMENT.md)
- **限流、状态与错误处理**：对 MCP 认证失败的请求按来源 IP 实施限流（返回 JSON-RPC 429 错误）；成功请求不计入限流。客户端 JSON-RPC 解析失败、会话缺失/过期及 GET/DELETE 会话失败必须返回合法的 JSON-RPC error，**严禁映射为通用的 HTTP 500 文案 `服务暂时无法完成请求`**。系统状态接口仅可暴露本地/远程/还原验证的时间戳与状态，以及是否由守护进程托管（`supervised`），**绝不暴露路径、命令、启动方式或凭据**。

### 6.2 OpenClaw 与 MCP 工具设计原则
- **只读标注与安全分类**：每个 MCP 工具均须在 `server/mcp/shared.ts` 的 `toolAnnotations` 中注册（并在 `server/mcp/server.ts` 保持稳定的注册顺序）；查询类工具必须严格遵循 `get_` / `list_` 命名并赋予只读安全标注。
- **两种运行模式**：
  - **确认模式（默认）**：所有新增、修改、删除操作仅生成待确认提案（Proposals），由用户在 UI“操作中心”（`/proposals`）手动审核生效；
  - **直接接管模式（Direct Mode）**：工具名前缀为 `direct_`，经用户确认授权后可立即落库生效。
- **写操作安全约束**：
  - **幂等性保障**：所有写操作必须携带唯一的 `requestId` 和稳定的 request hash；相同 `requestId` 且内容相同的重复请求必须返回原结果，内容冲突则报错拒绝。
  - **可逆操作快照**：直接模式的写操作必须生成审计快照并持久化，支持在 30 天内一键撤销（undo，撤销前需二次确认）；
  - **超时清理**：处于 `running` 状态超过 15 分钟未完结的外部操作会被后台自动置为 `failed` 并附脱敏原因；
  - **批量记账约束**：单次最多提交 20 笔，全有或全无（all-or-nothing）；**严禁自动推断或猜测**缺失的金额、日期、收支类型或分类。
- **每日提醒、加密备份与参数/日志安全**：
  - **每日提醒服务（`server/openclaw-reminder.ts`）**：默认关闭，仅在完整配置 Hook URL、token、channel 与 recipient 时启用；依账本时钟每日检查订阅与计划待办数量，仅在有待办时调用 Hook（使用每日唯一 `smb-reminder-<date>` 幂等键，最多尝试 6 次），仅发送计数而**绝不发送名称、金额或备注**，也不在状态或日志中暴露 Hook URL 或 token。
  - **生产每日备份（`server/backup.ts`）**：定时写入本地快照并通过 `rclone` 将 `age` 加密后的备份上传至 Google Drive（使用个人 Google OAuth 客户端，由 `配置Google Drive授权.cmd` 配置；恢复步骤见 `docs/RECOVERY.md`）。
  - **布尔参数与日志脱敏红线**：布尔查询参数仅在值为 `"true"` 或 `"1"` 时为真，**严禁使用 `z.coerce.boolean()`**（会把 `"false"` 误转为 `true`）；严禁记录凭据、备注、金额或敏感请求体，未捕获的请求错误日志仅允许记录 method、path 与 error name。

---

## 7. 架构安全红线与核心领域不变量

### 7.1 SQLite 权威数据源原则
- SQLite 数据库是系统**唯一且排他的真实数据源**。浏览器本地存储（LocalStorage / IndexedDB）仅允许存放外观配置、设备背景、列表筛选记忆等，**严禁缓存账本记录副本、金额或备注草稿**。
- 持久化数据库强制使用 WAL 模式与 `synchronous=FULL`。所有迁移和备份快照必须通过 `integrity_check` 与 `foreign_key_check`。

### 7.2 日期与时区不变量
- `localDate` 为交易发生日期（`YYYY-MM-DD`），`createdAt` 为系统记录时间。
- 周期切分（周/月/年）、“今天”以及相对日期计算必须使用从 `/api/v1/settings` 获取的 `LedgerClock`，**绝对禁止使用客户端浏览器本地时钟或 `new Date()`**。
- 服务端必须通过 getter 实时读取最新账本时区配置，确保修改时区后无需重启立即全局生效。

### 7.3 资金系统（Funds）不变量
- **自愿启用（Opt-in）与不追溯历史**：
  - 资金账户跟踪为可选功能；系统绝对不可对启用日期（`funds.started_on`）之前的账目强制要求绑定账户。
  - 启用瞬间，所有存量历史交易快照进入 `funds_baseline_transactions`。基线记录永不自动关联账户、不计入流水、不报漏绑账户问题；未经用户明确确认，严禁为基线记录分配账户。体检仍会结合 `localDate >= startedOn`，但必须同时排除基线记录。
  - **漏绑账户体检（`FundsMissingAccountDetails.tsx`）**：按自然月汇总为单一问题并附关联交易 ID，而非逐笔展示卡片；批量补绑仅支持 `CNY` 账户，且提交前必须预览净资金影响。
- **账户余额的数学定义与流水追溯**：
  - **账户余额 = 期初余额 + 仅追加（append-only）的 `account_movements` 流水总和**。
  - **绝不在数据库中增设或维护任何独立的 balance 余额缓存字段**。业务编辑、账户变更、软删除/恢复、退款、借贷、还款、订阅缴费、生成支出的计划完成、转账及撤销均须在同一 SQLite 事务内同步对账流水。
  - 流水列表需清晰描述每笔来源（分类与备注、转账路径、借款人），同一来源和账户后续追加的流水标记为 `change`、`reversal` 或 `restore`，**绝不合并或改写历史流水**。
  - 账户余额在启用、编辑、校准等所有场景下，均**完全允许为 0 或负数**。
- **多币种、账户生命周期与匹配规则**：
  - 账户币种支持 `CNY`、`USD`、`USDT`、`TWD`、`HKD`、`PHP`、`JPY`、`SGD`、`GBP`；默认收支账户必须是 `CNY`。
  - 账本主金额必须以整数“分”（CNY 最小货币单位）保存。涉及外币账户变动时，必须显式记录实际外币金额 `accountAmount`，**严禁猜测汇率或自动折算**。
  - OpenClaw 账户引用支持规范化的精确 ID、名称或别名，存在歧义时必须报错失败；账户在余额非零、作为默认账户或被活跃引用时禁止归档，仅完全无资金历史的账户才允许永久删除。
- **流水与退款不变量**：
  - 转账与校准属于资金内部调度，**绝不影响收支统计、预算执行或图表展示**；转账按贷记本金调拨，仅将借贷差额记为一笔独立的支出手续费。
  - 仅支持全额退款：保留原交易、从统计中排除并追加对冲流水，不支持部分退款。退款与撤销退款入口位于交易编辑抽屉（而非每行账单上）；已退款交易保持只读直至撤销退款；对未追踪（启用前或基线）交易执行退款必须指定一个 `CNY` 账户。

### 7.4 财务事项（Matters）不变量
- **与账本统计独立隔离**：借款、还款、订阅、待办计划在统计上独立于账本收支。只有显式创建 `LedgerLink` 时才会关联或生成账目；关联建立后，事项与账目各自独立，不再自动同步。CNY 借贷关联须匹配金额与收支类型，外币订阅关联则体现实际扣款的 CNY 金额。
- **借贷规则**：涉及资金的借贷与还款同步变动账户现金与应收款，不生成普通收支记录。还款必须属于单笔借款且金额不得超过未结清本金；新建借款界面必须使用可搜索的应用内借款人选择器，新建借款人及其首笔借款在同一事项事务中完成；规范化的活跃借款人名称直接复用，已归档名称须显式恢复。
- **订阅规则**：订阅周期绝不自动推进；只有在用户显式记录缴费后才会按锚定的月/年/自定义周期推进下一账期。提醒窗口内状态为“即将续费”，仅在账单日及之后才计为“待确认”（`confirmCount`）。取消操作立即生效并附带撤销提示，已取消订阅保留在“已取消”列表中并支持重新激活。订阅支持 `CNY`、`USD`、`TWD`、`HKD`、`PHP`、`JPY`、`SGD`、`GBP`，按币种严格分离汇总；`monthlyEquivalent` 计算中按年计划计为 `1/12`，自定义周期按每 30 天折算。外币订阅缴费必须提供实际 CNY 扣款额、支出分类与支付账户（若为外币账户还须提供实际外币 `accountAmount`）。
- **计划规则**：计划用于一次性财务跟踪，创建时仅存标题及可选到期日与 CNY 金额，绝不绑定账户。无金额完成仅修改状态；带金额完成必须在同一 SQLite savepoint 中生成或关联支出账目（启用资金后须提供活跃 `CNY` 账户，或外币账户加实际外币 `accountAmount`）。已取消或已关联账目的计划禁止通过 `PATCH` 重新打开；未完成计划将有日期与无日期分列同屏展示（桌面端并排，移动端堆叠），不设范围切换器。
- **事项角标与默认 Tab 优先级**：事项导航角标汇总订阅待办数与计划待办数，并在对应 Tab 上镜像显示计数；新进入事项页时的默认 Tab 优先级为：**存在订阅待办时默认进订阅 → 否则存在计划待办时默认进计划 → 否则进借款**，且**绝不强制切换已在浏览某 Tab 的用户**。
- **软删除与导出完整性**：事项数据（借款人、借款、还款、订阅、缴费、计划）软删除保留 30 天保护期。全量 JSON 与事项 CSV 导出禁止受限于 API 分页上限；事项页面须加载全部页而非截断在第一页。OpenClaw 事项写操作强制要求 `direct` 模式、唯一 `requestId`、版本校验与可逆操作快照。

### 7.5 预算（Budgets）与账本体检（Health）不变量
- **预算规则**：预算按自然月独立管理，以整型分（CNY）保存，不结转，不拦截记账，独立于事项。停用分类保留既有预算但不可追加新预算。分类合并迁移时同月预算自动累加。
- **固定支出（Fixed Categories）**：标为固定支出（如房租，`categories.is_fixed=1`）的分类，月底预测支出直接按实际已发生计入，不随剩余天数外推；大额支出检查对固定分类采用 1.5 倍 90 天中位数阈值，非固定分类采用 3 倍中位数或 20% 预算阈值。
- **体检确定性**：账本体检完全只读且结果确定。核对确认仅持久化规则指纹与时间戳；预算告警指纹仅绑定月份、范围与超支区间（near/over），金额后续变化不改变指纹；体检 MCP 工具输出严禁包含账目敏感备注。

### 7.6 洞察（Insights）与账单（Bills）不变量
- **洞察布局与同进度对比（Same-progress Comparison）**：
  - 洞察页将周期、粒度与收支类型集中在吸顶的 `.insights-bar`（其周期标签为页面 `<h1>`）；DOM 顺序固定为 `overview → charts → recent`（`>=1280px` 网格将图表置于左侧、概况与近期置于右侧，较窄屏幕将概况紧贴汇总卡片下方）；手机端吸顶栏在滚动后折叠为单行。
  - 周期/类型保持在可分享的 URL 参数中；进行中的周/月/年严格与上期“相同天数进度”对比（例如 10 月 1–12 日对 9 月 1–12 日），绝不与上期全周期对比；汇总卡片同时展示另一收支类型及结余，明确命名“较上月/上周/去年同期”并展示上期日期范围；预算与体检行**仅在“按月支出”视图下出现**；趋势卡片支持日/累计切换（URL `trend=cumulative`，累计模式以虚线绘制上期同进度累计值）。
- **图表展示互斥**：分类明细卡片（展示排名、金额、上期金额与同进度变化）与构成图卡片互斥展示；构成图必须展示所有正值分类并支持下钻，**严禁将小额分类合并为“其他”扇区**。
- **账单、搜索、导出与回收站**：
  - 账单导航保持扁平且 URL 兼容：`/bills`（近期）、`view=ledger&period=month`（按月）、`view=ledger&period=year`（按年）、`view=trash`（全局周期无关回收站）；须保留下钻返回上下文及账单滚动/筛选状态，但**绝不将回收站模式持久化到会话状态，也不在洞察下钻时继承**。
  - 账单搜索匹配备注、分类名或精确金额，支持从当前周期扩展到全部时间；周期卡片的“导出当前视图”（`/api/v1/transactions.csv`）跟随当前筛选条件，全量导出保留在设置页。
  - 普通交易删除必须为软删除；永久删除仅允许在回收站内带 `updatedAt` 冲突保护执行；分类彻底清除（purge）需最新影响版本号（impact revision）加精确分类名确认，原子删除关联交易、解绑事项、驳回受影响待确认提案并使相关撤销快照失效，且刻意设计为不可撤销；**严禁添加“清空回收站”批量操作**。

---

## 8. 前端交互、样式与无障碍开发规范

### 8.1 弹窗与确认交互
- **严禁使用原生弹窗**：代码中绝对禁止调用 `window.confirm()`、`window.alert()` 或 `window.prompt()`。
- **分级确认规范**：
  - 普通可逆软删除立即执行，并通过 Toast 提供带“撤销”操作的交互（`offerUndo`）；
  - 涉及资金影响或不可逆操作，使用 `ConfirmSheet`、`DangerConfirmDialog` 或抽屉内二次确认面板。
- **表单脏检查拦截**：所有可编辑表单统一引入 `src/form-state.ts#useDirtyCheck`，并绑定至 `BottomSheet` 的 `dirty` 属性；用户在表单未保存时尝试关闭抽屉，必须弹出放弃确认提示。

### 8.2 响应式弹窗与移动端适配
- 视口宽度 `> 900px` 时，弹窗呈现为居中 Dialog，保留至少 32px 视口安全边距；
- 视口宽度 `<= 900px` 时，自动转换为全宽底部抽屉（Bottom Sheet）。
- 桌面端隐藏拖拽把手；抽屉保持 Header 与 Footer 固定，仅中间 Body 区域滚动；严格适配 Android 物理返回键与 Safe Area。
- 移动端点击靶心严格保持至少 44px；无障碍标准符合 WCAG AA 标准。

### 8.3 动效集中管理
- 所有动效参数集中定义于 `src/motion.ts`（微反馈 120–160ms，面板过渡 220–280ms，趋势图 800ms，饼图 900ms）。
- 遵守操作系统的 `prefers-reduced-motion` 设置，开启时彻底禁用 CSS 动画与 Recharts 动画。
- 图表动画的完成状态必须依赖 Recharts 自身的生命周期回调（更新 `data-animation-running="false"`），**严禁使用 setTimeout 强行停止或重置动画状态**。

### 8.4 样式层叠与背景规范
- 样式通过 `src/styles/` 编号文件解耦，由 `src/styles.css` 严格按序导入。**绝对禁止通过重排 `@import` 顺序来解决样式特异性权重竞争**。
- 背景图片统一在固定的 `body::before` 层渲染，`body` 必须保持 `isolation: isolate`（由 `tests/styles.test.ts` 守护），避免背景被重绘覆盖。
- 专用组件规范：账户选择必须使用应用内 `AccountPicker`；分类筛选必须使用 `CategoryFilterPicker`（桌面筛选行浮动弹层、手机筛选抽屉内联列表，混合收支时按 支出/收入 分组、停用分类置于末尾标 `已停用`，且 Escape 仅关闭列表不关闭外层抽屉）；预算分类添加器必须使用定制应用内弹窗并恢复键盘焦点，严禁回退为系统原生 `<select>`。

### 8.5 外观主题、设置页、闪屏与 PWA 缓存边界
- **外观主题（Appearance）**：提供 `warm-paper`、`ink-night` 与 `auto`；`auto` 在客户端及 `public/theme-boot.js` 中根据 `prefers-color-scheme` 实时解析（聚焦和可见性变化时重检，两者必须同步修改）；Schema 校验前将已退役的 `porcelain`/`sage-ledger` 折叠为 `warm-paper` 以保留强调色与背景；无密度设置，PATCH 中遗留的 `density` 字段仅接受不存储。个人背景图片字节仅存于 IndexedDB，OpenClaw 不可修改外观。
- **设置页与时区**：设置页对账本时区仅做只读展示，保留 `PATCH /api/v1/settings/timezone` 供首次运行初始化及 `direct_update_timezone` 供 OpenClaw 使用。
- **启动闪屏（Boot Splash）**：纯装饰性、无指针事件拦截、每次会话仅一次、时长 `< 800ms`、开启 `prefers-reduced-motion` 时跳过；绝不延迟数据初始化或在路由切换/后台刷新时重播。
- **PWA 缓存排除**：`/api`、`/auth`、`/cdn-cgi` 与 `/mcp` 必须排除在 PWA Service Worker 导航缓存之外，保障 `/auth/refresh`、`/auth/complete`、`/auth/refresh-boot.js` 会话刷新链路正常运作。
- **体检下钻（Health-check Drill-down）**：健康检查下钻操作在打开新抽屉或跳转路由前必须先关闭当前抽屉；根预算告警打开对应 `BudgetSheet`，分类预算、交易、订阅、计划及外键问题使用显式跳转目标。
- **动效测量与轮询注意事项**：后台轮询不得重播入场动画；内嵌浏览器会在后台标签或 `visibilityState: hidden` 时暂停 `requestAnimationFrame`，且配色模拟不触发 `matchMedia` 变更事件，因此动效测量必须在可见的前景标签页中进行。

---

## 9. 代码风格、版本发布与审查工作流

### 9.1 代码风格与静态检查
- **严格 TypeScript**：开启 strict 检查，禁止使用 `any`，妥善处理可空类型；所有浏览器的写交易请求必须携带 `expectedUpdatedAt` 并经同源校验。
- **Prettier 规范**：2 空格缩进，分号，双引号，单行最大 120 字符。
- **命名规范**：组件与类型使用 `PascalCase`，变量与函数使用 `camelCase`。路径引用优先使用 `@/` 与 `@shared/` 别名。
- **静态门禁**：改动提交前必须确保 `npm.cmd run check`（含格式化、ESLint、双端类型检查与全部测试）完全通过。

### 9.2 版本号与产品标识唯一源
- **`package.json` 是全项目唯一的版本源**。
- 修复与体验优化递增补丁版本（patch），向后兼容的新功能递增次版本（minor），破坏性变更递增主版本（major）。
- 健康检查、系统状态、设置界面及 MCP 元数据统一从 `@shared/app-metadata` 导入版本，**严禁硬编码版本字符串**。
- 对外产品名称为 `SMB — Sutady Moneybook`（定位 `私人账本`），品牌域名、数据库路径、环境变量、Cloudflare 配置、MCP 名称 `sutady-money-manager`、缓存键与导出格式保持不变。

### 9.3 生产发布与热重载流程
若在生产机器上进行代码更新，应遵循以下发布流程：
1. **备份快照**：运行 `npm.cmd run backup:snapshot -- pre-deploy`；
2. **门禁验证**：运行 `npm.cmd run check` 确保所有测试与检查通过；
3. **生产构建**：运行 `npm.cmd run build`，编译产物输出至 `dist/` 与 `dist-server/index.js`；
4. **平滑重载**：在 SMB 网页端进入“设置” -> 点击“检查并刷新”（触发 `POST /api/v1/system/reload`，该端点由浏览器同源保护）；
5. **守护进程接管**：后台服务端进程退出并返回退出码 `82`（`RELOAD_EXIT_CODE`），外层守护进程 `scripts/start-server.mjs`（`SMB_SUPERVISED=1`）捕获后立即启动新编译的 `dist-server/index.js`；
6. **健康确认**：访问 `http://127.0.0.1:8788/health`，核实返回的版本号已更新为最新版本。

### 9.4 测试覆盖、UI 视口验证与仓库脱敏规范
- **测试命名与覆盖范围**：测试文件命名为 `*.test.ts` 或 `*.test.tsx`，使用 Supertest 与 React Testing Library（通过 `tests/helpers.ts#createTestContext` 在临时 SQLite 与 `authMode: "disabled"` 下运行，绝不触碰真实账本或外部网络）。须重点覆盖货币精度、鉴权、时区边界、资金启用当日存量/新增/基线区分、外币双金额、计划带金额关联 vs 仅改状态、MCP JSON-RPC 错误映射、URL 状态、排序、焦点行为、撤销冲突及移动端布局。
- **可见 UI 变更视口验证**：必须在 `1440×900`、`1024×768` 与 `412×915` 视口下核查，实测弹窗边界框、视口边缘留白（≥32px）、拖拽把手显隐、固定操作栏与移动端 44px 触控靶心，而非仅依赖语义快照；Playwright 终态截图必须在图表 `data-animation-running` 变为 `false` 后捕获，对比产物保存在 `output/playwright/` 下。
- **公开仓库与提交规范**：本仓库作为开源模板公开发布，**严禁将真实域名、邮箱、Access AUD、Token、密钥、数据库、备份或个人截图/笔记提交至任何受跟踪文件或测试夹具**，统一使用 `money.example.com` 等占位符。使用祈使句风格提交信息（如 `Refine insights navigation`），Schema 变更须同步更新 `db/migrations.ts`、`db/schema.ts` 与文档中的“当前版本”。
