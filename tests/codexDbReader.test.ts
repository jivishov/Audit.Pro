import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CodexDbReader, codexProjectId, codexThreadId, normalizeCodexPath } from "../src/main/codexDbReader";

describe("CodexDbReader", () => {
  it("loads active Codex threads grouped by cwd and parses visible transcript messages", async () => {
    const fixture = await createFixture();
    const projectPath = path.join(fixture.root, "project");
    await mkdir(projectPath, { recursive: true });
    const rolloutPath = path.join(fixture.root, "rollout.jsonl");
    await writeFile(
      rolloutPath,
      [
        jsonl("response_item", {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: "hidden" }]
        }),
        jsonl("event_msg", { type: "user_message", message: "duplicate event message" }),
        jsonl("response_item", {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Build this" }, { type: "input_image", image_url: "file://image.png" }]
        }),
        jsonl("response_item", {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Done" }]
        })
      ].join("\n"),
      "utf8"
    );
    insertThread(fixture.db, {
      id: "thread-1",
      cwd: `\\\\?\\${projectPath}`,
      rolloutPath,
      title: "Visible thread",
      archived: 0,
      updatedAtMs: 2000
    });
    insertThread(fixture.db, {
      id: "thread-archived",
      cwd: `\\\\?\\${projectPath}`,
      rolloutPath,
      title: "Archived thread",
      archived: 1,
      updatedAtMs: 3000
    });
    fixture.db.close();

    const snapshot = await new CodexDbReader(fixture.codexHome).read();

    expect(snapshot.status.errors).toEqual([]);
    expect(snapshot.projects).toHaveLength(1);
    expect(snapshot.projects[0]).toMatchObject({
      id: codexProjectId(projectPath),
      path: projectPath,
      status: "ready",
      source: "codex",
      threadIds: [codexThreadId("thread-1")]
    });
    expect(snapshot.threads).toHaveLength(1);
    expect(snapshot.threads[0]).toMatchObject({
      id: codexThreadId("thread-1"),
      projectId: codexProjectId(projectPath),
      title: "Visible thread",
      source: "codex",
      codexThreadId: "thread-1"
    });
    expect(snapshot.threads[0].messages.map((message) => [message.role, message.content])).toEqual([
      ["user", "Build this\n\n[image]"],
      ["assistant", "Done"]
    ]);
  });

  it("falls back to the first user message when a rollout file is missing", async () => {
    const fixture = await createFixture();
    const projectPath = path.join(fixture.root, "missing-rollout-project");
    await mkdir(projectPath, { recursive: true });
    insertThread(fixture.db, {
      id: "thread-2",
      cwd: projectPath,
      rolloutPath: path.join(fixture.root, "missing.jsonl"),
      title: "",
      firstUserMessage: "Fallback prompt",
      archived: 0,
      updatedAtMs: 4000
    });
    fixture.db.close();

    const snapshot = await new CodexDbReader(fixture.codexHome).read();

    expect(snapshot.threads[0].title).toBe("Fallback prompt");
    expect(snapshot.threads[0].messages).toMatchObject([{ role: "user", content: "Fallback prompt" }]);
  });

  it("reports a schema error instead of throwing when the Codex DB shape changes", async () => {
    const fixture = await createFixture({ createThreadsTable: false });
    fixture.db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY)");
    fixture.db.close();

    const snapshot = await new CodexDbReader(fixture.codexHome).read();

    expect(snapshot.projects).toEqual([]);
    expect(snapshot.threads).toEqual([]);
    expect(snapshot.status.errors[0]).toContain("threads.rollout_path");
  });

  it("normalizes Windows extended paths", () => {
    expect(normalizeCodexPath("\\\\?\\E:\\Projects\\Audit.Pro")).toBe("E:\\Projects\\Audit.Pro");
  });
});

async function createFixture(options: { createThreadsTable?: boolean } = {}): Promise<{
  root: string;
  codexHome: string;
  db: DatabaseSync;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "audit-pro-codex-db-"));
  const codexHome = path.join(root, ".codex");
  await mkdir(codexHome, { recursive: true });
  const db = new DatabaseSync(path.join(codexHome, "state_5.sqlite"));
  if (options.createThreadsTable !== false) {
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        rollout_path TEXT NOT NULL,
        created_at INTEGER,
        updated_at INTEGER,
        source TEXT,
        model_provider TEXT,
        cwd TEXT NOT NULL,
        title TEXT NOT NULL,
        sandbox_policy TEXT,
        approval_mode TEXT,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        has_user_event INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        first_user_message TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER,
        updated_at_ms INTEGER
      )
    `);
  }
  return { root, codexHome, db };
}

function insertThread(
  db: DatabaseSync,
  row: {
    id: string;
    cwd: string;
    rolloutPath: string;
    title: string;
    firstUserMessage?: string;
    archived: number;
    updatedAtMs: number;
  }
): void {
  db.prepare(
    `INSERT INTO threads (
      id, rollout_path, created_at, updated_at, cwd, title, archived,
      first_user_message, preview, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    row.rolloutPath,
    1,
    1,
    row.cwd,
    row.title,
    row.archived,
    row.firstUserMessage ?? "",
    row.firstUserMessage ?? "",
    1000,
    row.updatedAtMs
  );
}

function jsonl(type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: "2026-01-01T00:00:00.000Z", type, payload });
}
