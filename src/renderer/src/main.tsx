import React from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronRight,
  Circle,
  Clock3,
  Code2,
  Folder,
  KeyRound,
  Layers3,
  Maximize2,
  Moon,
  Minus,
  Pause,
  Play,
  RefreshCw,
  Send,
  Settings2,
  Square,
  Sun,
  TerminalSquare,
  X
} from "lucide-react";
import type {
  AuditState,
  AuditThread,
  JobStatus,
  Project,
  RuntimeDetection,
  SlowJob,
  SlowJobStage
} from "../../shared/types";
import type { AuditProApi } from "../../preload";
import { installDevBridge } from "./devBridge";
import "./styles.css";

if (import.meta.env.DEV) {
  installDevBridge();
}

const STATUS_LABELS: Record<JobStatus, string> = {
  queued: "Queued",
  preparing: "Preparing",
  "worker-running": "xhigh running",
  "worker-complete": "Worker done",
  verifying: "Verifying",
  "audit-submitting": "Submitting audit",
  "audit-pending": "Batch pending",
  "audit-complete": "Audit done",
  resuming: "Resuming",
  completed: "Complete",
  paused: "Paused",
  failed: "Failed",
  cancelled: "Cancelled"
};

function App({ api }: { api: AuditProApi }): React.JSX.Element {
  const [state, setState] = React.useState<AuditState | null>(null);
  const [runtime, setRuntime] = React.useState<RuntimeDetection | null>(null);
  const [prompt, setPrompt] = React.useState("/slow ");
  const [apiKey, setApiKey] = React.useState("");
  const [busyAction, setBusyAction] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!state) return;
    document.documentElement.dataset.theme = state.settings.theme;
  }, [state?.settings.theme]);

  React.useEffect(() => {
    void api.state.load().then(setState);
    void api.runtime.detect().then(setRuntime);
    return api.events.subscribe((event) => {
      if (event.type === "state") setState(event.state);
      if (event.type === "runtime") setRuntime(event.detection);
      if (event.type === "job") {
        setState((current) => {
          if (!current) return current;
          return { ...current, jobs: replaceById(current.jobs, event.job) };
        });
      }
      if (event.type === "thread") {
        setState((current) => {
          if (!current) return current;
          return { ...current, threads: replaceById(current.threads, event.thread) };
        });
      }
    });
  }, [api]);

  const selectedProject = state?.projects.find((project) => project.id === state.selectedProjectId) ?? state?.projects[0];
  const selectedThread =
    state?.threads.find((thread) => thread.id === state.selectedThreadId) ??
    state?.threads.find((thread) => thread.projectId === selectedProject?.id);
  const selectedJob =
    selectedThread?.jobIds
      .map((id) => state?.jobs.find((job) => job.id === id))
      .find(Boolean) ??
    state?.jobs.find((job) => job.projectId === selectedProject?.id);

  async function runAction<T>(name: string, action: () => Promise<T>): Promise<T | undefined> {
    setBusyAction(name);
    try {
      return await action();
    } finally {
      setBusyAction(null);
    }
  }

  async function startJob(): Promise<void> {
    if (!state || !selectedProject || !prompt.trim()) return;
    const goal = prompt.trim();
    await runAction("start", async () => {
      const response = await api.job.start({
        projectId: selectedProject.id,
        threadId: selectedThread?.id,
        goal,
        maxIterations: state.settings.maxIterations
      });
      setPrompt("/slow ");
      setState((current) =>
        current
          ? {
              ...current,
              jobs: replaceById(current.jobs, response.job),
              threads: replaceById(current.threads, response.thread),
              selectedThreadId: response.thread.id
            }
          : current
      );
    });
  }

  async function saveApiKey(): Promise<void> {
    if (!apiKey.trim()) return;
    await runAction("key", async () => {
      await api.security.setOpenAiApiKey(apiKey);
      setApiKey("");
      const loaded = await api.state.load();
      setState(loaded);
    });
  }

  async function selectFolder(): Promise<void> {
    await runAction("folder", async () => {
      const result = await api.project.selectFolder();
      if (!result.canceled) {
        setState(await api.state.load());
      }
    });
  }

  async function refreshCodex(): Promise<void> {
    await runAction("codex-refresh", async () => {
      setState(await api.state.refreshCodex());
    });
  }

  async function updateMaxIterations(value: number): Promise<void> {
    setState(await api.state.updateSettings({ maxIterations: value }));
  }

  async function updateBatchApproval(value: boolean): Promise<void> {
    setState(await api.state.updateSettings({ requireApprovalBeforeBatch: value }));
  }

  async function updateTheme(): Promise<void> {
    if (!state) return;
    const theme = state.settings.theme === "dark" ? "light" : "dark";
    setState(await api.state.updateSettings({ theme }));
  }

  if (!state) {
    return <div className="boot">Audit.Pro</div>;
  }

  return (
    <div className="app-shell">
      <Titlebar api={api} />
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-name">Audit.Pro</div>
            <div className="brand-subtitle">local xhigh loop</div>
          </div>
        </div>
        <div className="sidebar-section-header">
          <span>Projects</span>
          <div className="header-actions">
            <button className="icon-button" onClick={refreshCodex} disabled={busyAction === "codex-refresh"} title="Refresh Codex chats">
              <RefreshCw size={15} />
            </button>
            <button className="icon-button" onClick={selectFolder} disabled={busyAction === "folder"} title="Add project">
              <Folder size={15} />
            </button>
          </div>
        </div>
        <ProjectList
          projects={state.projects}
          selectedProjectId={selectedProject?.id}
          onSelect={(projectId) => void api.state.select({ projectId }).then(setState)}
        />
        <div className="sidebar-section-header threads-label">
          <span>Threads</span>
        </div>
        <ThreadList
          threads={state.threads.filter((thread) => thread.projectId === selectedProject?.id)}
          selectedThreadId={selectedThread?.id}
          jobs={state.jobs}
          onSelect={(threadId) => void api.state.select({ threadId }).then(setState)}
        />
      </aside>

      <main className="workspace">
        <header className="workspace-header">
          <div>
            <div className="project-title">{selectedProject?.name ?? "No project"}</div>
            <div className="project-path">{selectedProject?.path ?? ""}</div>
          </div>
          <div className="runtime-strip">
            <StatusPill good={Boolean(runtime?.codexFound)} label={runtime?.codexVersion ?? "Codex missing"} />
            <StatusPill good={state.settings.hasOpenAiApiKey} label={state.settings.hasOpenAiApiKey ? "API key set" : "API key needed"} />
            <StatusPill
              good={(state.codexMirror?.errors.length ?? 0) === 0}
              label={
                state.codexMirror?.errors.length
                  ? "Codex DB warning"
                  : `${state.codexMirror?.threadCount ?? 0} Codex chats`
              }
            />
            <StatusPill good={runtime?.codexLoginStatus?.includes("Logged in") ?? false} label={runtime?.codexLoginStatus ?? "Login unknown"} />
            <ThemeSwitch theme={state.settings.theme} onToggle={updateTheme} compact />
          </div>
        </header>

        <section className="transcript">
          <div className="thread-heading">
            <div>
              <div className="thread-title">{selectedThread?.title ?? "No thread selected"}</div>
              <div className="thread-meta">{selectedJob ? `${STATUS_LABELS[selectedJob.status]} - iteration ${selectedJob.iteration}/${selectedJob.maxIterations}` : "Ready"}</div>
            </div>
            {selectedJob ? <JobStatusBadge job={selectedJob} /> : null}
          </div>
          <div className="message-list">
            {selectedThread?.messages.map((message) => (
              <article className={`message ${message.role}`} key={message.id}>
                <div className="message-avatar">{message.role === "user" ? "U" : message.role === "auditor" ? "P" : "A"}</div>
                <div className="message-body">
                  <div className="message-role">{message.role}</div>
                  <div className="message-content">{message.content}</div>
                </div>
              </article>
            ))}
            {selectedJob ? <JobTimeline job={selectedJob} /> : <EmptyState />}
          </div>
          <Composer
            value={prompt}
            onChange={setPrompt}
            onSubmit={startJob}
            disabled={!selectedProject || busyAction === "start"}
          />
        </section>
      </main>

      <aside className="inspector">
        <Inspector
          state={state}
          selectedJob={selectedJob}
          apiKey={apiKey}
          setApiKey={setApiKey}
          saveApiKey={saveApiKey}
          api={api}
          busyAction={busyAction}
          updateMaxIterations={updateMaxIterations}
          updateBatchApproval={updateBatchApproval}
          updateTheme={updateTheme}
        />
      </aside>
    </div>
  );
}

function Titlebar({ api }: { api: AuditProApi }): React.JSX.Element {
  return (
    <div className="titlebar">
      <div className="titlebar-drag" />
      <button onClick={() => void api.nativeWindow.minimize()} className="window-control" title="Minimize">
        <Minus size={14} />
      </button>
      <button onClick={() => void api.nativeWindow.toggleMaximize()} className="window-control" title="Maximize">
        <Maximize2 size={13} />
      </button>
      <button onClick={() => void api.nativeWindow.close()} className="window-control close" title="Close">
        <X size={14} />
      </button>
    </div>
  );
}

function ProjectList({
  projects,
  selectedProjectId,
  onSelect
}: {
  projects: Project[];
  selectedProjectId?: string;
  onSelect: (projectId: string) => void;
}): React.JSX.Element {
  return (
    <div className="project-list">
      {projects.map((project) => (
        <button className={`project-row ${project.id === selectedProjectId ? "selected" : ""}`} key={project.id} onClick={() => onSelect(project.id)}>
          <Folder size={15} />
          <span>{project.name}</span>
          <span className="row-dot" />
        </button>
      ))}
    </div>
  );
}

function ThreadList({
  threads,
  selectedThreadId,
  jobs,
  onSelect
}: {
  threads: AuditThread[];
  selectedThreadId?: string;
  jobs: SlowJob[];
  onSelect: (threadId: string) => void;
}): React.JSX.Element {
  return (
    <div className="thread-list">
      {threads.map((thread) => {
        const job = thread.jobIds.map((id) => jobs.find((candidate) => candidate.id === id)).find(Boolean);
        return (
          <button className={`thread-row ${thread.id === selectedThreadId ? "selected" : ""}`} key={thread.id} onClick={() => onSelect(thread.id)}>
            <Code2 size={15} />
            <span className="thread-row-title">{thread.title}</span>
            {job ? <span className={`mini-status ${job.status}`}>{STATUS_LABELS[job.status]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function StatusPill({ good, label }: { good: boolean; label: string }): React.JSX.Element {
  return (
    <div className={`status-pill ${good ? "good" : "warn"}`}>
      <span />
      {label}
    </div>
  );
}

function ThemeSwitch({
  theme,
  onToggle,
  compact = false
}: {
  theme: "dark" | "light";
  onToggle: () => Promise<void>;
  compact?: boolean;
}): React.JSX.Element {
  const isLight = theme === "light";
  const Icon = isLight ? Sun : Moon;
  return (
    <button className={`theme-switch ${compact ? "compact" : ""}`} onClick={() => void onToggle()} title="Switch theme">
      <Icon size={15} />
      <span>{isLight ? "Light" : "Dark"}</span>
    </button>
  );
}

function JobStatusBadge({ job }: { job: SlowJob }): React.JSX.Element {
  const icon = job.status === "completed" ? <Check size={15} /> : job.status === "failed" ? <AlertTriangle size={15} /> : <Activity size={15} />;
  return (
    <div className={`job-badge ${job.status}`}>
      {icon}
      {STATUS_LABELS[job.status]}
    </div>
  );
}

function JobTimeline({ job }: { job: SlowJob }): React.JSX.Element {
  return (
    <section className="timeline-block">
      <div className="timeline-header">
        <div>
          <div className="timeline-title">/slow execution</div>
          <div className="timeline-subtitle">iteration {job.iteration} of {job.maxIterations}</div>
        </div>
        <div className="thread-id">{job.codexThreadId ?? "pending thread id"}</div>
      </div>
      <div className="stage-list">
        {job.stages.map((stage) => (
          <StageRow stage={stage} key={stage.id} />
        ))}
      </div>
      {job.error ? <div className="inline-error">{job.error}</div> : null}
      <div className="event-log">
        {job.events.slice(-8).map((event) => (
          <div className="event-row" key={event.id}>
            <TerminalSquare size={14} />
            <span>{event.label}</span>
            <em>{event.detail}</em>
          </div>
        ))}
      </div>
    </section>
  );
}

function StageRow({ stage }: { stage: SlowJobStage }): React.JSX.Element {
  const Icon = stage.status === "complete" ? Check : stage.status === "running" ? RefreshCw : stage.status === "failed" ? AlertTriangle : Circle;
  return (
    <div className={`stage-row ${stage.status}`}>
      <div className="stage-icon">
        <Icon size={15} />
      </div>
      <div>
        <div className="stage-label">{stage.label}</div>
        <div className="stage-detail">{stage.detail ?? "waiting"}</div>
      </div>
    </div>
  );
}

function Composer({
  value,
  onChange,
  onSubmit,
  disabled
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled: boolean;
}): React.JSX.Element {
  return (
    <div className="composer">
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="/slow implement the goal and keep looping through Pro audit"
        rows={3}
      />
      <button className="send-button" disabled={disabled || !value.trim()} onClick={() => void onSubmit()} title="Start /slow job">
        <Send size={17} />
      </button>
    </div>
  );
}

function Inspector({
  state,
  selectedJob,
  apiKey,
  setApiKey,
  saveApiKey,
  api,
  busyAction,
  updateMaxIterations,
  updateBatchApproval,
  updateTheme
}: {
  state: AuditState;
  selectedJob?: SlowJob;
  apiKey: string;
  setApiKey: (value: string) => void;
  saveApiKey: () => Promise<void>;
  api: AuditProApi;
  busyAction: string | null;
  updateMaxIterations: (value: number) => Promise<void>;
  updateBatchApproval: (value: boolean) => Promise<void>;
  updateTheme: () => Promise<void>;
}): React.JSX.Element {
  return (
    <div className="inspector-inner">
      <section className="panel">
        <div className="panel-title">
          <Layers3 size={16} />
          Queue
        </div>
        <div className="queue-list">
          {state.jobs.slice(0, 5).map((job) => (
            <div className={`queue-item ${selectedJob?.id === job.id ? "active" : ""}`} key={job.id}>
              <div className="queue-top">
                <span>{STATUS_LABELS[job.status]}</span>
                <em>{job.iteration}/{job.maxIterations}</em>
              </div>
              <div className="queue-goal">{job.goal.replace(/^\/slow\s*/i, "")}</div>
            </div>
          ))}
          {state.jobs.length === 0 ? <div className="empty-queue">No jobs yet</div> : null}
        </div>
      </section>

      <section className="panel">
        <div className="panel-title">
          <Settings2 size={16} />
          Runtime
        </div>
        <div className="panel-body settings-list">
          <div className="setting-row">
            <span className="setting-label">Max loops</span>
            <input
              className="setting-number"
              type="number"
              min={1}
              max={10}
              value={state.settings.maxIterations}
              onChange={(event) => void updateMaxIterations(Number(event.target.value))}
            />
          </div>
          <label className="setting-row toggle-row">
            <span className="setting-label">Approve first batch</span>
            <input
              className="setting-checkbox"
              type="checkbox"
              checked={state.settings.requireApprovalBeforeBatch}
              onChange={(event) => void updateBatchApproval(event.target.checked)}
            />
          </label>
          <div className="setting-row">
            <span className="setting-label">Theme</span>
            <ThemeSwitch theme={state.settings.theme} onToggle={updateTheme} />
          </div>
          <div className="key-row">
            <KeyRound size={15} />
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={state.settings.hasOpenAiApiKey ? "API key configured" : "OpenAI API key"}
            />
            <button className="compact-button" onClick={() => void saveApiKey()} disabled={busyAction === "key" || !apiKey.trim()}>
              Save
            </button>
          </div>
        </div>
      </section>

      <section className="panel fill">
        <div className="panel-title">
          <Bot size={16} />
          Audit
        </div>
        {selectedJob ? <SelectedJobActions api={api} job={selectedJob} /> : <div className="panel-empty">Select a job</div>}
      </section>
    </div>
  );
}

function SelectedJobActions({ api, job }: { api: AuditProApi; job: SlowJob }): React.JSX.Element {
  const latestVerdict = job.auditVerdicts.at(-1);
  const waitingForApproval = job.status === "paused" && job.stages.some((stage) => stage.id === "audit" && stage.status === "pending");
  return (
    <div className="job-actions">
      <div className="batch-meta">
        <div><span>Codex</span><em>{job.codexThreadId ?? "not started"}</em></div>
        <div><span>Batch</span><em>{job.batch?.status ?? "not submitted"}</em></div>
      </div>
      <div className="action-row">
        {waitingForApproval ? (
          <button className="primary-action" onClick={() => void api.job.approveBatch(job.id)}>
            <Play size={15} />
            Submit Audit
          </button>
        ) : null}
        {job.status === "audit-pending" ? (
          <button className="secondary-action" onClick={() => void api.job.pollBatch(job.id)}>
            <RefreshCw size={15} />
            Poll
          </button>
        ) : null}
        {["worker-running", "audit-pending", "queued", "preparing", "resuming"].includes(job.status) ? (
          <button className="secondary-action danger" onClick={() => void api.job.cancel(job.id)}>
            <Square size={14} />
            Cancel
          </button>
        ) : null}
        {["failed", "paused"].includes(job.status) ? (
          <button className="secondary-action" onClick={() => void api.job.retry(job.id)}>
            <Pause size={15} />
            Retry
          </button>
        ) : null}
      </div>
      <div className="checks">
        {job.verificationResults.map((result) => (
          <div className={`check-row ${result.status}`} key={result.id}>
            <span>{result.status}</span>
            <em>{result.command}</em>
          </div>
        ))}
      </div>
      {latestVerdict ? (
        <div className="verdict">
          <div className="verdict-top">
            <span>{latestVerdict.complete ? "Complete" : "Needs work"}</span>
            <ChevronRight size={15} />
          </div>
          <p>{latestVerdict.risk_summary}</p>
          {latestVerdict.blocking_issues.map((issue) => (
            <div className="issue" key={issue}>{issue}</div>
          ))}
        </div>
      ) : null}
      <div className="artifact-list">
        {job.artifacts.map((artifact) => (
          <div className="artifact-row" key={artifact.id}>
            <span>{artifact.label}</span>
            <em>{artifact.path ?? artifact.type}</em>
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState(): React.JSX.Element {
  return (
    <div className="empty-state">
      <Clock3 size={20} />
      <span>Ready for /slow</span>
    </div>
  );
}

function BridgeError(): React.JSX.Element {
  return (
    <div className="boot bridge-error">
      <div>
        <strong>Native bridge failed to load.</strong>
        <span>Restart Audit.Pro after rebuilding, then check the preload log if this remains.</span>
      </div>
    </div>
  );
}

function replaceById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [item, ...items];
  const next = [...items];
  next[index] = item;
  return next;
}

const auditProApi = window.auditPro;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {auditProApi ? <App api={auditProApi} /> : <BridgeError />}
  </React.StrictMode>
);
