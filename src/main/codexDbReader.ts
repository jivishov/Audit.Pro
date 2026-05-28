import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AuditThread, CodexMirrorStatus, Message, Project } from "../shared/types";

export interface CodexMirrorSnapshot {
  projects: Project[];
  threads: AuditThread[];
  status: CodexMirrorStatus;
}

interface CodexThreadRow {
  id: string;
  rollout_path: string;
  cwd: string;
  title: string;
  first_user_message?: string;
  preview?: string;
  created_at?: number;
  updated_at?: number;
  created_at_ms?: number;
  updated_at_ms?: number;
}

interface CodexThreadEntry {
  thread: AuditThread;
  cwd: string;
}

const REQUIRED_THREAD_COLUMNS = new Set(["id", "rollout_path", "cwd", "title", "archived"]);

export class CodexDbReader {
  constructor(private codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex")) {}

  get dbPath(): string {
    return path.join(this.codexHome, "state_5.sqlite");
  }

  async read(): Promise<CodexMirrorSnapshot> {
    const refreshedAt = new Date().toISOString();
    const emptyStatus = (errors: string[]): CodexMirrorSnapshot => ({
      projects: [],
      threads: [],
      status: {
        dbPath: this.dbPath,
        projectCount: 0,
        threadCount: 0,
        refreshedAt,
        errors
      }
    });

    if (!existsSync(this.dbPath)) {
      return emptyStatus([`Codex DB was not found at ${this.dbPath}.`]);
    }

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(this.dbPath, { readOnly: true, timeout: 250 });
      const columns = new Set(
        db
          .prepare("PRAGMA table_info(threads)")
          .all()
          .map((row) => String((row as { name?: unknown }).name ?? ""))
      );
      for (const column of REQUIRED_THREAD_COLUMNS) {
        if (!columns.has(column)) {
          return emptyStatus([`Codex DB schema is missing threads.${column}.`]);
        }
      }

      const rows = db
        .prepare(
          `SELECT id, rollout_path, cwd, title, first_user_message, preview,
                  created_at, updated_at, created_at_ms, updated_at_ms
             FROM threads
            WHERE archived = 0
            ORDER BY COALESCE(updated_at_ms, updated_at * 1000, created_at_ms, created_at * 1000, 0) DESC`
        )
        .all() as unknown as CodexThreadRow[];

      const entries = await Promise.all(rows.map((row) => this.toAuditThreadEntry(row)));
      const threads = entries.map((entry) => entry.thread);
      const projects = createProjects(entries);
      return {
        projects,
        threads,
        status: {
          dbPath: this.dbPath,
          projectCount: projects.length,
          threadCount: threads.length,
          refreshedAt,
          errors: []
        }
      };
    } catch (error) {
      return emptyStatus([error instanceof Error ? error.message : String(error)]);
    } finally {
      db?.close();
    }
  }

  private async toAuditThreadEntry(row: CodexThreadRow): Promise<CodexThreadEntry> {
    const cwd = normalizeCodexPath(row.cwd);
    const projectId = codexProjectId(cwd);
    const updatedAt = toIso(row.updated_at_ms, row.updated_at);
    const title = cleanTitle(row.title) || cleanTitle(row.preview) || cleanTitle(row.first_user_message) || row.id;
    const rolloutPath = normalizeCodexPath(row.rollout_path);
    const messages = await parseRolloutMessages(rolloutPath, row.id, row.first_user_message, row.created_at_ms, row.created_at);

    return {
      cwd,
      thread: {
        id: codexThreadId(row.id),
        projectId,
        title,
        messages,
        jobIds: [],
        updatedAt,
        source: "codex",
        codexThreadId: row.id,
        rolloutPath
      }
    };
  }
}

export function codexThreadId(threadId: string): string {
  return `codex-thread:${threadId}`;
}

export function codexProjectId(cwd: string): string {
  return `codex-project:${hashPath(cwd)}`;
}

export function normalizeCodexPath(value: string): string {
  let normalized = value;
  if (normalized.startsWith("\\\\?\\UNC\\")) {
    normalized = `\\\\${normalized.slice("\\\\?\\UNC\\".length)}`;
  } else if (normalized.startsWith("\\\\?\\")) {
    normalized = normalized.slice("\\\\?\\".length);
  }
  return path.normalize(normalized);
}

async function parseRolloutMessages(
  rolloutPath: string,
  codexThreadIdValue: string,
  firstUserMessage?: string,
  createdAtMs?: number,
  createdAtSeconds?: number
): Promise<Message[]> {
  try {
    const raw = await readFile(rolloutPath, "utf8");
    const messages: Message[] = [];
    const lines = raw.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line) continue;
      const parsed = parseJsonObject(line);
      if (!parsed || parsed.type !== "response_item") continue;
      const payload = asRecord(parsed.payload);
      if (!payload || payload.type !== "message") continue;
      const role = payload.role === "user" || payload.role === "assistant" ? payload.role : undefined;
      if (!role) continue;
      const content = extractVisibleContent(payload, role);
      if (!content) continue;
      messages.push({
        id: `${codexThreadIdValue}:${index}:${role}`,
        role,
        content,
        createdAt: parseTimestamp(parsed.timestamp) ?? toIso(createdAtMs, createdAtSeconds)
      });
    }
    if (messages.length > 0) return messages;
  } catch {
    // Missing or partially written rollouts should not prevent the thread from loading.
  }

  const fallback = cleanTitle(firstUserMessage);
  return fallback
    ? [
        {
          id: `${codexThreadIdValue}:fallback:user`,
          role: "user",
          content: fallback,
          createdAt: toIso(createdAtMs, createdAtSeconds)
        }
      ]
    : [];
}

function extractVisibleContent(payload: Record<string, unknown>, role: "user" | "assistant"): string {
  const content = Array.isArray(payload.content) ? payload.content : [];
  const parts: string[] = [];
  let imageCount = 0;

  for (const entry of content) {
    const item = asRecord(entry);
    if (!item) continue;
    if (role === "user" && item.type === "input_text" && typeof item.text === "string") {
      parts.push(item.text);
    }
    if (role === "assistant" && item.type === "output_text" && typeof item.text === "string") {
      parts.push(item.text);
    }
    if (role === "user" && item.type === "input_image") {
      imageCount += 1;
    }
  }

  if (imageCount > 0) {
    parts.push(imageCount === 1 ? "[image]" : `[${imageCount} images]`);
  }

  return parts.map((part) => part.trim()).filter(Boolean).join("\n\n");
}

function createProjects(entries: CodexThreadEntry[]): Project[] {
  const projects = new Map<string, Project>();
  for (const { thread, cwd } of entries) {
    const projectPath = normalizeCodexPath(cwd);
    let project = projects.get(thread.projectId);
    if (!project) {
      project = {
        id: thread.projectId,
        name: path.basename(projectPath) || projectPath,
        path: projectPath,
        status: existsSync(projectPath) ? "ready" : "missing",
        updatedAt: thread.updatedAt,
        threadIds: [],
        source: "codex"
      };
      projects.set(project.id, project);
    }
    project.threadIds.push(thread.id);
    if (thread.updatedAt > project.updatedAt) {
      project.updatedAt = thread.updatedAt;
    }
  }
  return [...projects.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function hashPath(value: string): string {
  return createHash("sha1").update(normalizePathKey(value)).digest("hex").slice(0, 16);
}

function normalizePathKey(value: string): string {
  return process.platform === "win32" ? path.resolve(value).toLocaleLowerCase() : path.resolve(value);
}

function cleanTitle(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function toIso(msValue?: number, secondsValue?: number): string {
  const value = Number.isFinite(msValue) ? msValue : secondsValue;
  if (!Number.isFinite(value)) return new Date(0).toISOString();
  const numeric = Number(value);
  const millis = numeric > 10_000_000_000 ? numeric : numeric * 1000;
  return new Date(millis).toISOString();
}
