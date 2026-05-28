import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  AppSettings,
  AuditState,
  AuditThread,
  Project,
  SlowJob
} from "../shared/types";
import { CodexDbReader, type CodexMirrorSnapshot } from "./codexDbReader";

const DEFAULT_SETTINGS: AppSettings = {
  auditorModel: "gpt-5.5",
  maxIterations: 5,
  requireApprovalBeforeBatch: true,
  hasOpenAiApiKey: false,
  theme: "dark"
};

export class StateStore extends EventEmitter {
  private statePath: string;
  private state: AuditState | null = null;
  private codexMirror: CodexMirrorSnapshot | null = null;

  constructor(
    userDataPath: string,
    private seedProjectPath: string,
    private codexReader: CodexMirrorReader = new CodexDbReader()
  ) {
    super();
    this.statePath = path.join(userDataPath, "state", "audit-state.json");
  }

  async load(): Promise<AuditState> {
    await this.loadMutable();
    await this.refreshCodexMirror();
    return this.composeState();
  }

  async replace(state: AuditState): Promise<AuditState> {
    this.state = toLocalState(state);
    await this.save();
    return this.emitAndReturnState();
  }

  async mutate(mutator: (state: AuditState) => void | Promise<void>): Promise<AuditState> {
    const state = await this.loadMutable();
    await mutator(state);
    sortLocalState(state);
    await this.save();
    return this.emitAndReturnState();
  }

  async select(selection: { projectId?: string; threadId?: string }): Promise<AuditState> {
    const displayState = await this.getDisplayStateForService();
    return this.mutate((state) => {
      if (selection.projectId) {
        state.selectedProjectId = selection.projectId;
        const firstThread = displayState.threads.find((thread) => thread.projectId === selection.projectId);
        state.selectedThreadId = firstThread?.id;
      }
      if (selection.threadId) {
        state.selectedThreadId = selection.threadId;
        const thread = displayState.threads.find((candidate) => candidate.id === selection.threadId);
        if (thread) state.selectedProjectId = thread.projectId;
      }
    });
  }

  async refreshCodex(): Promise<AuditState> {
    await this.loadMutable();
    await this.refreshCodexMirror();
    return this.emitAndReturnState();
  }

  async getMutableStateForService(): Promise<AuditState> {
    return this.loadMutable();
  }

  async getDisplayStateForService(): Promise<AuditState> {
    await this.loadMutable();
    if (!this.codexMirror) {
      await this.refreshCodexMirror();
    }
    return this.composeState();
  }

  async saveServiceMutation(): Promise<AuditState> {
    const state = await this.loadMutable();
    await this.save();
    return this.emitAndReturnState();
  }

  async updateJob(job: SlowJob): Promise<SlowJob> {
    const state = await this.loadMutable();
    const index = state.jobs.findIndex((candidate) => candidate.id === job.id);
    if (index >= 0) {
      state.jobs[index] = job;
    } else {
      state.jobs.unshift(job);
    }
    sortLocalState(state);
    await this.save();
    this.emit("job", structuredClone(job));
    await this.emitDisplayState();
    return structuredClone(job);
  }

  async updateThread(thread: AuditThread): Promise<AuditThread> {
    if (thread.source === "codex") {
      return structuredClone(thread);
    }
    const state = await this.loadMutable();
    const index = state.threads.findIndex((candidate) => candidate.id === thread.id);
    if (index >= 0) {
      state.threads[index] = thread;
    } else {
      state.threads.unshift(thread);
    }
    sortLocalState(state);
    await this.save();
    this.emit("thread", structuredClone(thread));
    await this.emitDisplayState();
    return structuredClone(thread);
  }

  async addProjectFromPath(projectPath: string): Promise<Project> {
    const now = new Date().toISOString();
    let project: Project | undefined;
    await this.mutate((state) => {
      project = state.projects.find((candidate) => samePath(candidate.path, projectPath));
      if (!project) {
        project = {
          id: randomUUID(),
          name: path.basename(projectPath) || projectPath,
          path: projectPath,
          status: "ready",
          updatedAt: now,
          threadIds: []
        };
        state.projects.push(project);
      }
      project.updatedAt = now;
      project.status = "ready";
      state.selectedProjectId = project.id;
    });
    return structuredClone(project!);
  }

  private async loadMutable(): Promise<AuditState> {
    if (!this.state) {
      try {
        const raw = await readFile(this.statePath, "utf8");
        this.state = toLocalState(JSON.parse(raw) as AuditState);
      } catch {
        this.state = createSeedState(this.seedProjectPath);
        await this.save();
      }
    }
    return this.state!;
  }

  private async save(): Promise<void> {
    if (!this.state) {
      return;
    }
    await mkdir(path.dirname(this.statePath), { recursive: true });
    await writeFile(this.statePath, JSON.stringify(toLocalState(this.state), null, 2), "utf8");
  }

  private async refreshCodexMirror(): Promise<void> {
    this.codexMirror = await this.codexReader.read().catch((error: unknown) => ({
      projects: [],
      threads: [],
      status: {
        dbPath: this.codexReader.dbPath,
        projectCount: 0,
        threadCount: 0,
        refreshedAt: new Date().toISOString(),
        errors: [error instanceof Error ? error.message : String(error)]
      }
    }));
  }

  private async composeState(): Promise<AuditState> {
    const local = await this.loadMutable();
    const mirror = this.codexMirror ?? emptyCodexMirror(this.codexReader.dbPath);
    const jobs = [...local.jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const jobIdsByThread = groupJobIdsByThread(jobs);
    const threads = [...local.threads, ...mirror.threads].map((thread) => {
      const derivedJobIds = jobIdsByThread.get(thread.id) ?? [];
      return {
        ...thread,
        messages: structuredClone(thread.messages),
        jobIds:
          thread.source === "codex"
            ? derivedJobIds
            : uniqueIds([...thread.jobIds, ...derivedJobIds])
      };
    });
    const projects = [...local.projects, ...mirror.projects].map((project) => ({ ...project, threadIds: [] as string[] }));
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    for (const thread of threads) {
      const project = projectsById.get(thread.projectId);
      if (!project) continue;
      project.threadIds.push(thread.id);
      if (thread.updatedAt > project.updatedAt) {
        project.updatedAt = thread.updatedAt;
      }
    }
    const sortedProjects = [...projectsById.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const sortedThreads = threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const selection = normalizeSelection(local, sortedProjects, sortedThreads);

    return structuredClone({
      projects: sortedProjects,
      threads: sortedThreads,
      jobs,
      selectedProjectId: selection.selectedProjectId,
      selectedThreadId: selection.selectedThreadId,
      settings: local.settings,
      codexMirror: mirror.status
    });
  }

  private async emitDisplayState(): Promise<void> {
    this.emit("state", await this.composeState());
  }

  private async emitAndReturnState(): Promise<AuditState> {
    const state = await this.composeState();
    this.emit("state", state);
    return state;
  }
}

export interface CodexMirrorReader {
  dbPath: string;
  read(): Promise<CodexMirrorSnapshot>;
}

export function createThread(projectId: string, title: string): AuditThread {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    projectId,
    title,
    messages: [],
    jobIds: [],
    updatedAt: now
  };
}

function createSeedState(seedProjectPath: string): AuditState {
  const now = new Date().toISOString();
  const projectId = randomUUID();
  const threadId = randomUUID();
  return {
    projects: [
      {
        id: projectId,
        name: path.basename(seedProjectPath) || "Audit.Pro",
        path: seedProjectPath,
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
            id: randomUUID(),
            role: "system",
            content:
              "Audit.Pro runs Codex CLI xhigh workers locally, packages their output, and submits GPT-5.5 batch audits before continuing the same Codex thread.",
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
    settings: DEFAULT_SETTINGS
  };
}

function normalizeState(state: AuditState): AuditState {
  return {
    projects: state.projects ?? [],
    threads: state.threads ?? [],
    jobs: state.jobs ?? [],
    selectedProjectId: state.selectedProjectId,
    selectedThreadId: state.selectedThreadId,
    settings: { ...DEFAULT_SETTINGS, ...(state.settings ?? {}) }
  };
}

function toLocalState(state: AuditState): AuditState {
  const normalized = normalizeState(state);
  return {
    projects: normalized.projects.filter((project) => project.source !== "codex").map((project) => ({ ...project, source: project.source ?? "audit-pro" })),
    threads: normalized.threads
      .filter((thread) => thread.source !== "codex")
      .map((thread) => ({
        ...thread,
        source: thread.source ?? "audit-pro",
        codexThreadId: thread.codexThreadId,
        rolloutPath: thread.rolloutPath
      })),
    jobs: normalized.jobs,
    selectedProjectId: normalized.selectedProjectId,
    selectedThreadId: normalized.selectedThreadId,
    settings: normalized.settings
  };
}

function sortLocalState(state: AuditState): void {
  state.projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  state.threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  state.jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function emptyCodexMirror(dbPath: string): CodexMirrorSnapshot {
  return {
    projects: [],
    threads: [],
    status: {
      dbPath,
      projectCount: 0,
      threadCount: 0,
      errors: []
    }
  };
}

function groupJobIdsByThread(jobs: SlowJob[]): Map<string, string[]> {
  const byThread = new Map<string, string[]>();
  for (const job of jobs) {
    const ids = byThread.get(job.threadId) ?? [];
    ids.push(job.id);
    byThread.set(job.threadId, ids);
  }
  return byThread;
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)];
}

function normalizeSelection(
  local: AuditState,
  projects: Project[],
  threads: AuditThread[]
): { selectedProjectId?: string; selectedThreadId?: string } {
  const selectedThread = threads.find((thread) => thread.id === local.selectedThreadId);
  if (selectedThread) {
    return { selectedProjectId: selectedThread.projectId, selectedThreadId: selectedThread.id };
  }

  const selectedProject = projects.find((project) => project.id === local.selectedProjectId) ?? projects[0];
  const firstThread = selectedProject ? threads.find((thread) => thread.projectId === selectedProject.id) : undefined;
  return {
    selectedProjectId: selectedProject?.id,
    selectedThreadId: firstThread?.id
  };
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLocaleLowerCase() === path.resolve(b).toLocaleLowerCase();
}
