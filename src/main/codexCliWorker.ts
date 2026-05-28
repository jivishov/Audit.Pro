import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import os from "node:os";
import { randomUUID } from "node:crypto";
import type { CodexEvent, Usage } from "./internalTypes";

export interface CodexRunOptions {
  prompt: string;
  worktreePath: string;
  codexThreadId?: string;
  onEvent: (event: CodexEvent) => void;
  signal?: AbortSignal;
}

export interface CodexRunResult {
  codexThreadId?: string;
  finalMessage: string;
  usage?: Usage;
  events: CodexEvent[];
}

export interface CodexDetection {
  found: boolean;
  version?: string;
  loginStatus?: string;
  errors: string[];
}

export class CodexCliWorker extends EventEmitter {
  async detect(): Promise<CodexDetection> {
    const errors: string[] = [];
    const version = await runCodexProbe(["--version"]).catch((error: Error) => {
      errors.push(error.message);
      return "";
    });
    const loginStatus = await runCodexProbe(["login", "status"]).catch((error: Error) => {
      errors.push(error.message);
      return "";
    });
    return {
      found: Boolean(version),
      version: version || undefined,
      loginStatus: loginStatus || undefined,
      errors
    };
  }

  run(options: CodexRunOptions): Promise<CodexRunResult> {
    const args = options.codexThreadId
      ? buildCodexResumeArgs(options.codexThreadId)
      : buildCodexInitialArgs(options.worktreePath);

    return runCodexProcess(args, options);
  }
}

export function buildCodexInitialArgs(worktreePath: string): string[] {
  return [
    "exec",
    "--json",
    "-c",
    'model_reasoning_effort="xhigh"',
    "--sandbox",
    "workspace-write",
    "--cd",
    worktreePath,
    "--skip-git-repo-check",
    "-"
  ];
}

export function buildCodexResumeArgs(threadId: string): string[] {
  return [
    "exec",
    "resume",
      "--json",
      "-c",
      'model_reasoning_effort="xhigh"',
      "--skip-git-repo-check",
      threadId,
      "-"
    ];
}

export function normalizeCodexEvent(raw: unknown): CodexEvent {
  const object = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const type = typeof object.type === "string" ? object.type : "unknown";
  const item = object.item && typeof object.item === "object" ? (object.item as Record<string, unknown>) : null;
  const itemType = item && typeof item.type === "string" ? item.type : "";

  return {
    id: randomUUID(),
    type,
    label: labelForEvent(type, itemType),
    detail: detailForEvent(type, item),
    raw,
    createdAt: new Date().toISOString()
  };
}

export function parseJsonlLine(line: string): unknown | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  return JSON.parse(trimmed) as unknown;
}

async function runCodexProcess(args: string[], options: CodexRunOptions): Promise<CodexRunResult> {
  const events: CodexEvent[] = [];
  let stdoutBuffer = "";
  let stderrBuffer = "";
  let finalMessage = "";
  let codexThreadId = options.codexThreadId;
  let usage: Usage | undefined;

  const child = spawn(resolveCodexCommand(), args, {
    cwd: options.worktreePath,
    windowsHide: true,
    env: process.env
  });

  const abort = (): void => {
    if (!child.killed) {
      child.kill();
    }
  };
  options.signal?.addEventListener("abort", abort, { once: true });

  child.stdin.write(options.prompt);
  child.stdin.end();

  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) {
      processJsonLine(line);
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    stderrBuffer += chunk.toString("utf8");
  });

  return await new Promise<CodexRunResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      options.signal?.removeEventListener("abort", abort);
      if (stdoutBuffer.trim()) {
        try {
          processJsonLine(stdoutBuffer);
        } catch (error) {
          reject(error);
          return;
        }
      }
      if (code !== 0 || signal) {
        reject(new Error(`codex exited with ${signal ? `signal ${signal}` : `code ${code}`}: ${stderrBuffer.trim()}`));
        return;
      }
      resolve({ codexThreadId, finalMessage, usage, events });
    });
  });

  function processJsonLine(line: string): void {
    const raw = parseJsonlLine(line);
    if (!raw) {
      return;
    }
    const normalized = normalizeCodexEvent(raw);
    events.push(normalized);
    options.onEvent(normalized);

    const object = raw as Record<string, unknown>;
    if (object.type === "thread.started" && typeof object.thread_id === "string") {
      codexThreadId = object.thread_id;
    }
    if (object.type === "turn.completed" && object.usage && typeof object.usage === "object") {
      usage = object.usage as Usage;
    }
    const item = object.item && typeof object.item === "object" ? (object.item as Record<string, unknown>) : null;
    if (object.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") {
      finalMessage = item.text;
    }
  }
}

function labelForEvent(type: string, itemType: string): string {
  if (type === "thread.started") return "Codex thread started";
  if (type === "turn.started") return "xhigh turn started";
  if (type === "turn.completed") return "xhigh turn completed";
  if (type === "turn.failed") return "xhigh turn failed";
  if (type.startsWith("item.") && itemType) return itemType.replaceAll("_", " ");
  return type;
}

function detailForEvent(type: string, item: Record<string, unknown> | null): string | undefined {
  if (!item) {
    return undefined;
  }
  if (typeof item.text === "string") return truncate(item.text, 400);
  if (typeof item.command === "string") return item.command;
  if (Array.isArray(item.changes)) return `${item.changes.length} file change(s)`;
  if (Array.isArray(item.items)) return `${item.items.length} todo item(s)`;
  if (type === "item.completed" && typeof item.message === "string") return item.message;
  return undefined;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function resolveCodexCommand(): string {
  if (process.platform === "win32") {
    return "codex.cmd";
  }
  return "codex";
}

async function runCodexProbe(args: string[]): Promise<string> {
  const child = spawn(resolveCodexCommand(), args, {
    windowsHide: true,
    env: process.env,
    cwd: os.homedir()
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  return await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim() || stderr.trim());
      } else {
        reject(new Error(stderr.trim() || `codex probe exited with ${code}`));
      }
    });
  });
}
