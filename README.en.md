<div align="center">

<img src="public/smb-mark-v2.svg" width="84" alt="SMB mark">

# SMB — Sutady Moneybook

**A private ledger that belongs only to you.** Your data lives in a SQLite file on your own computer and works from both desktop and phone.<br>
When you want it, OpenClaw or any other MCP-capable AI assistant can record entries, answer questions, and remind you about renewals.

`React 19` · `Node.js 22` · `SQLite (WAL)` · `PWA` · `MCP` · `Cloudflare Tunnel (optional)`

[中文说明](README.md) · English

</div>

![Insights home: this period's spending, comparison with the previous period, budget and matters overview](docs/images/insights-desktop.png)

> All screenshots use demo data. The interface is in Simplified Chinese; this page is an English overview for people evaluating or self-hosting the project. The current version is whatever `package.json` says, and changes are listed in the [CHANGELOG](CHANGELOG.md).

## What it does

| Area | What you can do with it |
| --- | --- |
| **Entries and bills** | Record income and expenses quickly. Only the occurrence date is stored, and amounts are kept as integer minor units. Bills come as recent, monthly, yearly, and trash views; search matches notes, category names, and amounts. Deletes go to a 30-day trash and can be undone. |
| **Insights** | Spending or income by week, month, or year, with the balance. A period in progress is compared with the same days of the previous period, never the whole period. The trend chart switches between daily and cumulative, and both category views drill down to bills. |
| **Budgets and health checks** | Monthly and per-category budgets warn but never block. Categories marked as fixed (rent, for example) are counted as recorded in the month-end forecast. Deterministic health rules flag likely duplicates, large expenses, budget risk, due renewals, and due plans; they never change your data. |
| **Funds (optional)** | Track the real balance of each wallet, card, or account in CNY, USD, USDT, TWD, HKD, PHP, JPY, SGD, or GBP. Transfers between currencies record the actual amount in each account. Transfers, fees, calibrations, and full refunds use append-only movements. Records from before activation are never back-filled. |
| **Matters** | Money lent to others (partial repayments, automatic settlement), subscriptions (first-period price, monthly/yearly/custom cycles, confirm on the due date), and one-shot plans. Matters stay out of spending statistics unless you explicitly link a ledger entry. |
| **AI assistant (optional)** | A standard Streamable HTTP MCP server with about 77 tools, annotated as read-only or destructive. Choose between confirm mode (writes become proposals you approve) and direct mode (writes apply at once and can be undone for 30 days). SMB itself never calls an external model. |
| **Backup and security** | WAL with `synchronous=FULL`, a verified snapshot before every migration, and daily snapshots that can be encrypted with `age` and uploaded to your own Google Drive. Remote access goes through Cloudflare Access limited to your email; MCP always checks its own token. |
| **Appearance** | Warm Paper, Ink Night, or follow the system; four built-in backgrounds or a personal image kept only on that device. One interface for phone and desktop, installable as a PWA. |

## Quick start

Use the latest patch release of **Node.js 22 LTS**. GitHub Releases provides prebuilt archives for Apple silicon and Intel Macs, Windows x64, and Linux x64. See the [release package guide](docs/RELEASE.md) and the [Mac mini deployment and Windows migration guide](docs/DEPLOYMENT-MACOS.md) (Chinese).

After installing the macOS system service, use the Finder shortcuts in `macOS/` or run `npm run service:macos -- status` (also `start` or `stop`). Stop disables automatic startup for SMB and its dedicated tunnel until you start them again.

To build from source on macOS or Linux:

```bash
npm ci
cp .env.example .env
npm run build
npm start          # open http://127.0.0.1:8788
```

On Windows you can instead double-click **`打开 SMB.cmd`** in the project root: the first run installs dependencies, creates `.env` from the template, builds, and opens the app. Keep the window titled "SMB Service" open; closing it stops the service.

With the default `.env`, authentication is off and the server listens on `127.0.0.1` only.

A new ledger has no preset categories. Add expense and income categories under 分类 (Categories), then use 记一笔 (Add entry). On first use the browser can initialize the ledger timezone. Settings displays the current timezone. A restored ledger keeps its stored timezone.

## Optional setup

- **Phone access from outside your network**: Cloudflare Tunnel plus Cloudflare Access restricted to your email. See the [deployment guide](docs/DEPLOYMENT.md) (Chinese).
- **AI assistants**: connect OpenClaw or another MCP client to `/mcp`. See the [deployment guide](docs/DEPLOYMENT.md).
- **Backup and recovery**: a local SQLite snapshot or an encrypted Google Drive copy can be restored on macOS, Linux, and Windows. See the [recovery guide](docs/RECOVERY.md).
- **Funds, loans, subscriptions, and plans**: see the [funds guide](docs/FUNDS.md) and the [matters guide](docs/MATTERS.md).

## Design principles

- **SQLite is the only source of truth.** The browser stores appearance, filter position, and device-only images, never a copy of the ledger or an unsaved amount or note.
- **"Today" follows the ledger timezone**, so the default month and period boundaries agree across devices.
- **Balances come only from appended movements.** There is no balance field to edit; edits, deletes, restores, and refunds append the difference.
- **Matters and the ledger do not interfere.** Loans, subscriptions, and plans affect statistics only through a link you create, and the two sides never sync afterwards.
- **No guessed numbers.** A foreign-currency account needs the amount actually charged; exchange rates are neither looked up nor estimated, and AI batch entry never fills in a missing amount, date, or category.

## Development

```bash
npm run check    # format check + lint + two TypeScript projects + all tests
npm run build    # fonts → type check → Vite build → server bundle
```

Tests use a throwaway SQLite database in a temp directory and never read your real ledger. The code layout, conventions, and the domain and safety rules are in [CONTRIBUTING.md](CONTRIBUTING.md) (Chinese) and [AGENTS.md](AGENTS.md) (English).

| Directory | Contents |
| --- | --- |
| `src/` | React PWA: pages, components, and styles shared by phone and desktop |
| `server/` | Domain services, REST routes in `server/routes/`, MCP tools in `server/mcp/` |
| `shared/` | Zod schemas, types, and pure rules used by the API, MCP, and client |
| `db/` | SQLite migrations and a test-verified schema reference |
| `tests/` | Vitest suites; every test builds its own temporary database |
| `scripts/` | Start, autostart, snapshot, restore, and credential helpers |
| `deploy/` | Secret-free Cloudflare and OpenClaw configuration templates |

## License

[MIT](LICENSE).
