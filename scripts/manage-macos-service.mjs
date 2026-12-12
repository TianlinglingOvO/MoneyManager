import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parse } from "dotenv";

const root = path.resolve(import.meta.dirname, "..");
const app = "com.sutady.moneybook";
const tunnel = app + ".tunnel";
const file = (name) => "/Library/LaunchDaemons/" + name + ".plist";
const loaded = (name) => spawnSync("/bin/launchctl", ["print", "system/" + name], { stdio: "ignore" }).status === 0;
const change = (...args) => execFileSync("/usr/bin/sudo", ["/bin/launchctl", ...args], { stdio: "inherit" });

async function statusCode(port, route) {
  try {
    const response = await fetch("http://127.0.0.1:" + port + route, {
      signal: AbortSignal.timeout(1500),
      redirect: "error"
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

async function manage(action) {
  if (process.platform !== "darwin" || !["start", "stop", "status"].includes(action)) {
    throw new Error("请在 macOS 使用 npm run service:macos -- start、stop 或 status。");
  }
  const services = [app, tunnel].filter((name) => existsSync(file(name)) || loaded(name));
  if (!services.includes(app) && action === "start") throw new Error("请先安装 SMB 系统服务。");
  if (!services.length) throw new Error("未安装 SMB 系统服务。");
  for (const name of services) {
    if (!existsSync(file(name))) {
      if (action === "stop") continue;
      throw new Error(name + " 已加载但缺少配置文件。");
    }
    const directory = execFileSync("/usr/bin/plutil", ["-extract", "WorkingDirectory", "raw", "-o", "-", file(name)], {
      encoding: "utf8"
    }).trimEnd();
    if (directory !== root) throw new Error("服务属于其他目录，请在 " + directory + " 操作。");
  }

  if (action === "stop") {
    for (const name of services.reverse()) {
      change("disable", "system/" + name);
      if (loaded(name)) change("bootout", "system/" + name);
      if (loaded(name)) throw new Error(name + " 未能停止。");
    }
    console.log("已停止 SMB 及配套的已安装服务，重启后仍保持关闭。账本和备份已保留。");
    return;
  }

  const env = parse(readFileSync(path.join(root, ".env")));
  const port = Number(env.PORT || 8788);
  const disabled = execFileSync("/bin/launchctl", ["print-disabled", "system"], { encoding: "utf8" });
  for (const name of services) {
    const isTunnel = name === tunnel;
    const probe = () => (isTunnel ? statusCode(20249, "/ready") : statusCode(port, "/health"));
    if (action === "status") {
      const state = loaded(name) ? ((await probe()) === 200 ? "正常" : "已加载，未就绪") : "未加载";
      const off = disabled.includes('"' + name + '" => disabled');
      console.log(isTunnel ? "专用隧道" : "SMB", state, off ? "已禁止开机启动" : "已配置开机启动");
      continue;
    }
    if (
      isTunnel &&
      (env.AUTH_MODE !== "cloudflare" || ![401, 403].includes(await statusCode(port, "/api/v1/settings")))
    ) {
      throw new Error("未确认账本身份验证，无法开启隧道。");
    }
    change("enable", "system/" + name);
    if (!loaded(name)) change("bootstrap", "system", file(name));
    for (let i = 0; i < 30 && (await probe()) !== 200; i++) await wait(1000);
    if (!loaded(name) || (await probe()) !== 200) throw new Error(name + " 尚未就绪，请查看 logs 中的错误日志。");
    console.log(name + " 已启动并恢复开机启动。");
  }
}

try {
  await manage(process.argv[2] ?? "status");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
