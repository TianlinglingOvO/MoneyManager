import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { parse } from "dotenv";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    tunnel: { type: "boolean" },
    cloudflared: { type: "string" },
    "token-file": { type: "string" },
    node: { type: "string" },
    print: { type: "boolean" },
    update: { type: "boolean" },
    rollback: { type: "boolean" }
  }
});
const projectRoot = path.resolve(import.meta.dirname, "..");
const node = values.node ?? process.execPath;
if (!path.isAbsolute(node)) throw new Error("--node 需要 Node.js 可执行文件的绝对路径。");
const { username, homedir, uid } = userInfo();
const tunnel = values.tunnel;
const label = tunnel ? "com.sutady.moneybook.tunnel" : "com.sutady.moneybook";
const executable =
  values.cloudflared ?? (process.arch === "arm64" ? "/opt/homebrew/bin/cloudflared" : "/usr/local/bin/cloudflared");
const tokenFile = path.resolve(projectRoot, values["token-file"] ?? "data/cloudflared.token");
if (!tunnel && (values.cloudflared || values["token-file"])) throw new Error("隧道参数需要 --tunnel。");
if (tunnel && !path.isAbsolute(executable)) throw new Error("请提供 cloudflared 的绝对路径。");
const logName = tunnel ? "tunnel" : "smb";
const service = `system/${label}`;
const destination = `/Library/LaunchDaemons/${label}.plist`;
const previous = `${destination}.previous`;
const launcher = path.join(projectRoot, "scripts", "start-server.mjs");
const logs = path.join(projectRoot, "logs");
const servicePath = [
  path.dirname(node),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin"
];
const escapeXml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const args = tunnel
  ? [executable, "tunnel", "--no-autoupdate", "--metrics", "127.0.0.1:20249", "run", "--token-file", tokenFile]
  : [node, launcher];
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    ${args.map((arg) => `<string>${escapeXml(arg)}</string>`).join("\n    ")}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(projectRoot)}</string>
  <key>UserName</key>
  <string>${escapeXml(username)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(homedir)}</string>
    <key>PATH</key>
    <string>${escapeXml(servicePath.join(":"))}</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logs, logName + ".log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logs, logName + "-error.log"))}</string>
</dict>
</plist>
`;

function sudo(args) {
  execFileSync("/usr/bin/sudo", args, { stdio: "inherit" });
}

function isLoaded() {
  try {
    execFileSync("/bin/launchctl", ["print", service], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function bootstrap() {
  sudo(["/bin/launchctl", "bootstrap", "system", destination]);
}

function bootout() {
  sudo(["/bin/launchctl", "bootout", service]);
}

function installPlist(source, target = destination) {
  // Darwin install can fail after replacing its target. Set metadata on a staging file
  // and make the same-filesystem rename the only operation that touches the live path.
  sudo([
    "/bin/sh",
    "-c",
    `set -eu
test ! -d "$2"
stage=$(/usr/bin/mktemp -d "$2.stage.XXXXXXXX")
cleanup() {
  /bin/rm -f "$stage/next" || :
  /bin/rmdir "$stage" || :
}
trap cleanup EXIT
/usr/bin/install -o root -g wheel -m 0644 "$1" "$stage/next"
/bin/mv -fh "$stage/next" "$2"`,
    "smb-install-plist",
    source,
    target
  ]);
}

function validateDeployment() {
  if (tunnel) {
    accessSync(executable, constants.X_OK);
    const stat = lstatSync(tokenFile);
    if (!stat.isFile() || !stat.size || stat.uid !== uid || stat.mode & 0o077) {
      throw new Error("隧道令牌应保存在当前用户独占的非空文件中，请检查文件和 chmod 600 权限。");
    }
  } else accessSync(node, constants.X_OK);
  for (const file of [".env", "dist/index.html", "dist-server/index.js"]) {
    if (!existsSync(path.join(projectRoot, file))) throw new Error(`部署目录缺少 ${file}。`);
  }
  mkdirSync(logs, { recursive: true, mode: 0o700 });
}

function replacePlist(candidate, original, savePrevious) {
  const wasLoaded = isLoaded();
  if (wasLoaded) bootout();
  try {
    installPlist(candidate);
    bootstrap();
    if (savePrevious) installPlist(original, previous);
  } catch {
    try {
      if (isLoaded()) bootout();
      installPlist(original);
      if (wasLoaded) bootstrap();
    } catch {
      throw new Error(`切换失败，自动回退也未完成。请检查 launchctl 报错和上次配置 ${previous}。`);
    }
    throw new Error("切换失败，已恢复原配置及原服务加载状态。请修正 launchctl 或安装报错后重试。");
  }
}

async function configure() {
  if (process.platform !== "darwin") throw new Error("此安装命令只适用于 macOS。");
  if (uid === 0) throw new Error("请以运行 SMB 的普通账户执行，脚本会为系统安装步骤请求 sudo。");
  const current = existsSync(destination) ? readFileSync(destination, "utf8") : null;
  if (!values.rollback && current !== null && current !== plist && !values.update) {
    throw new Error("已安装的配置与当前目录或账户不同。请用 --print 核对后，在新目录执行 --update。");
  }
  if (values.rollback && !existsSync(previous)) throw new Error("没有可回退的开机配置。");
  if (!values.rollback) validateDeployment();
  if (tunnel) {
    const env = parse(readFileSync(path.join(projectRoot, ".env")));
    if (env.AUTH_MODE !== "cloudflare") throw new Error("请先在 .env 启用 AUTH_MODE=cloudflare。");
    const origin = "http://127.0.0.1:" + Number(env.PORT || 8788);
    const probe = (route) => fetch(origin + route, { redirect: "error", signal: AbortSignal.timeout(3000) });
    if (!(await probe("/health")).ok || ![401, 403].includes((await probe("/api/v1/settings")).status)) {
      throw new Error("请先启动已启用 Cloudflare Access 的 SMB 服务。");
    }
  }
  const desired = values.rollback ? readFileSync(previous, "utf8") : plist;

  if (current === desired && isLoaded()) return;
  const temporary = mkdtempSync(path.join(tmpdir(), "smb-launchd-"));
  try {
    const source = path.join(temporary, `${label}.plist`);
    writeFileSync(source, desired, { mode: 0o600 });
    execFileSync("/usr/bin/plutil", ["-lint", source], { stdio: "inherit" });
    if (current !== null && current !== desired) {
      const original = path.join(temporary, "original.plist");
      writeFileSync(original, current, { mode: 0o600 });
      replacePlist(source, original, values.update);
    } else {
      if (current === null) installPlist(source);
      try {
        bootstrap();
      } catch {
        throw new Error("开机服务加载失败。修正 launchctl 报错后，可以用同一命令重试。");
      }
    }
  } finally {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch {
      console.warn(`未能清理启动配置临时目录：${temporary}`);
    }
  }
}

try {
  if ([values.print, values.update, values.rollback].filter(Boolean).length > 1) {
    throw new Error("--print、--update 和 --rollback 请任选一项。");
  }
  if (values.print) process.stdout.write(plist);
  else {
    await configure();
    console.log(`SMB 开机服务已加载。用 sudo launchctl print ${service} 查看状态。`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
