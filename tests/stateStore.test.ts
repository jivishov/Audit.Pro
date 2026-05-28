import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CodexMirrorSnapshot } from "../src/main/codexDbReader";
import { StateStore, type CodexMirrorReader } from "../src/main/stateStore";
import type { SlowJob } from "../src/shared/types";

describe("StateStore Codex mirror composition", () => {
  it("returns Codex mirror projects and threads without writing them to Audit.Pro JSON state", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "audit-pro-state-"));
    const mirror = createMirror(path.join(root, "codex-project"));
    const store = new StateStore(path.join(root, "userData"), root, fakeReader(mirror));

    const loaded = await store.load();

    expect(loaded.projects.some((project) => project.source === "codex")).toBe(true);
    expect(loaded.threads.some((thread) => thread.source === "codex")).toBe(true);

    const persisted = JSON.parse(await readFile(path.join(root, "userData", "state", "audit-state.json"), "utf8")) as {
      projects: Array<{ source?: string }>;
      threads: Array<{ source?: string }>;
    };
    expect(persisted.projects.some((project) => project.source === "codex")).toBe(false);
    expect(persisted.threads.some((thread) => thread.source === "codex")).toBe(false);
  });

  it("derives Codex thread jobIds from persisted Audit.Pro jobs", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "audit-pro-state-jobs-"));
    const mirror = createMirror(path.join(root, "codex-project"));
    await mkdir(mirror.projects[0].path, { recursive: true });
    const store = new StateStore(path.join(root, "userData"), root, fakeReader(mirror));
    await store.load();

    const now = new Date().toISOString();
    await store.updateJob({
      id: "job-1",
      projectId: mirror.projects[0].id,
      threadId: mirror.threads[0].id,
      goal: "continue",
      acceptanceCriteria: [],
      status: "queued",
      iteration: 1,
      maxIterations: 5,
      sourcePath: mirror.projects[0].path,
      codexThreadId: mirror.threads[0].codexThreadId,
      stages: [],
      events: [],
      artifacts: [],
      verificationResults: [],
      auditVerdicts: [],
      createdAt: now,
      updatedAt: now
    } satisfies SlowJob);

    const display = await store.getDisplayStateForService();
    expect(display.threads.find((thread) => thread.id === mirror.threads[0].id)?.jobIds).toEqual(["job-1"]);
  });
});

function createMirror(projectPath: string): CodexMirrorSnapshot {
  return {
    projects: [
      {
        id: "codex-project:test",
        name: "codex-project",
        path: projectPath,
        status: "ready",
        updatedAt: "2026-01-01T00:00:00.000Z",
        threadIds: ["codex-thread:thread-1"],
        source: "codex"
      }
    ],
    threads: [
      {
        id: "codex-thread:thread-1",
        projectId: "codex-project:test",
        title: "Imported",
        messages: [{ id: "m1", role: "user", content: "hello", createdAt: "2026-01-01T00:00:00.000Z" }],
        jobIds: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        source: "codex",
        codexThreadId: "thread-1",
        rolloutPath: path.join(projectPath, "rollout.jsonl")
      }
    ],
    status: {
      dbPath: "C:\\Users\\Emil\\.codex\\state_5.sqlite",
      projectCount: 1,
      threadCount: 1,
      refreshedAt: "2026-01-01T00:00:00.000Z",
      errors: []
    }
  };
}

function fakeReader(snapshot: CodexMirrorSnapshot): CodexMirrorReader {
  return {
    dbPath: snapshot.status.dbPath,
    read: async () => snapshot
  };
}
