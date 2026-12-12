import path from "node:path";
import { loadEnvironment, resolveStoragePaths } from "../shared/storage-config.mjs";

export const projectRoot = path.resolve(import.meta.dirname, "..");
loadEnvironment(projectRoot);
export const { databasePath, backupLocalDir: backupDirectory } = resolveStoragePaths(projectRoot);
export const commandArgs = process.argv
  .slice(2)
  .filter((argument) => !/^dotenv_config_(encoding|path|quiet|debug|override|DOTENV_KEY)=.+$/.test(argument));
