import { describe, expect, it } from "vitest";
import { createBatchRequest, parseBatchOutput } from "../src/main/batchAuditor";
import type { AuditContext } from "../src/main/batchAuditor";
import type { SlowJob } from "../src/shared/types";

describe("Batch auditor helpers", () => {
  it("creates a Responses batch request for GPT-5.5 structured audit", () => {
    const request = createBatchRequest("job-1:iteration:1", context());
    expect(request).toMatchObject({
      custom_id: "job-1:iteration:1",
      method: "POST",
      url: "/v1/responses"
    });
    expect((request.body as { model: string }).model).toBe("gpt-5.5");
  });

  it("parses a successful batch output verdict", () => {
    const verdict = {
      complete: true,
      blocking_issues: [],
      acceptance_results: [{ criterion: "works", status: "pass", evidence: "tests" }],
      required_local_checks: ["npm run build"],
      next_prompt_for_xhigh: "",
      risk_summary: "low"
    };
    const jsonl = `${JSON.stringify({
      custom_id: "job",
      response: {
        status_code: 200,
        body: {
          output: [{ content: [{ type: "output_text", text: JSON.stringify(verdict) }] }]
        }
      }
    })}\n`;
    expect(parseBatchOutput(jsonl)).toEqual(verdict);
  });
});

function context(): AuditContext {
  return {
    model: "gpt-5.5",
    diff: "diff --git a/a b/a",
    diffStat: "1 file changed",
    verificationResults: [],
    job: {
      id: "job-1",
      projectId: "project-1",
      threadId: "thread-1",
      goal: "ship it",
      acceptanceCriteria: ["works"],
      status: "audit-submitting",
      iteration: 1,
      maxIterations: 5,
      sourcePath: "E:\\source",
      worktreePath: "E:\\worktree",
      workerFinalMessage: "done",
      stages: [],
      events: [],
      artifacts: [],
      verificationResults: [],
      auditVerdicts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z"
    } satisfies SlowJob
  };
}
