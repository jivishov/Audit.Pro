# Audit.Pro

Audit.Pro is a Windows desktop app for running a repeatable `/slow` audit loop over local projects. It wraps the Codex CLI for local xhigh worker passes, runs inferred local checks, submits structured OpenAI Batch audit passes, and resumes the same Codex thread until the audit verdict accepts the work or the configured loop limit is reached.

The app is built with Electron, Vite, React, TypeScript, and Vitest.

## What It Does

- Runs Codex CLI worker turns with `model_reasoning_effort="xhigh"`.
- Creates an isolated workspace for every job using a Git worktree when possible, or a filtered snapshot otherwise.
- Infers local verification from package scripts such as `typecheck`, `lint`, `test`, and `build`.
- Packages the worker diff, verification output, and frozen acceptance criteria into an OpenAI Batch request.
- Requires optional approval before the first batch audit submission.
- Parses structured audit verdicts and resumes the same Codex CLI thread when more work is required.
- Keeps generated work in the isolated job workspace for review instead of auto-applying it to the original project.
- Mirrors local Codex conversation metadata from the Codex state database when available.

## Repository Layout

```text
src/main/        Electron main process, orchestration, Codex CLI integration, state, workspaces, and batch audits
src/preload/     Secure IPC bridge exposed to the renderer
src/renderer/    React UI and development bridge
src/shared/      Shared TypeScript types and audit verdict schema
tests/           Vitest tests for core services
```

Generated folders such as `node_modules/`, `out/`, and `release/` are intentionally ignored and should not be committed.

## Prerequisites

- Windows 10 or later for the packaged NSIS installer target.
- Node.js 22 or later.
- npm 11 or later.
- Git, available on `PATH`.
- Codex CLI installed, available on `PATH`, and signed in for local worker runs.
- An OpenAI Platform API key for GPT-5.5 Batch audit passes.

The installer build is configured in `package.json` with `electron-builder` and the Windows NSIS target.

## Install From Source

Clone the repository and install dependencies:

```powershell
git clone https://github.com/jivishov/Audit.Pro.git
cd Audit.Pro
npm install
```

Start the development app:

```powershell
npm run dev
```

The development build starts Electron through `electron-vite`.

## Runtime Setup

1. Confirm Codex CLI is installed and signed in:

   ```powershell
   codex --version
   codex login status
   ```

2. Start Audit.Pro with `npm run dev` or run an installed build.
3. Use the project picker to add a local project folder.
4. Configure an OpenAI API key in the Runtime panel before submitting GPT-5.5 Batch audits.

Audit.Pro does not require an API key to be present in the repository. At runtime, the app reads `OPENAI_API_KEY` from the process environment if it exists. Otherwise, keys entered in the UI are encrypted with Electron `safeStorage` and written under Electron `userData`, not into the project source tree.

## Commands

```powershell
npm install       # Install dependencies
npm run dev       # Run the Electron app in development mode
npm run typecheck # Run TypeScript without emitting files
npm test          # Run Vitest tests
npm run build     # Build main, preload, and renderer output into out/
npm run dist      # Build and package a Windows NSIS installer into release/
```

## Build An Installable App

Create a production build:

```powershell
npm run build
```

Create the Windows installer:

```powershell
npm run dist
```

The installer is written to `release/`, for example:

```text
release/Audit.Pro Setup 0.1.0.exe
```

`release/` is ignored because installer binaries are generated artifacts. If you distribute binaries, attach them to a GitHub Release instead of committing them to the source repository.

## Workflow

1. Select a project folder.
2. Enter a `/slow` goal.
3. Audit.Pro creates an isolated workspace.
4. Codex CLI runs the local xhigh worker pass in that workspace.
5. Audit.Pro runs inferred local checks when dependencies are present in the isolated workspace.
6. The app submits a GPT-5.5 Batch audit with the diff, local check output, and acceptance criteria.
7. If the verdict is incomplete, Audit.Pro resumes the same Codex CLI thread with the audit continuation prompt.
8. If the verdict is complete and local checks pass, the job is marked complete.

## State And Artifacts

Audit.Pro stores application state, job workspaces, batch input and output files, and encrypted runtime secrets under Electron `userData`. The original selected project folder is not directly mutated by Audit.Pro orchestration.

The app may read Codex conversation metadata from:

```text
%USERPROFILE%\.codex\state_5.sqlite
```

or from the path set by `CODEX_HOME`.

## Security Notes

- Do not commit API keys, `.env` files, private certificates, or local secret stores.
- The repository ignores common secret-bearing files such as `.env`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, and `secrets/`.
- Generated folders `node_modules/`, `out/`, and `release/` are ignored.
- If an API key is ever exposed in Git history or logs, rotate it immediately in the OpenAI Platform dashboard.

## Troubleshooting

- **Codex missing**: Confirm `codex` is installed and available in the same shell environment used to launch Audit.Pro.
- **Codex login unknown**: Run `codex login status` and sign in if needed.
- **API key needed**: Enter a key in the Runtime panel or set `OPENAI_API_KEY` before launching the app.
- **Local checks skipped**: The isolated workspace must contain `node_modules/` for inferred npm checks to run. Audit.Pro does not automatically install dependencies inside job workspaces.
- **Batch audit remains pending**: Use the Poll action or wait for the background poller to refresh pending batch status.
- **Installer uses default icon**: No application icon is configured yet in `package.json`.

## Development Notes

The main process owns orchestration, filesystem workspaces, Codex CLI subprocesses, OpenAI Batch calls, and persistent state. The preload process exposes a typed IPC bridge. The renderer is a React UI that consumes the bridge and receives main-process event updates.

Before publishing changes, run:

```powershell
npm run typecheck
npm test
npm run build
npm run dist
```
