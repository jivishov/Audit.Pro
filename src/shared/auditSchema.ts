import type { AuditVerdict } from "./types";

export const AUDIT_VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "complete",
    "blocking_issues",
    "acceptance_results",
    "required_local_checks",
    "next_prompt_for_xhigh",
    "risk_summary"
  ],
  properties: {
    complete: { type: "boolean" },
    blocking_issues: {
      type: "array",
      items: { type: "string" }
    },
    acceptance_results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["criterion", "status", "evidence"],
        properties: {
          criterion: { type: "string" },
          status: { type: "string", enum: ["pass", "fail", "unknown"] },
          evidence: { type: "string" }
        }
      }
    },
    required_local_checks: {
      type: "array",
      items: { type: "string" }
    },
    next_prompt_for_xhigh: { type: "string" },
    risk_summary: { type: "string" }
  }
} as const;

export function isCompleteVerdict(verdict: AuditVerdict, localChecksPassed: boolean): boolean {
  return (
    verdict.complete &&
    localChecksPassed &&
    verdict.blocking_issues.length === 0 &&
    verdict.acceptance_results.every((result) => result.status !== "fail")
  );
}
