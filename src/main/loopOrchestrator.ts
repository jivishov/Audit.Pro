import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import path from "node:path";
import type {
  Artifact,
  AuditThread,
  CodexEvent,
  JobStatus,
  Message,
  SlowJob,
  SlowJobStage,
  StartJobRequest,
  StartJobResponse
} from "../shared/types";
import { isCompleteVerdict } from "../shared/auditSchema";
import { BatchAuditor, MissingApiKeyError } from "./batchAuditor";
import { CodexCliWorker } from "./codexCliWorker";
import { buildInitialWorkerPrompt, buildResumePrompt, deriveAcceptanceCriteria } from "./promptBuilder";
import { StateStore, createThread } from "./stateStore";
import { localChecksPassed, VerificationRunner } from "./verification";
import { WorkspaceManager } from "./workspaceManager";

export class LoopOrchestrator {
  private controllers = new Map<string, AbortController>();
  private batchPollTimer: NodeJS.Timeout | null = null;

  constructor(
    private stateStore: StateStore,
    private workspaceManager: WorkspaceManager,
    private codexWorker: CodexCliWorker,
    private verificationRunner: VerificationRunner,
    private batchAuditor: BatchAuditor
  ) {}

  startPolling(): void {
    if (this.batchPollTimer) return;
    this.batchPollTimer = setInterval(() => {
      void this.pollPendingBatches();
    }, 60_000);
  }

  stopPolling(): void {
    if (this.batchPollTimer) {
      clearInterval(this.batchPollTimer);
      this.batchPollTimer = null;
    }
  }

  async startJob(request: StartJobRequest): Promise<StartJobResponse> {
    const displayState = await this.stateStore.getDisplayStateForService();
    const project = displayState.projects.find((candidate) => candidate.id === request.projectId);
    if (!project) {
      throw new Error("Selected project was not found.");
    }
    if (project.status === "missing") {
      throw new Error(`Project path is missing: ${project.path}`);
    }
    await ensureProjectPathExists(project.path);

    const state = await this.stateStore.getMutableStateForService();
    let thread: AuditThread | undefined = request.threadId
      ? displayState.threads.find((candidate) => candidate.id === request.threadId)
      : undefined;
    if (!thread) {
      thread = createThread(project.id, summarizeGoal(request.goal));
      state.threads.push(thread);
      const localProject = state.projects.find((candidate) => candidate.id === project.id);
      localProject?.threadIds.push(thread.id);
    }
    const selectedThread = thread;

    const now = new Date().toISOString();
    const codexThreadId = selectedThread.source === "codex" ? selectedThread.codexThreadId : undefined;
    const job: SlowJob = {
      id: randomUUID(),
      projectId: project.id,
      threadId: selectedThread.id,
      goal: request.goal,
      acceptanceCriteria: deriveAcceptanceCriteria(request.goal),
      status: "queued",
      iteration: 1,
      maxIterations: request.maxIterations ?? state.settings.maxIterations,
      sourcePath: project.path,
      codexThreadId,
      stages: createStages(),
      events: [],
      artifacts: [],
      verificationResults: [],
      auditVerdicts: [],
      createdAt: now,
      updatedAt: now
    };

    const localThread = state.threads.find((candidate) => candidate.id === selectedThread.id);
    if (localThread) {
      localThread.jobIds.unshift(job.id);
      localThread.messages.push(message("user", request.goal, job.id));
      localThread.updatedAt = now;
      thread = localThread;
    } else {
      thread = { ...selectedThread, jobIds: [job.id, ...selectedThread.jobIds] };
    }
    state.jobs.unshift(job);
    state.selectedProjectId = project.id;
    state.selectedThreadId = thread.id;
    await this.stateStore.saveServiceMutation();
    void this.runWorker(job.id);
    return { job: structuredClone(job), thread: structuredClone(thread) };
  }

  async approveBatch(jobId: string): Promise<SlowJob> {
    const job = await this.getJob(jobId);
    if (job.status !== "paused" && job.status !== "worker-complete") {
      throw new Error("Job is not waiting for batch approval.");
    }
    await this.submitAudit(job.id);
    return this.getJob(jobId);
  }

  async retryJob(jobId: string): Promise<SlowJob> {
    const job = await this.getJob(jobId);
    if (job.status === "audit-pending" && job.batch?.batchId) {
      await this.pollBatch(job.id);
    } else if (job.auditVerdicts.at(-1) && !job.codexThreadId) {
      throw new Error("Cannot retry worker continuation without a Codex thread id.");
    } else {
      void this.runWorker(job.id);
    }
    return this.getJob(jobId);
  }

  async cancelJob(jobId: string): Promise<SlowJob> {
    const controller = this.controllers.get(jobId);
    controller?.abort();
    const job = await this.getJob(jobId);
    if (job.batch?.batchId && job.status === "audit-pending") {
      await this.batchAuditor.cancel(job.batch.batchId).catch(() => undefined);
    }
    job.status = "cancelled";
    job.updatedAt = new Date().toISOString();
    markCurrentStage(job, "cancelled", "Cancelled by user.");
    await this.persistJob(job);
    return job;
  }

  async pollBatch(jobId: string): Promise<SlowJob> {
    const job = await this.getJob(jobId);
    if (!job.batch?.batchId) {
      throw new Error("Job has no batch id to poll.");
    }
    const batch = await this.batchAuditor.poll(job.batch.batchId);
    job.batch = { ...job.batch, ...batch };
    job.updatedAt = new Date().toISOString();

    if (batch.status === "completed") {
      await this.completeAudit(job);
    } else if (["failed", "expired", "cancelled"].includes(batch.status ?? "")) {
      job.status = "failed";
      job.error = batch.error ?? `Batch ended with status ${batch.status}`;
      markStage(job, "audit", "failed", job.error);
      await this.persistJob(job);
    } else {
      await this.persistJob(job);
    }
    return job;
  }

  async pollPendingBatches(): Promise<void> {
    const state = await this.stateStore.getMutableStateForService();
    const pending = state.jobs.filter((job) => job.status === "audit-pending" && job.batch?.batchId);
    for (const job of pending) {
      await this.pollBatch(job.id).catch(async (error) => {
        job.error = String(error instanceof Error ? error.message : error);
        job.updatedAt = new Date().toISOString();
        await this.persistJob(job);
      });
    }
  }

  private async runWorker(jobId: string): Promise<void> {
    const job = await this.getJob(jobId);
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    try {
      job.status = job.worktreePath ? "resuming" : "preparing";
      job.updatedAt = new Date().toISOString();
      markStage(job, "prepare", "running", "Creating isolated workspace.");
      await this.persistJob(job);

      if (!job.worktreePath) {
        const workspace = await this.workspaceManager.createIsolatedWorkspace(job.sourcePath, job.id);
        job.worktreePath = workspace.path;
        job.artifacts.push(artifact("workspace", "Isolated workspace", workspace.path));
      }
      markStage(job, "prepare", "complete", `Workspace: ${job.worktreePath}`);
      markStage(job, "worker", "running", job.codexThreadId ? "Resuming xhigh worker." : "Starting xhigh worker.");
      job.status = "worker-running";
      await this.persistJob(job);

      const prompt = job.codexThreadId
        ? buildResumePrompt(job, job.auditVerdicts.at(-1)!)
        : buildInitialWorkerPrompt(job.goal, job.acceptanceCriteria);

      const result = await this.codexWorker.run({
        prompt,
        worktreePath: job.worktreePath,
        codexThreadId: job.codexThreadId,
        signal: controller.signal,
        onEvent: (event) => {
          this.appendCodexEvent(job, event);
        }
      });

      job.codexThreadId = result.codexThreadId ?? job.codexThreadId;
      job.workerFinalMessage = result.finalMessage;
      job.events.push(...result.events.filter((event) => !job.events.some((existing) => existing.id === event.id)));
      job.status = "worker-complete";
      job.updatedAt = new Date().toISOString();
      markStage(job, "worker", "complete", "xhigh worker finished.");
      await this.addAssistantMessage(job, result.finalMessage || "Codex worker finished without a final message.");
      await this.stateStore.refreshCodex().catch(() => undefined);

      await this.runVerificationAndMaybeAudit(job);
    } catch (error) {
      job.status = controller.signal.aborted ? "cancelled" : "failed";
      job.error = error instanceof Error ? error.message : String(error);
      job.updatedAt = new Date().toISOString();
      markCurrentStage(job, job.status === "cancelled" ? "cancelled" : "failed", job.error);
      await this.persistJob(job);
    } finally {
      this.controllers.delete(jobId);
    }
  }

  private async runVerificationAndMaybeAudit(job: SlowJob): Promise<void> {
    if (!job.worktreePath) throw new Error("Cannot verify without an isolated workspace.");
    job.status = "verifying";
    markStage(job, "verify", "running", "Running inferred local checks.");
    await this.persistJob(job);
    job.verificationResults = await this.verificationRunner.run(job.worktreePath);
    markStage(job, "verify", localChecksPassed(job.verificationResults) ? "complete" : "failed", "Local checks finished.");

    const state = await this.stateStore.getMutableStateForService();
    if (state.settings.requireApprovalBeforeBatch && job.auditVerdicts.length === 0) {
      job.status = "paused";
      markStage(job, "audit", "pending", "Ready for GPT-5.5 Batch audit approval.");
      await this.persistJob(job);
      return;
    }
    await this.submitAudit(job.id);
  }

  private async submitAudit(jobId: string): Promise<void> {
    const job = await this.getJob(jobId);
    if (!job.worktreePath) throw new Error("Cannot audit without an isolated workspace.");

    job.status = "audit-submitting";
    markStage(job, "audit", "running", "Packaging diff, logs, and verification results.");
    await this.persistJob(job);

    try {
      const state = await this.stateStore.getMutableStateForService();
      const diff = await this.workspaceManager.getDiff(job.sourcePath, job.worktreePath);
      job.artifacts.push(artifact("diff", "Current diff", undefined, diff.diff || diff.stat));
      const batch = await this.batchAuditor.submit({
        job,
        diff: diff.diff,
        diffStat: diff.stat,
        verificationResults: job.verificationResults,
        model: state.settings.auditorModel
      });
      job.batch = batch;
      job.status = "audit-pending";
      job.updatedAt = new Date().toISOString();
      job.artifacts.push(artifact("batch-input", "Batch audit input", batch.inputPath));
      markStage(job, "audit", "running", `Batch ${batch.batchId} submitted.`);
      await this.persistJob(job);
    } catch (error) {
      if (error instanceof MissingApiKeyError) {
        job.status = "paused";
        job.error = error.message;
        markStage(job, "audit", "pending", "Configure an OpenAI API key before submitting the Pro audit.");
      } else {
        job.status = "failed";
        job.error = error instanceof Error ? error.message : String(error);
        markStage(job, "audit", "failed", job.error);
      }
      job.updatedAt = new Date().toISOString();
      await this.persistJob(job);
    }
  }

  private async completeAudit(job: SlowJob): Promise<void> {
    const result = await this.batchAuditor.retrieveVerdict(job.id, job.batch!);
    const verdict = result.verdict;
    job.auditVerdicts.push(verdict);
    job.artifacts.push(artifact("batch-output", "Batch audit output", result.outputPath, JSON.stringify(verdict, null, 2)));
    job.batch = { ...job.batch, outputPath: result.outputPath, status: "completed", completedAt: new Date().toISOString() };
    markStage(job, "audit", "complete", verdict.complete ? "Pro audit marked complete." : "Pro audit requested another xhigh pass.");

    if (isCompleteVerdict(verdict, localChecksPassed(job.verificationResults))) {
      job.status = "completed";
      job.finalSummary = verdict.risk_summary;
      markStage(job, "done", "complete", "Goal accepted by Pro audit.");
      await this.addAssistantMessage(job, `Completed after ${job.iteration} iteration(s).\n\n${verdict.risk_summary}`);
      await this.persistJob(job);
      return;
    }

    if (job.iteration >= job.maxIterations) {
      job.status = "paused";
      job.error = `Paused after reaching max iterations (${job.maxIterations}).`;
      markStage(job, "done", "failed", job.error);
      await this.persistJob(job);
      return;
    }

    job.iteration += 1;
    job.status = "queued";
    resetLoopStages(job);
    await this.persistJob(job);
    void this.runWorker(job.id);
  }

  private appendCodexEvent(job: SlowJob, event: CodexEvent): void {
    job.events.push(event);
    job.updatedAt = new Date().toISOString();
    void this.persistJob(job);
  }

  private async addAssistantMessage(job: SlowJob, content: string): Promise<void> {
    const state = await this.stateStore.getMutableStateForService();
    const thread = state.threads.find((candidate) => candidate.id === job.threadId);
    if (!thread) return;
    thread.messages.push(message("assistant", content, job.id));
    thread.updatedAt = new Date().toISOString();
    await this.stateStore.updateThread(thread);
  }

  private async getJob(jobId: string): Promise<SlowJob> {
    const state = await this.stateStore.getMutableStateForService();
    const job = state.jobs.find((candidate) => candidate.id === jobId);
    if (!job) {
      throw new Error(`Job ${jobId} was not found.`);
    }
    return job;
  }

  private async persistJob(job: SlowJob): Promise<void> {
    job.updatedAt = new Date().toISOString();
    await this.stateStore.updateJob(job);
  }
}

function createStages(): SlowJobStage[] {
  return [
    { id: "prepare", label: "isolate workspace", status: "pending" },
    { id: "worker", label: "xhigh worker pass", status: "pending" },
    { id: "verify", label: "local verification", status: "pending" },
    { id: "audit", label: "GPT-5.5 batch audit", status: "pending" },
    { id: "done", label: "completion verdict", status: "pending" }
  ];
}

function resetLoopStages(job: SlowJob): void {
  for (const stage of job.stages) {
    if (["worker", "verify", "audit", "done"].includes(stage.id)) {
      stage.status = "pending";
      stage.detail = undefined;
      stage.startedAt = undefined;
      stage.completedAt = undefined;
    }
  }
}

function markStage(job: SlowJob, id: string, status: SlowJobStage["status"], detail?: string): void {
  const stage = job.stages.find((candidate) => candidate.id === id);
  if (!stage) return;
  stage.status = status;
  stage.detail = detail;
  if (status === "running" && !stage.startedAt) stage.startedAt = new Date().toISOString();
  if (["complete", "failed", "cancelled"].includes(status)) stage.completedAt = new Date().toISOString();
}

function markCurrentStage(job: SlowJob, status: SlowJobStage["status"], detail?: string): void {
  const stage = job.stages.find((candidate) => candidate.status === "running") ?? job.stages.find((candidate) => candidate.status === "pending");
  if (stage) markStage(job, stage.id, status, detail);
}

function message(role: Message["role"], content: string, linkedJobId?: string): Message {
  return {
    id: randomUUID(),
    role,
    content,
    linkedJobId,
    createdAt: new Date().toISOString()
  };
}

function artifact(type: Artifact["type"], label: string, artifactPath?: string, contentPreview?: string): Artifact {
  return {
    id: randomUUID(),
    type,
    label,
    path: artifactPath,
    contentPreview: contentPreview ? contentPreview.slice(0, 2000) : undefined,
    createdAt: new Date().toISOString()
  };
}

function summarizeGoal(goal: string): string {
  const cleaned = goal.replace(/^\/slow\s*/i, "").trim();
  return cleaned.length > 48 ? `${cleaned.slice(0, 45)}...` : cleaned || "/slow job";
}

async function ensureProjectPathExists(projectPath: string): Promise<void> {
  try {
    await access(projectPath);
  } catch {
    throw new Error(`Project path is missing: ${projectPath}`);
  }
}
