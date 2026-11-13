import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app";
import { createTestContext, type TestContext } from "./helpers";

const shell = "<!doctype html><title>SMB</title>";

describe("built app shell", () => {
  let context: TestContext;
  let root: string;
  let distPath: string;

  beforeEach(() => {
    context = createTestContext();
    // A dot-directory in the install path, as in ~/.local/share/smb or ~/.cache/smb.
    root = mkdtempSync(path.join(tmpdir(), "money-manager-static-"));
    distPath = path.join(root, ".hidden", "smb", "dist");
    mkdirSync(path.join(distPath, "assets"), { recursive: true });
    writeFileSync(path.join(distPath, "index.html"), shell);
    writeFileSync(path.join(distPath, "assets", "app-abc123.js"), "console.log(1);");
    writeFileSync(path.join(distPath, "sw.js"), "// sw");
  });

  afterEach(() => {
    context.cleanup();
    rmSync(root, { recursive: true, force: true });
  });

  it("serves the shell for / and client routes when the install path contains a dot-directory", async () => {
    const app = createApp(context.config, context.database, distPath).app;

    for (const route of ["/", "/matters", "/bills?view=trash"]) {
      const response = await request(app).get(route).expect(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["cache-control"]).toBe("no-store, no-cache, must-revalidate");
      expect(response.text).toBe(shell);
    }
  });

  it("serves the shell from /auth/complete outside the test environment", async () => {
    const development = createTestContext({ nodeEnv: "development" });
    try {
      const app = createApp(development.config, development.database, distPath).app;
      const response = await request(app).get("/auth/complete").expect(200);
      expect(response.text).toBe(shell);
      expect(response.headers["cache-control"]).toBe("no-store, no-cache, must-revalidate");
    } finally {
      development.cleanup();
    }
  });

  it("caches hashed assets but never the entry files", async () => {
    const app = createApp(context.config, context.database, distPath).app;

    const asset = await request(app).get("/assets/app-abc123.js").expect(200);
    expect(asset.headers["cache-control"]).toContain("immutable");
    const worker = await request(app).get("/sw.js").expect(200);
    expect(worker.headers["cache-control"]).toBe("no-store, no-cache, must-revalidate");
  });

  it("keeps API, auth, MCP and health paths out of the SPA fallback", async () => {
    const app = createApp(context.config, context.database, distPath).app;

    const missing = await request(app).get("/api/v1/does-not-exist").expect(404);
    expect(missing.body.error.code).toBe("NOT_FOUND");
    await request(app).get("/auth/unknown").expect(404);
    const health = await request(app).get("/health").expect(200);
    expect(health.body.status).toBe("ok");
  });

  it("does not expose dotfiles inside dist", async () => {
    writeFileSync(path.join(distPath, ".secret"), "nope");
    const app = createApp(context.config, context.database, distPath).app;

    const response = await request(app).get("/.secret");
    expect(response.text).not.toContain("nope");
  });
});
