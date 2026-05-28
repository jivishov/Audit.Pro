import { describe, expect, it } from "vitest";
import { isCompleteVerdict } from "../src/shared/auditSchema";

describe("audit completion gate", () => {
  it("requires complete verdict, no blocking issues, no failed criteria, and local checks", () => {
    const verdict = {
      complete: true,
      blocking_issues: [],
      acceptance_results: [{ criterion: "goal", status: "pass" as const, evidence: "verified" }],
      required_local_checks: [],
      next_prompt_for_xhigh: "",
      risk_summary: "low"
    };
    expect(isCompleteVerdict(verdict, true)).toBe(true);
    expect(isCompleteVerdict({ ...verdict, blocking_issues: ["bug"] }, true)).toBe(false);
    expect(
      isCompleteVerdict(
        { ...verdict, acceptance_results: [{ criterion: "goal", status: "fail", evidence: "broken" }] },
        true
      )
    ).toBe(false);
    expect(isCompleteVerdict(verdict, false)).toBe(false);
  });
});
