import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { VerificationResult } from "../shared/types";
import { npmCommand, runCommand } from "./processUtils";
import { WorkspaceManager } from "./workspaceManager";

export class VerificationRunner {
  constructor(private workspaceManager: WorkspaceManager) {}

  async run(worktreePath: string): Promise<VerificationResult[]> {
    const packageJson = await this.workspaceManager.readPackageJson(worktreePath);
    if (!packageJson) {
      return [skipped("No package.json found; no default local checks were inferred.")];
    }
    const scripts = packageJson.scripts && typeof packageJson.scripts === "object" ? packageJson.scripts : {};
    const commands = ["typecheck", "lint", "test", "build"].filter((script) => script in scripts);
    if (commands.length === 0) {
      return [skipped("package.json has no typecheck, lint, test, or build scripts.")];
    }
    if (!(await exists(`${worktreePath}/node_modules`))) {
      return [skipped("node_modules is missing in the isolated workspace; install was not run automatically.")];
    }

    const results: VerificationResult[] = [];
    for (const script of commands) {
      const startedAt = new Date().toISOString();
      try {
        const result = await runCommand(npmCommand(), ["run", script, "--if-present"], {
          cwd: worktreePath,
          timeoutMs: script === "test" ? 180_000 : 120_000,
          allowExitCodes: [0]
        });
        results.push({
          id: randomUUID(),
          command: result.command,
          status: "passed",
          output: truncate(`${result.stdout}\n${result.stderr}`.trim(), 12_000),
          startedAt,
          completedAt: new Date().toISOString()
        });
      } catch (error) {
        const maybeResult = error && typeof error === "object" && "result" in error ? (error as { result: { command: string; stdout: string; stderr: string } }).result : null;
        results.push({
          id: randomUUID(),
          command: maybeResult?.command ?? `npm run ${script}`,
          status: "failed",
          output: truncate(`${maybeResult?.stdout ?? ""}\n${maybeResult?.stderr ?? String(error)}`.trim(), 12_000),
          startedAt,
          completedAt: new Date().toISOString()
        });
      }
    }
    return results;
  }
}

export function localChecksPassed(results: VerificationResult[]): boolean {
  return results.every((result) => result.status !== "failed");
}

function skipped(output: string): VerificationResult {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    command: "local verification",
    status: "skipped",
    output,
    startedAt: now,
    completedAt: now
  };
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
