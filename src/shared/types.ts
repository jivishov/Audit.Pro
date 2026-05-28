export type MessageRole = "user" | "assistant" | "system" | "auditor";

export type ProjectStatus = "ready" | "missing" | "busy";

export type JobStatus =
  | "queued"
  | "preparing"
  | "worker-running"
  | "worker-complete"
  | "verifying"
  | "audit-submitting"
  | "audit-pending"
  | "audit-complete"
  | "resuming"
  | "completed"
  | "paused"
  | "failed"
  | "cancelled";

export type StageStatus = "pending" | "running" | "complete" | "failed" | "cancelled";

export type AcceptanceStatus = "pass" | "fail" | "unknown";

export type ThemeMode = "dark" | "light";
export type DataSource = "audit-pro" | "codex";

export interface Project {
  id: string;
  name: string;
  path: string;
  status: ProjectStatus;
  updatedAt: string;
  threadIds: string[];
  source?: DataSource;
}

export interface AuditThread {
  id: string;
  projectId: string;
  title: string;
  messages: Message[];
  jobIds: string[];
  updatedAt: string;
  source?: DataSource;
  codexThreadId?: string;
  rolloutPath?: string;
}

export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: string;
  linkedJobId?: string;
}

export interface SlowJobStage {
  id: string;
  label: string;
  status: StageStatus;
  detail?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface VerificationResult {
  id: string;
  command: string;
  status: "passed" | "failed" | "skipped";
  output: string;
  startedAt: string;
  completedAt: string;
}

export interface Artifact {
  id: string;
  type: "diff" | "log" | "batch-input" | "batch-output" | "workspace" | "summary";
  label: string;
  path?: string;
  contentPreview?: string;
  createdAt: string;
}

export interface AuditVerdict {
  complete: boolean;
  blocking_issues: string[];
  acceptance_results: Array<{
    criterion: string;
    status: AcceptanceStatus;
    evidence: string;
  }>;
  required_local_checks: string[];
  next_prompt_for_xhigh: string;
  risk_summary: string;
}

export interface BatchInfo {
  batchId?: string;
  inputFileId?: string;
  outputFileId?: string;
  inputPath?: string;
  outputPath?: string;
  status?: string;
  submittedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface CodexEvent {
  id: string;
  type: string;
  label: string;
  detail?: string;
  raw?: unknown;
  createdAt: string;
}

export interface SlowJob {
  id: string;
  projectId: string;
  threadId: string;
  goal: string;
  acceptanceCriteria: string[];
  status: JobStatus;
  iteration: number;
  maxIterations: number;
  sourcePath: string;
  worktreePath?: string;
  codexThreadId?: string;
  workerFinalMessage?: string;
  finalSummary?: string;
  stages: SlowJobStage[];
  events: CodexEvent[];
  artifacts: Artifact[];
  verificationResults: VerificationResult[];
  auditVerdicts: AuditVerdict[];
  batch?: BatchInfo;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppSettings {
  auditorModel: string;
  maxIterations: number;
  requireApprovalBeforeBatch: boolean;
  hasOpenAiApiKey: boolean;
  theme: ThemeMode;
}

export interface AuditState {
  projects: Project[];
  threads: AuditThread[];
  jobs: SlowJob[];
  selectedProjectId?: string;
  selectedThreadId?: string;
  settings: AppSettings;
  codexMirror?: CodexMirrorStatus;
}

export interface CodexMirrorStatus {
  dbPath: string;
  projectCount: number;
  threadCount: number;
  refreshedAt?: string;
  errors: string[];
}

export interface StartJobRequest {
  projectId: string;
  threadId?: string;
  goal: string;
  maxIterations?: number;
}

export interface StartJobResponse {
  job: SlowJob;
  thread: AuditThread;
}

export interface RuntimeDetection {
  codexFound: boolean;
  codexVersion?: string;
  codexLoginStatus?: string;
  openAiApiKeyConfigured: boolean;
  errors: string[];
}

export type RendererEvent =
  | { type: "state"; state: AuditState }
  | { type: "job"; job: SlowJob }
  | { type: "thread"; thread: AuditThread }
  | { type: "runtime"; detection: RuntimeDetection };

export interface ApiKeyStatus {
  configured: boolean;
}

export interface SelectFolderResponse {
  canceled: boolean;
  project?: Project;
}
