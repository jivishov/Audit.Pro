import type { AuditProApi } from "../../preload";
import type { AuditState, RendererEvent, RuntimeDetection, SlowJob } from "../../shared/types";

export function installDevBridge(): void {
  if (window.auditPro) return;

  let state = createDevState();
  const listeners = new Set<(event: RendererEvent) => void>();
  const emit = (event: RendererEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const api: AuditProApi = {
    state: {
      load: async () => state,
      refreshCodex: async () => {
        state = {
          ...state,
          codexMirror: {
            dbPath: "C:\\Users\\Emil\\.codex\\state_5.sqlite",
            projectCount: state.projects.length,
            threadCount: state.threads.length,
            refreshedAt: new Date().toISOString(),
            errors: []
          }
        };
        emit({ type: "state", state });
        return state;
      },
      updateSettings: async (settings) => {
        state = { ...state, settings: { ...state.settings, ...settings } };
        emit({ type: "state", state });
        return state;
      },
      select: async (selection) => {
        state = { ...state, ...selection };
        emit({ type: "state", state });
        return state;
      }
    },
    runtime: {
      detect: async () => {
        const detection: RuntimeDetection = {
          codexFound: true,
          codexVersion: "codex-cli 0.104.0",
          codexLoginStatus: "Logged in using ChatGPT",
          openAiApiKeyConfigured: state.settings.hasOpenAiApiKey,
          errors: []
        };
        emit({ type: "runtime", detection });
        return detection;
      }
    },
    security: {
      setOpenAiApiKey: async () => {
        state = { ...state, settings: { ...state.settings, hasOpenAiApiKey: true } };
        emit({ type: "state", state });
        return { configured: true };
      },
      clearOpenAiApiKey: async () => {
        state = { ...state, settings: { ...state.settings, hasOpenAiApiKey: false } };
        emit({ type: "state", state });
        return { configured: false };
      }
    },
    project: {
      selectFolder: async () => ({ canceled: true })
    },
    job: {
      start: async (request) => {
        const now = new Date().toISOString();
        const finalMessage = "xhigh worker finished the first pass and is ready for GPT-5.5 batch audit.";
        const job: SlowJob = {
          id: crypto.randomUUID(),
          projectId: request.projectId,
          threadId: request.threadId ?? state.selectedThreadId!,
          goal: request.goal,
          acceptanceCriteria: ["Goal implemented", "Checks pass", "Pro audit accepts result"],
          status: "paused",
          iteration: 1,
          maxIterations: request.maxIterations ?? 5,
          sourcePath: "E:\\Projects\\Audit.Pro",
          worktreePath: "C:\\Users\\Emil\\AppData\\Roaming\\Audit.Pro\\jobs\\demo\\worktree",
          codexThreadId: "demo-thread-id",
          workerFinalMessage: finalMessage,
          stages: [
            { id: "prepare", label: "isolate workspace", status: "complete", detail: "Snapshot ready" },
            { id: "worker", label: "xhigh worker pass", status: "complete", detail: "xhigh worker finished" },
            { id: "verify", label: "local verification", status: "complete", detail: "Checks finished" },
            { id: "audit", label: "GPT-5.5 batch audit", status: "pending", detail: "Ready for approval" },
            { id: "done", label: "completion verdict", status: "pending" }
          ],
          events: [
            {
              id: crypto.randomUUID(),
              type: "thread.started",
              label: "Codex thread started",
              detail: "demo-thread-id",
              createdAt: now
            },
            {
              id: crypto.randomUUID(),
              type: "item.completed",
              label: "agent message",
              detail: "first pass complete",
              createdAt: now
            }
          ],
          artifacts: [],
          verificationResults: [
            {
              id: crypto.randomUUID(),
              command: "npm run typecheck",
              status: "passed",
              output: "passed",
              startedAt: now,
              completedAt: now
            }
          ],
          auditVerdicts: [],
          createdAt: now,
          updatedAt: now
        };
        const thread = state.threads[0];
        thread.jobIds = [job.id, ...thread.jobIds];
        thread.messages = [
          ...thread.messages,
          { id: crypto.randomUUID(), role: "user", content: request.goal, linkedJobId: job.id, createdAt: now },
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: finalMessage,
            linkedJobId: job.id,
            createdAt: now
          }
        ];
        state = { ...state, jobs: [job, ...state.jobs], threads: [thread], selectedThreadId: thread.id };
        emit({ type: "state", state });
        return { job, thread };
      },
      approveBatch: async (jobId) =>
        updateJob(jobId, {
          status: "audit-pending",
          batch: { status: "in_progress", batchId: "batch_demo" },
          stages: updateStage(state.jobs.find((candidate) => candidate.id === jobId)?.stages ?? [], "audit", "running", "Batch submitted")
        }),
      pollBatch: async (jobId) =>
        updateJob(jobId, {
          status: "completed",
          stages: updateStage(
            updateStage(state.jobs.find((candidate) => candidate.id === jobId)?.stages ?? [], "audit", "complete", "Pro audit accepted result"),
            "done",
            "complete",
            "Goal accepted"
          ),
          auditVerdicts: [
            {
              complete: true,
              blocking_issues: [],
              acceptance_results: [{ criterion: "Goal implemented", status: "pass", evidence: "Demo batch audit accepted the result." }],
              required_local_checks: ["npm run typecheck"],
              next_prompt_for_xhigh: "",
              risk_summary: "Demo verdict is complete."
            }
          ],
          batch: { status: "completed", batchId: "batch_demo" }
        }),
      retry: async (jobId) => updateJob(jobId, { status: "worker-running" }),
      cancel: async (jobId) => updateJob(jobId, { status: "cancelled" })
    },
    nativeWindow: {
      minimize: async () => undefined,
      toggleMaximize: async () => undefined,
      close: async () => undefined
    },
    events: {
      subscribe: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      }
    }
  };

  window.auditPro = api;

  async function updateJob(jobId: string, patch: Partial<SlowJob>): Promise<SlowJob> {
    const job = state.jobs.find((candidate) => candidate.id === jobId);
    if (!job) throw new Error("Demo job not found.");
    const next = { ...job, ...patch, updatedAt: new Date().toISOString() };
    state = { ...state, jobs: state.jobs.map((candidate) => (candidate.id === jobId ? next : candidate)) };
    emit({ type: "job", job: next });
    emit({ type: "state", state });
    return next;
  }
}

function updateStage(
  stages: SlowJob["stages"],
  id: string,
  status: SlowJob["stages"][number]["status"],
  detail: string
): SlowJob["stages"] {
  return stages.map((stage) =>
    stage.id === id
      ? {
          ...stage,
          status,
          detail,
          startedAt: status === "running" ? new Date().toISOString() : stage.startedAt,
          completedAt: ["complete", "failed", "cancelled"].includes(status) ? new Date().toISOString() : stage.completedAt
        }
      : stage
  );
}

function createDevState(): AuditState {
  const now = new Date().toISOString();
  const projectId = crypto.randomUUID();
  const threadId = crypto.randomUUID();
  return {
    projects: [
      {
        id: projectId,
        name: "Audit.Pro",
        path: "E:\\Projects\\Audit.Pro",
        status: "ready",
        updatedAt: now,
        threadIds: [threadId]
      }
    ],
    threads: [
      {
        id: threadId,
        projectId,
        title: "/slow audit loop",
        messages: [
          {
            id: crypto.randomUUID(),
            role: "system",
            content: "Audit.Pro is ready to run Codex CLI xhigh passes and GPT-5.5 batch audits.",
            createdAt: now
          }
        ],
        jobIds: [],
        updatedAt: now
      }
    ],
    jobs: [],
    selectedProjectId: projectId,
    selectedThreadId: threadId,
    settings: {
      auditorModel: "gpt-5.5",
      maxIterations: 5,
      requireApprovalBeforeBatch: true,
      hasOpenAiApiKey: false,
      theme: "dark"
    },
    codexMirror: {
      dbPath: "C:\\Users\\Emil\\.codex\\state_5.sqlite",
      projectCount: 1,
      threadCount: 1,
      refreshedAt: now,
      errors: []
    }
  };
}
