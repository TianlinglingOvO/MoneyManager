import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildSchemaHistory } from "../db/build-schema-history";
import { migrations } from "../db/migrations";
import schemaHistory from "../db/schema-history.json";
import { BackupService } from "../server/backup";
import type { TestContext } from "./helpers";
import { createTestContext, expenseCategory, transactionInput } from "./helpers";

describe("SQLite 备份", () => {
  let context: TestContext;

  beforeEach(() => {
    context = createTestContext({ backupRetentionCount: 2 });
    context.repository.createTransaction(transactionInput(expenseCategory(context).id));
  });
  afterEach(() => {
    context.cleanup();
  });

  it("生成一致性快照并只保留配置的最近份数", async () => {
    const service = new BackupService(context.database, context.repository, context.config);
    let latestPath = "";
    for (let index = 0; index < 3; index += 1) {
      const result = await service.createBackup();
      latestPath = result.localPath;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(existsSync(latestPath)).toBe(true);
    expect(readdirSync(context.config.backupLocalDir).filter((name) => name.endsWith(".sqlite"))).toHaveLength(2);
    const snapshot = new DatabaseSync(latestPath, { readOnly: true });
    expect((snapshot.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check).toBe(
      "ok"
    );
    expect(snapshot.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    snapshot.close();
    const status = service.status();
    expect(status.local).toMatchObject({ state: "success" });
    expect(status.local.lastAttemptAt).toBeTruthy();
    expect(status.local.lastSuccessAt).toBeTruthy();
    expect(status.remote).toMatchObject({ state: "not_configured" });
    expect(status).not.toHaveProperty("lastLocalPath");
    expect((context.database.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous).toBe(2);
  });

  it("远端加密失败不会掩盖本地快照成功，并单独记录远端失败", async () => {
    context.config.backupAgeRecipient = "age1test";
    context.config.rcloneRemote = "gdrive:";
    const failedRunner = (() => ({
      status: 1,
      stdout: "",
      stderr: ""
    })) as unknown as typeof import("node:child_process").spawnSync;
    const service = new BackupService(context.database, context.repository, context.config, failedRunner);
    const result = await service.createBackup();
    expect(result.success).toBe(true);
    expect(result.remoteUploaded).toBe(false);
    expect(service.status()).toMatchObject({
      local: { state: "success" },
      remote: { state: "failed" }
    });
  });

  it.each([false, true])("手动备份按服务配置选择账本和目录（命令行指定配置：%s）", (useArgument) => {
    const selected = createTestContext();
    try {
      selected.repository.createTransaction(transactionInput(expenseCategory(selected).id, { amountMinor: 5_678 }));
      const directory = path.dirname(selected.config.databasePath);
      const envFile = path.join(directory, "selected.env");
      writeFileSync(
        envFile,
        `DATABASE_PATH='${selected.config.databasePath}'\nBACKUP_LOCAL_DIR='${selected.config.backupLocalDir}'\n`
      );
      const options = useArgument ? [`dotenv_config_path=${envFile}`] : [];
      const result = spawnSync(process.execPath, ["scripts/create-snapshot.mjs", ...options, "configured"], {
        encoding: "utf8",
        env: {
          ...process.env,
          DATABASE_PATH: context.config.databasePath,
          BACKUP_LOCAL_DIR: context.config.backupLocalDir,
          DOTENV_CONFIG_PATH: useArgument ? path.join(directory, "missing.env") : envFile,
          DOTENV_CONFIG_OVERRIDE: "true",
          DOTENV_CONFIG_QUIET: "true",
          DOTENV_CONFIG_DOTENV_KEY: "",
          DOTENV_KEY: ""
        }
      });
      expect(result.status, result.stderr).toBe(0);
      const { target } = JSON.parse(result.stdout) as { target: string };
      expect(path.dirname(target)).toBe(selected.config.backupLocalDir);
      expect(path.basename(target)).toMatch(/^money-configured-/);
      const snapshot = new DatabaseSync(target, { readOnly: true });
      try {
        expect(snapshot.prepare("SELECT amount_minor FROM transactions").get()?.amount_minor).toBe(5_678);
      } finally {
        snapshot.close();
      }
    } finally {
      selected.cleanup();
    }
  });

  it("指定的环境文件缺失时停止备份，即使有另一个有效账本", () => {
    const result = spawnSync(process.execPath, ["scripts/create-snapshot.mjs", "missing-config"], {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_PATH: context.config.databasePath,
        BACKUP_LOCAL_DIR: context.config.backupLocalDir,
        DOTENV_CONFIG_PATH: path.join(path.dirname(context.config.databasePath), "missing.env"),
        DOTENV_CONFIG_DOTENV_KEY: "",
        DOTENV_KEY: ""
      }
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("无法加载 SMB 环境配置");
    expect(existsSync(context.config.backupLocalDir)).toBe(false);
  });

  it("跨平台恢复命令验证并写入新文件，保留已存在的账本", async () => {
    const service = new BackupService(context.database, context.repository, context.config);
    const snapshot = (await service.createBackup()).localPath;
    const target = path.join(path.dirname(context.config.databasePath), "新目录", "恢复 账本.sqlite");
    const restore = () =>
      spawnSync(process.execPath, ["scripts/restore-backup.mjs", snapshot, "--to", target], { encoding: "utf8" });
    const result = restore();
    expect(result.status, result.stderr).toBe(0);
    const restored = new DatabaseSync(target, { readOnly: true });
    try {
      expect(restored.prepare("SELECT amount_minor FROM transactions").get()?.amount_minor).toBe(1_234);
    } finally {
      restored.close();
    }
    const original = readFileSync(target);
    expect(restore().status).toBe(1);
    expect(readFileSync(target)).toEqual(original);
  });

  it("跨平台恢复命令拒绝并非 SMB 快照的完整 SQLite 文件", () => {
    const directory = path.dirname(context.config.databasePath);
    const source = path.join(directory, "other.sqlite");
    const destination = path.join(directory, "restored.sqlite");
    const other = new DatabaseSync(source);
    other.exec("CREATE TABLE other (id INTEGER PRIMARY KEY)");
    other.close();
    const result = spawnSync(process.execPath, ["scripts/restore-backup.mjs", source, "--to", destination], {
      encoding: "utf8"
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("缺少 SMB 账本表");
    expect(existsSync(destination)).toBe(false);
  });

  it.each([
    ["DROP TABLE plans", "缺少 SMB 账本表：plans"],
    ["ALTER TABLE plans DROP COLUMN note", "缺少 SMB 账本列：plans.note"]
  ])("拒绝迁移记录完整但执行了 %s 的 SQLite 快照", async (change, message) => {
    const service = new BackupService(context.database, context.repository, context.config);
    const snapshot = (await service.createBackup()).localPath;
    const incomplete = new DatabaseSync(snapshot);
    try {
      incomplete.exec(change);
      expect(incomplete.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(incomplete.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      incomplete.close();
    }
    const target = path.join(path.dirname(context.config.databasePath), "invalid-restore.sqlite");
    const result = spawnSync(process.execPath, ["scripts/restore-backup.mjs", snapshot, "--to", target], {
      encoding: "utf8"
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(target)).toBe(false);
  });

  it("允许恢复表结构完整的旧版本快照", () => {
    const directory = path.dirname(context.config.databasePath);
    const source = path.join(directory, "version-1.sqlite");
    const target = path.join(directory, "restored.sqlite");
    const firstMigration = migrations[0];
    const old = new DatabaseSync(source);
    try {
      for (const statement of firstMigration.statements) old.exec(statement);
      old
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(firstMigration.version, firstMigration.name, "2026-01-01T00:00:00Z");
    } finally {
      old.close();
    }
    const result = spawnSync(process.execPath, ["scripts/restore-backup.mjs", source, "--to", target], {
      encoding: "utf8"
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(target)).toEqual(readFileSync(source));
  });

  it("每日备份调度器根据账本时区判定执行时机与当日去重", () => {
    context.config.timezone = "America/New_York"; // UTC-4 in summer
    const service = new BackupService(context.database, context.repository, context.config);

    // 2026-08-05 05:00 UTC -> 纽约时间 01:00 (hours < 3)，不应触发
    expect(service.isDue(new Date("2026-08-05T05:00:00.000Z"))).toBe(false);

    // 2026-08-05 08:00 UTC -> 纽约时间 04:00 (hours >= 3)，且无上次执行记录，应触发
    expect(service.isDue(new Date("2026-08-05T08:00:00.000Z"))).toBe(true);

    // 模拟上次成功备份发生在纽约时间的 2026-08-04 晚上（UTC 2026-08-05T02:00:00Z，纽约时间 2026-08-04 22:00）
    context.database
      .prepare(
        "INSERT INTO settings(key, value, updated_at) VALUES ('backup.lastSuccessAt', '2026-08-05T02:00:00.000Z', '2026-08-05T02:00:00.000Z')"
      )
      .run();
    // 此时在纽约时间 2026-08-05 04:00:00 (UTC 08:00:00)，由于账本日期为 2026-08-05，不同于上次的 2026-08-04，应判定为 due
    expect(service.isDue(new Date("2026-08-05T08:00:00.000Z"))).toBe(true);

    // 更新上次成功时间为同一账本日期（纽约时间 2026-08-05 04:00，UTC 08:00）
    context.database
      .prepare(
        "UPDATE settings SET value = '2026-08-05T08:00:00.000Z', updated_at = '2026-08-05T08:00:00.000Z' WHERE key = 'backup.lastSuccessAt'"
      )
      .run();
    // 之后在纽约时间 2026-08-05 10:00 (UTC 14:00)，同一账本日期不应再次触发
    expect(service.isDue(new Date("2026-08-05T14:00:00.000Z"))).toBe(false);
  });
});

it("恢复需要的表和列与每个 SQLite 迁移版本的生成结果一致", () => {
  const generated = buildSchemaHistory();
  expect(generated.map(({ version }) => version)).toEqual(generated.map((_, index) => index + 1));
  expect(schemaHistory).toEqual(generated);
});
