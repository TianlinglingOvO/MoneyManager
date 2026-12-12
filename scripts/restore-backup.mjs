import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  statSync
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { requireLedger, requireStandaloneSnapshot, requireUnusedPath, sqliteChecks } from "./sqlite-backup.mjs";

function restore() {
  const { positionals, values } = parseArgs({
    options: { to: { type: "string" }, identity: { type: "string" } },
    allowPositionals: true
  });
  if (positionals.length !== 1 || !values.to) {
    throw new Error(
      "用法：npm run backup:restore -- <快照.sqlite 或 .sqlite.age> --to <新账本路径> [--identity <恢复私钥>]"
    );
  }
  const input = realpathSync(positionals[0]);
  if (!statSync(input).isFile()) throw new Error("请选择普通的 SMB 快照文件。");
  const destination = path.resolve(values.to);
  const encrypted = input.toLowerCase().endsWith(".age");
  if (encrypted && !values.identity) throw new Error("加密快照需要 --identity 指定 age 恢复私钥。");
  if (encrypted) {
    if (!statSync(values.identity).isFile()) throw new Error("请指定有效的 age 恢复私钥文件。");
  } else {
    requireStandaloneSnapshot(input);
  }
  requireUnusedPath(destination);
  const directory = path.dirname(destination);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(path.join(directory, ".smb-restore-"));
  const candidate = path.join(staging, "restored.sqlite");

  try {
    if (encrypted) {
      try {
        execFileSync("age", ["--decrypt", "-i", path.resolve(values.identity), "-o", candidate, input], {
          stdio: ["ignore", "ignore", "ignore"],
          windowsHide: true
        });
      } catch (error) {
        throw new Error(error.code === "ENOENT" ? "找不到 age，请安装后重试。" : "解密失败，请检查快照和恢复私钥。");
      }
    } else {
      copyFileSync(input, candidate);
    }
    chmodSync(candidate, 0o600);
    const database = new DatabaseSync(candidate, { readOnly: true });
    try {
      const { integrity, foreignKeyIssues } = sqliteChecks(database);
      if (integrity !== "ok" || foreignKeyIssues !== 0) throw new Error("快照未通过 SQLite 完整性或外键检查。");
      requireLedger(database);
    } finally {
      database.close();
    }
    const descriptor = openSync(candidate, "r+");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    // Publish the complete file atomically without replacing a concurrently created target.
    requireUnusedPath(destination);
    try {
      linkSync(candidate, destination);
    } catch (error) {
      if (error.code === "EEXIST") throw new Error("恢复目标已存在，请选用新的文件路径。");
      if (["EPERM", "EACCES", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV"].includes(error.code)) {
        throw new Error("无法在目标位置创建硬链接，请使用支持硬链接且可写的本机磁盘。");
      }
      throw error;
    }
    console.log(JSON.stringify({ databasePath: destination, integrity: "ok", foreignKeyIssues: 0 }));
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      console.warn(`未能清理恢复临时目录：${staging}`);
    }
  }
}

try {
  restore();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
