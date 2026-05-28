import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CodexMirrorSnapshot } from "../src/main/codexDbReader";
import { BatchAuditor } from "../src/main/batchAuditor";
import { CodexCliWorker } from "../src/main/codexCliWorker";
import { LoopOrchestrator } from "../src/main/loopOrchestrator";
import { StateStore, type CodexMirrorReader } from "../src/main/stateStore";
import { VerificationRunner } from "../src/main/verification";
import { WorkspaceManager } from "../src/main/workspaceManager";

describe("LoopOrchestrator Codex-backed startup", () => {
  it("seeds jobs from imported Codex threads with the raw Codex resume id", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "audit-pro-loop-"));
    const projectPath = path.join(root, "project");
    await mkdir(projectPath, { recursive: true });
    const mirror = createMirror(projectPath);
    const stateStore = new StateStore(path.join(root, "userData"), root, fakeReader(mirror));
    await stateStore.load();
    const orchestrator = new LoopOrchestrator(
      stateStore,
      fakeWorkspace(projectPath),
      fakeCodexWorker(),
      fakeVerificationRunner(),
      {} as BatchAuditor
    );

    const response = await orchestrator.startJob({
      projectId: mirror.projects[0].id,
      threadId: mirror.threads[0].id,
      goal: "/slow continue this work"
    });

    expect(response.job).toMatchObject({
      projectId: mirror.projects[0].id,
      threadId: mirror.threads[0].id,
      codexThreadId: "raw-thread-1"
    });
    expect(response.thread.jobIds).toEqual([response.job.id]);
  });
});

function createMirror(projectPath: string): CodexMirrorSnapshot {
  return {
    projects: [
      {
        id: "codex-project:test",
        name: "project",
        path: projectPath,
        status: "ready",
        updatedAt: "2026-01-01T00:00:00.000Z",
        threadIds: ["codex-thread:raw-thread-1"],
        source: "codex"
      }
    ],
    threads: [
      {
        id: "codex-thread:raw-thread-1",
        projectId: "codex-project:test",
        title: "Imported",
        messages: [{ id: "m1", role: "user", content: "hello", createdAt: "2026-01-01T00:00:00.000Z" }],
        jobIds: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
        source: "codex",
        codexThreadId: "raw-thread-1",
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

function fakeWorkspace(projectPath: string): WorkspaceManager {
  return {
    createIsolatedWorkspace: async () => ({ path: projectPath, mode: "snapshot", basePath: projectPath }),
    getDiff: async () => ({ stat: "", diff: "" }),
    readPackageJson: async () => null
  } as unknown as WorkspaceManager;
}

function fakeCodexWorker(): CodexCliWorker {
  return {
    run: async () => ({ codexThreadId: "raw-thread-1", finalMessage: "done", events: [] })
  } as unknown as CodexCliWorker;
}

function fakeVerificationRunner(): VerificationRunner {
  return {
    run: async () => []
  } as unknown as VerificationRunner;
}
