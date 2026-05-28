import type { AuditVerdict, SlowJob } from "../shared/types";

export function buildInitialWorkerPrompt(goal: string, acceptanceCriteria: string[]): string {
  return [
    "You are running inside Audit.Pro as the local xhigh worker pass.",
    "Work only inside the current isolated workspace. Do not ask for interactive approval because this is non-interactive Codex exec mode.",
    "Your task is to make the project satisfy the user's goal. Prefer small, verifiable changes and run local checks when available.",
    "",
    "User goal:",
    goal,
    "",
    "Frozen acceptance criteria:",
    ...acceptanceCriteria.map((criterion, index) => `${index + 1}. ${criterion}`),
    "",
    "When done, summarize what changed, what checks ran, and any residual risks."
  ].join("\n");
}

export function buildResumePrompt(job: SlowJob, verdict: AuditVerdict): string {
  return [
    "Audit.Pro received the Pro audit verdict below. Continue the same task in this workspace.",
    "Address every blocking issue and failed or unknown acceptance criterion. Run relevant local checks when possible.",
    "",
    "Original goal:",
    job.goal,
    "",
    "Audit verdict:",
    JSON.stringify(verdict, null, 2),
    "",
    "Direct next prompt from the auditor:",
    verdict.next_prompt_for_xhigh,
    "",
    "Stop when the acceptance criteria are satisfied and summarize the changes and checks."
  ].join("\n");
}

export function deriveAcceptanceCriteria(goal: string): string[] {
  const cleaned = goal.trim().replace(/\s+/g, " ");
  return [
    `The implementation satisfies the user goal: ${cleaned}`,
    "The result is implemented in the isolated workspace without requiring manual edits.",
    "Relevant local checks pass, or skipped checks are explicitly justified.",
    "The Pro audit reports no blocking issues or failed acceptance criteria."
  ];
}
