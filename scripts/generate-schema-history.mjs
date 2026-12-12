import { writeFileSync } from "node:fs";
import { buildSchemaHistory } from "../db/build-schema-history.ts";

writeFileSync(
  new URL("../db/schema-history.json", import.meta.url),
  JSON.stringify(buildSchemaHistory(), null, 2) + "\n"
);
