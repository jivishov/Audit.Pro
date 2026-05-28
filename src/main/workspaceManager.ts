import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { gitCommand, runCommand } from "./processUtils";

export interface IsolatedWorkspace {
  path: string;
  mode: "git-worktree" | "snapshot";
  basePath: string;
}

const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "release",
  "coverage",
  ".cache",
  ".next",
  "out",
  "target"
]);

export class WorkspaceManager {
  private jobsRoot: string;

  constructor(userDataPath: string) {
    this.jobsRoot = path.join(userDataPath, "jobs");
  }

  async createIsolatedWorkspace(sourcePath: string, jobId: string): Promise<IsolatedWorkspace> {
    const jobRoot = path.join(this.jobsRoot, jobId);
    const worktreePath = path.join(jobRoot, "worktree");
    await rm(jobRoot, { force: true, recursive: true });
    await mkdir(jobRoot, { recursive: true });

    const gitInfo = await this.getCleanGitInfo(sourcePath);
    if (gitInfo) {
      await runCommand(gitCommand(), ["worktree", "add", "--detach", worktreePath, "HEAD"], {
        cwd: gitInfo.root,
        timeoutMs: 120_000
      });
      return { path: worktreePath, mode: "git-worktree", basePath: gitInfo.root };
    }

    await cp(sourcePath, worktreePath, {
      recursive: true,
      filter: (from) => shouldCopy(from, sourcePath)
    });
    return { path: worktreePath, mode: "snapshot", basePath: sourcePath };
  }

  async getDiff(sourcePath: string, worktreePath: string): Promise<{ stat: string; diff: string }> {
    const isGit = await exists(path.join(worktreePath, ".git"));
    if (isGit) {
      const statResult = await runCommand(gitCommand(), ["diff", "--stat"], {
        cwd: worktreePath,
        timeoutMs: 60_000,
        allowExitCodes: [0]
      });
      const diffResult = await runCommand(gitCommand(), ["diff", "--no-ext-diff", "--", "."], {
        cwd: worktreePath,
        timeoutMs: 120_000,
        allowExitCodes: [0]
      });
      return {
        stat: truncate(statResult.stdout, 10_000),
        diff: truncate(diffResult.stdout, 80_000)
      };
    }

    const statResult = await runNoIndexDiff(["--stat", sourcePath, worktreePath], sourcePath);
    const diffResult = await runNoIndexDiff(["--no-ext-diff", sourcePath, worktreePath], sourcePath);
    return {
      stat: truncate(statResult.stdout, 10_000),
      diff: truncate(diffResult.stdout, 80_000)
    };
  }

  async readPackageJson(worktreePath: string): Promise<Record<string, unknown> | null> {
    try {
      return JSON.parse(await readFile(path.join(worktreePath, "package.json"), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private async getCleanGitInfo(sourcePath: string): Promise<{ root: string } | null> {
    try {
      const rootResult = await runCommand(gitCommand(), ["rev-parse", "--show-toplevel"], {
        cwd: sourcePath,
        timeoutMs: 20_000
      });
      const root = rootResult.stdout.trim();
      await runCommand(gitCommand(), ["rev-parse", "--verify", "HEAD"], {
        cwd: root,
        timeoutMs: 20_000
      });
      const statusResult = await runCommand(gitCommand(), ["status", "--porcelain"], {
        cwd: root,
        timeoutMs: 20_000
      });
      if (statusResult.stdout.trim()) {
        return null;
      }
      return { root };
    } catch {
      return null;
    }
  }
}

async function runNoIndexDiff(args: string[], cwd: string) {
  try {
    return await runCommand(gitCommand(), ["diff", "--no-index", ...args], {
      cwd,
      timeoutMs: 120_000,
      allowExitCodes: [0, 1]
    });
  } catch {
    return { stdout: "", stderr: "", exitCode: 0, durationMs: 0, command: "git diff --no-index" };
  }
}

function shouldCopy(from: string, root: string): boolean {
  const relative = path.relative(root, from);
  if (!relative) return true;
  return !relative.split(path.sep).some((part) => EXCLUDED_DIRS.has(part));
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}\n\n[truncated]` : value;
}
