import { config } from "dotenv";
import cliOptions from "dotenv/lib/cli-options";
import environmentOptions from "dotenv/lib/env-options";
import path from "node:path";
import process from "node:process";
import storageDefaults from "./storage-defaults.json" with { type: "json" };

export function loadEnvironment(projectRoot) {
  const options = { ...environmentOptions, ...cliOptions(process.argv) };
  const file = options.path?.startsWith("~") ? options.path : path.resolve(projectRoot, options.path || ".env");
  const { error } = config({ ...options, path: file });
  if (error && (options.path || error.code !== "ENOENT")) {
    throw new Error("无法加载 SMB 环境配置，请检查指定的配置文件。");
  }
}

export function resolveStoragePaths(projectRoot) {
  return {
    databasePath: path.resolve(projectRoot, process.env.DATABASE_PATH ?? storageDefaults.databasePath),
    backupLocalDir: path.resolve(projectRoot, process.env.BACKUP_LOCAL_DIR ?? storageDefaults.backupLocalDir)
  };
}
