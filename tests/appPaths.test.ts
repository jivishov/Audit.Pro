import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePreloadPath } from "../src/main/appPaths";

describe("resolvePreloadPath", () => {
  it("prefers the electron-vite .mjs preload output", async () => {
    const mainDir = await createOutDir();
    const preloadPath = path.join(mainDir, "../preload/index.mjs");
    await writeFile(preloadPath, "", "utf8");

    expect(resolvePreloadPath(mainDir)).toBe(path.normalize(preloadPath));
  });

  it("falls back to .js preload output", async () => {
    const mainDir = await createOutDir();
    const preloadPath = path.join(mainDir, "../preload/index.js");
    await writeFile(preloadPath, "", "utf8");

    expect(resolvePreloadPath(mainDir)).toBe(path.normalize(preloadPath));
  });

  it("throws a useful error when no preload output exists", async () => {
    const mainDir = await createOutDir();

    expect(() => resolvePreloadPath(mainDir)).toThrow("Preload script was not found");
  });
});

async function createOutDir(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "audit-pro-preload-"));
  const mainDir = path.join(root, "main");
  const preloadDir = path.join(root, "preload");
  await mkdir(mainDir, { recursive: true });
  await mkdir(preloadDir, { recursive: true });
  return mainDir;
}
