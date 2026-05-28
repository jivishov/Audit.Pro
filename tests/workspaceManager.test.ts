import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WorkspaceManager } from "../src/main/workspaceManager";

describe("WorkspaceManager", () => {
  it("creates a snapshot workspace for non-git folders and skips node_modules", async () => {
    const root = await mkdir(path.join(os.tmpdir(), `audit-pro-test-${Date.now()}`), { recursive: true });
    const source = path.join(root!, "source");
    const userData = path.join(root!, "userData");
    await mkdir(path.join(source, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(source, "index.txt"), "hello", "utf8");
    await writeFile(path.join(source, "node_modules", "pkg", "ignored.txt"), "ignore", "utf8");

    const workspace = await new WorkspaceManager(userData).createIsolatedWorkspace(source, "job-1");
    expect(workspace.mode).toBe("snapshot");
    await expect(readFile(path.join(workspace.path, "index.txt"), "utf8")).resolves.toBe("hello");
    await expect(readFile(path.join(workspace.path, "node_modules", "pkg", "ignored.txt"), "utf8")).rejects.toThrow();
  });
});
