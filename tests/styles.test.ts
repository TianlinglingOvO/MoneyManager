import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// src/styles.css is an ordered index of @import lines; read the partials in that order.
const stylesIndex = readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
const partials = [...stylesIndex.matchAll(/@import "(\.\/styles\/[^"]+)"/g)].map((match) => match[1]);
const css = partials.map((file) => readFileSync(path.resolve(__dirname, "../src", file), "utf8")).join("\n");

describe("样式分片", () => {
  it("src/styles.css 只是按层叠顺序排列的导入清单，且每个分片都被导入", () => {
    const onDisk = readdirSync(path.resolve(__dirname, "../src/styles"))
      .filter((name) => name.endsWith(".css"))
      .sort();
    // The numeric prefix is the cascade order; an unlisted or reordered partial silently changes the design.
    expect(partials.map((file) => path.basename(file))).toEqual(onDisk);
    expect(
      stylesIndex
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/@import "[^"]+";/g, "")
        .trim()
    ).toBe("");
  });
});

describe("页面背景层", () => {
  it("背景画在固定的 body::before 层上，并位于 body 底色之上", () => {
    // Without its own stacking context, body's opaque background colour covers the z-index:-1 layer.
    expect(css).toMatch(/body \{[^}]*isolation: isolate/);
    expect(css).toMatch(
      /body::before \{[^}]*position: fixed[^}]*z-index: -1[^}]*background-image: var\(--app-background-image/
    );
    expect(css).not.toMatch(/background-attachment: fixed/);
  });
});
