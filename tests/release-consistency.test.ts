import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

const read = (name: string) => readFileSync(name, "utf8");
const packageInfo = JSON.parse(read("package.json"));

it("发布版本、锁文件、更新日志和部署说明使用同一套文件与命令", () => {
  const lock = JSON.parse(read("package-lock.json"));
  expect(lock.version).toBe(packageInfo.version);
  expect(lock.packages[""].version).toBe(packageInfo.version);
  expect(read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+) /m)?.[1]).toBe(packageInfo.version);
  for (const file of ["README.md", "README.en.md", "docs/DEPLOYMENT-MACOS.md", "docs/RELEASE.md"]) {
    const body = read(file);
    for (const [, link] of body.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(https?:|#|mailto:)/.test(link)) continue;
      expect(existsSync(resolve(dirname(file), link.split("#")[0])), file + " → " + link).toBe(true);
    }
    for (const [, script] of body.matchAll(/npm(?:\.cmd)? run ([a-z][\w:-]*)/g)) {
      expect(packageInfo.scripts, file).toHaveProperty(script);
    }
  }
});

it("预览 macOS 专用隧道配置只引用令牌文件，不加载令牌或启动服务", () => {
  const preview = (...args: string[]) =>
    execFileSync(process.execPath, ["scripts/install-macos-service.mjs", "--print", ...args], { encoding: "utf8" });
  const app = preview();
  expect(app).toContain("start-server.mjs");
  expect(app).not.toContain("--token-file");
  const tunnel = preview("--tunnel", "--token-file", "data/secret & test.token");
  expect(tunnel).toContain("com.sutady.moneybook.tunnel");
  expect(tunnel).toContain("127.0.0.1:20249");
  expect(tunnel).toContain("<string>--token-file</string>");
  expect(tunnel).toContain("secret &amp; test.token");
  expect(tunnel).not.toContain("<string>--token</string>");
  expect(tunnel).not.toContain("start-server.mjs");
});
