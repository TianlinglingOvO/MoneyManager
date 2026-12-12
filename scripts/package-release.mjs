import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import metadata from "../package.json" with { type: "json" };
import storageDefaults from "../shared/storage-defaults.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "output", "release");
const windows = process.platform === "win32";
const platform = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
const packageName = `smb-${metadata.version}-${platform}-${process.arch}`;
const archiveName = packageName + (windows ? ".zip" : ".tar.gz");
const npm = process.env.npm_execpath;
const files = [
  ".env.example",
  "package.json",
  "package-lock.json",
  "LICENSE",
  "CHANGELOG.md",
  "dist",
  "dist-server",
  "db/schema-history.json",
  "shared/storage-defaults.json",
  "shared/storage-config.mjs",
  "docs/DEPLOYMENT.md",
  "docs/DEPLOYMENT-MACOS.md",
  "docs/DEPLOYMENT-WINDOWS.md",
  "docs/FUNDS.md",
  "docs/MATTERS.md",
  "docs/RECOVERY.md",
  "docs/RELEASE.md",
  "deploy/cloudflared-config.yml.example",
  "deploy/cloudflared-macos.yml.example",
  "deploy/openclaw-money-manager.json",
  "scripts/start-server.mjs",
  "scripts/install-macos-service.mjs",
  "scripts/storage-paths.mjs",
  "scripts/sqlite-backup.mjs",
  "scripts/create-snapshot.mjs",
  "scripts/verify-restore.mjs",
  "scripts/verify-sqlite.mjs",
  "scripts/restore-backup.mjs"
];
const macCommands = ["macOS/开启SMB.command", "macOS/完全关闭SMB.command", "macOS/查看状态.command"];
if (platform === "macos") files.push(...macCommands, "scripts/manage-macos-service.mjs");
if (windows) {
  files.push(
    "打开 SMB.cmd",
    "配置Google Drive授权.cmd",
    "配置OpenClaw凭据.cmd",
    "scripts/start-production.ps1",
    "scripts/install-startup-task.ps1",
    "scripts/initialize-local-config.ps1",
    "scripts/initialize-backup.ps1",
    "scripts/set-drive-client.ps1",
    "scripts/configure-openclaw-wsl.sh"
  );
}

function copyRuntimeDependencies(directory) {
  const installed = execFileSync(process.execPath, [npm, "ls", "--omit=dev", "--all", "--parseable"], {
    cwd: root,
    encoding: "utf8"
  });
  for (const location of installed.split(/\r?\n/).filter(Boolean)) {
    const relative = path.relative(root, location);
    if (!relative) continue;
    if (!relative.startsWith(`node_modules${path.sep}`)) {
      throw new Error(`生产依赖必须安装在当前项目的 node_modules 中：${location}`);
    }
    cpSync(location, path.join(directory, relative), {
      recursive: true,
      verbatimSymlinks: true,
      // npm lists nested production packages separately from their parent.
      filter: (file) => path.basename(file) !== "node_modules"
    });
  }
}

async function smokeTest(directory) {
  if (platform === "macos") {
    for (const command of macCommands) {
      const wrapper = path.join(directory, command);
      accessSync(wrapper, constants.X_OK);
      execFileSync("/bin/zsh", ["-n", wrapper]);
    }
    const xml = execFileSync(process.execPath, ["scripts/install-macos-service.mjs", "--tunnel", "--print"], {
      cwd: directory
    });
    execFileSync("/usr/bin/plutil", ["-lint", "-"], { input: xml });
  }
  if (windows) {
    for (const file of files.filter((name) => name.endsWith(".cmd"))) readFileSync(path.join(directory, file));
  }
  const environmentFile = path.join(directory, ".env");
  writeFileSync(environmentFile, "", { flag: "wx", mode: 0o600 });
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: "0",
    AUTH_MODE: "disabled",
    OPENCLAW_HOOK_URL: "",
    RCLONE_REMOTE: "",
    BACKUP_AGE_RECIPIENT: "",
    DOTENV_CONFIG_PATH: environmentFile,
    DOTENV_CONFIG_DOTENV_KEY: "",
    DOTENV_KEY: ""
  };
  delete env.DATABASE_PATH;
  delete env.BACKUP_LOCAL_DIR;
  const entry = windows ? "dist-server/index.js" : "scripts/start-server.mjs";
  const child = spawn(process.execPath, [entry], {
    cwd: directory,
    env,
    stdio: ["ignore", "pipe", "inherit"]
  });
  const stopped = new Promise((resolve) => child.once("close", resolve));
  let deadline;
  try {
    const url = await new Promise((resolve, reject) => {
      let log = "";
      deadline = setTimeout(() => reject(new Error("发布包中的服务未启动。")), 20_000);
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`发布包中的服务提前退出（${code}）。`)));
      child.stdout.setEncoding("utf8").on("data", (data) => {
        log += data;
        const match = log.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) resolve(match[0]);
      });
    });
    const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5_000) });
    const page = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (
      !health.ok ||
      (await health.json()).version !== metadata.version ||
      !page.ok ||
      !(await page.text()).includes("<html")
    ) {
      throw new Error("发布包的健康检查、版本或主页校验失败。");
    }
    const funds = await fetch(`${url}/api/v1/funds/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "package-smoke-funds" },
      body: JSON.stringify({
        accounts: [{ name: "测试账户", icon: "验", openingBalanceMinor: 100 }],
        defaultExpenseAccountName: "测试账户",
        defaultIncomeAccountName: "测试账户"
      }),
      signal: AbortSignal.timeout(5_000)
    });
    if (funds.status !== 201) throw new Error("发布包未能在临时账本启用资金追踪。");
  } finally {
    clearTimeout(deadline);
    child.kill();
    await stopped;
  }

  const run = (args) =>
    execFileSync(process.execPath, args, { cwd: directory, env, stdio: "inherit", timeout: 45_000 });
  run(["scripts/create-snapshot.mjs", "release-smoke"]);
  run(["scripts/verify-restore.mjs"]);
  const database = new DatabaseSync(path.resolve(directory, storageDefaults.databasePath), { readOnly: true });
  try {
    const status = database.prepare("SELECT value FROM settings WHERE key = 'backup.restore.status'").get();
    if (status?.value !== "success") throw new Error("恢复演练未写入默认账本的验证状态。");
  } finally {
    database.close();
  }
}

if (!platform || !npm) throw new Error("请在 Windows、macOS 或 Linux 的源码目录构建后运行 npm run package:release。");
const staging = mkdtempSync(path.join(tmpdir(), "smb-release-"));
const directory = path.join(staging, packageName);

try {
  for (const file of files) cpSync(path.join(root, file), path.join(directory, file), { recursive: true });
  for (const [font, license] of [
    ["@fontsource-variable/inter", "Inter-OFL.txt"],
    ["@fontsource/noto-serif-sc", "Noto-Serif-SC-OFL.txt"]
  ]) {
    cpSync(path.join(root, "node_modules", font, "LICENSE"), path.join(directory, "licenses", license));
  }
  copyRuntimeDependencies(directory);
  const archive = path.join(staging, archiveName);
  const unpacked = path.join(staging, "unpacked");
  mkdirSync(unpacked);
  if (windows) {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$ErrorActionPreference = 'Stop'",
          "[AppContext]::SetSwitch('Switch.System.IO.Compression.ZipFile.UseBackslash', $false)",
          "Add-Type -AssemblyName System.IO.Compression.FileSystem",
          "[IO.Compression.ZipFile]::CreateFromDirectory($env:SMB_ZIP_SOURCE, $env:SMB_ZIP_ARCHIVE, 'Optimal', $true, [Text.Encoding]::UTF8)",
          "[IO.Compression.ZipFile]::ExtractToDirectory($env:SMB_ZIP_ARCHIVE, $env:SMB_ZIP_UNPACKED)"
        ].join("\n")
      ],
      {
        env: { ...process.env, SMB_ZIP_SOURCE: directory, SMB_ZIP_ARCHIVE: archive, SMB_ZIP_UNPACKED: unpacked },
        stdio: "inherit"
      }
    );
  } else {
    execFileSync("tar", ["-czf", archive, "-C", staging, packageName], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: "inherit"
    });
    execFileSync("tar", ["-xf", archive, "-C", unpacked], { stdio: "inherit" });
  }
  await smokeTest(path.join(unpacked, packageName));
  const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
  mkdirSync(output, { recursive: true });
  const deliverable = path.join(output, archiveName);
  cpSync(archive, deliverable);
  writeFileSync(deliverable + ".sha256", `${sha256}  ${archiveName}\n`);
  console.log(deliverable);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
