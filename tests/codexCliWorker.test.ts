import { describe, expect, it } from "vitest";
import {
  buildCodexInitialArgs,
  buildCodexResumeArgs,
  normalizeCodexEvent,
  parseJsonlLine
} from "../src/main/codexCliWorker";

describe("Codex CLI worker helpers", () => {
  it("builds initial xhigh exec args without shell interpolation", () => {
    expect(buildCodexInitialArgs("E:\\worktree")).toEqual([
      "exec",
      "--json",
      "-c",
      'model_reasoning_effort="xhigh"',
      "--sandbox",
      "workspace-write",
      "--cd",
      "E:\\worktree",
      "--skip-git-repo-check",
      "-"
    ]);
  });

  it("builds resume args using the persisted thread id", () => {
    expect(buildCodexResumeArgs("thread-123")).toEqual([
      "exec",
      "resume",
      "--json",
      "-c",
      'model_reasoning_effort="xhigh"',
      "--skip-git-repo-check",
      "thread-123",
      "-"
    ]);
  });

  it("parses and normalizes JSONL event lines", () => {
    const raw = parseJsonlLine(
      JSON.stringify({
        type: "item.completed",
        item: { id: "a", type: "agent_message", text: "done" }
      })
    );
    expect(raw).toMatchObject({ type: "item.completed" });
    expect(normalizeCodexEvent(raw)).toMatchObject({
      type: "item.completed",
      label: "agent message",
      detail: "done"
    });
  });
});
