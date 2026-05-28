import { spawn } from "node:child_process";

export interface CommandResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export async function runCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeoutMs?: number;
    allowExitCodes?: number[];
  }
): Promise<CommandResult> {
  const started = Date.now();
  const child = spawn(command, args, {
    cwd: options.cwd,
    windowsHide: true,
    env: process.env
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  let timeout: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    if (!options.timeoutMs) return;
    timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} ${args.join(" ")} timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs);
  });

  const resultPromise = new Promise<CommandResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => {
      const result: CommandResult = {
        command: [command, ...args].join(" "),
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - started
      };
      if (exitCode === 0 || options.allowExitCodes?.includes(exitCode ?? -1)) {
        resolve(result);
      } else {
        const message = stderr.trim() || stdout.trim() || `${result.command} exited with ${exitCode}`;
        reject(Object.assign(new Error(message), { result }));
      }
    });
  });

  try {
    return await Promise.race([resultPromise, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export function npmCommand(): string {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

export function gitCommand(): string {
  return process.platform === "win32" ? "git.exe" : "git";
}
