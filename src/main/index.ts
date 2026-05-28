import { app, BrowserWindow, dialog, ipcMain } from "electron";
import path from "node:path";
import { electronApp, optimizer } from "@electron-toolkit/utils";
import log from "electron-log/main";
import type { AppSettings, RendererEvent, StartJobRequest } from "../shared/types";
import { resolvePreloadPath } from "./appPaths";
import { BatchAuditor } from "./batchAuditor";
import { CodexCliWorker } from "./codexCliWorker";
import { LoopOrchestrator } from "./loopOrchestrator";
import { SecureStore } from "./secureStore";
import { StateStore } from "./stateStore";
import { VerificationRunner } from "./verification";
import { WorkspaceManager } from "./workspaceManager";

let mainWindow: BrowserWindow | null = null;
let stateStore: StateStore;
let secureStore: SecureStore;
let codexWorker: CodexCliWorker;
let orchestrator: LoopOrchestrator;

log.initialize();

function createWindow(): void {
  const preloadPath = resolvePreloadPath();
  log.info(`Using preload script: ${preloadPath}`);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#070a0f",
    frame: false,
    show: false,
    title: "Audit.Pro",
    webPreferences: {
      preload: preloadPath,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.webContents.on("preload-error", (_event, preloadPath, error) => {
    log.error(`Preload failed: ${preloadPath}`, error);
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow?.show();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

function send(event: RendererEvent): void {
  mainWindow?.webContents.send("auditpro:event", event);
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId("com.auditpro.desktop");
  app.on("browser-window-created", (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  const userData = app.getPath("userData");
  stateStore = new StateStore(userData, process.cwd());
  secureStore = new SecureStore(userData);
  const workspaceManager = new WorkspaceManager(userData);
  codexWorker = new CodexCliWorker();
  const verificationRunner = new VerificationRunner(workspaceManager);
  const batchAuditor = new BatchAuditor(userData, secureStore);
  orchestrator = new LoopOrchestrator(stateStore, workspaceManager, codexWorker, verificationRunner, batchAuditor);

  stateStore.on("state", (state) => send({ type: "state", state }));
  stateStore.on("job", (job) => send({ type: "job", job }));
  stateStore.on("thread", (thread) => send({ type: "thread", thread }));

  registerIpc();
  createWindow();
  orchestrator.startPolling();

  await refreshApiKeyFlag();
  await stateStore.load();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on("before-quit", () => {
  orchestrator?.stopPolling();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

function registerIpc(): void {
  ipcMain.handle("state:load", async () => {
    await refreshApiKeyFlag();
    return stateStore.load();
  });

  ipcMain.handle("state:refreshCodex", async () => {
    return stateStore.refreshCodex();
  });

  ipcMain.handle("state:updateSettings", async (_event, settings: Partial<AppSettings>) => {
    return stateStore.mutate((state) => {
      state.settings = { ...state.settings, ...settings };
    });
  });

  ipcMain.handle("state:select", async (_event, selection: { projectId?: string; threadId?: string }) => {
    return stateStore.select(selection);
  });

  ipcMain.handle("runtime:detect", async () => {
    const codex = await codexWorker.detect();
    const detection = {
      codexFound: codex.found,
      codexVersion: codex.version,
      codexLoginStatus: codex.loginStatus,
      openAiApiKeyConfigured: await secureStore.hasOpenAiApiKey(),
      errors: codex.errors
    };
    send({ type: "runtime", detection });
    return detection;
  });

  ipcMain.handle("security:setOpenAiApiKey", async (_event, apiKey: string) => {
    await secureStore.setOpenAiApiKey(apiKey);
    await refreshApiKeyFlag();
    return { configured: true };
  });

  ipcMain.handle("security:clearOpenAiApiKey", async () => {
    await secureStore.clearOpenAiApiKey();
    await refreshApiKeyFlag();
    return { configured: false };
  });

  ipcMain.handle("project:selectFolder", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: "Select project folder",
      properties: ["openDirectory"]
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const project = await stateStore.addProjectFromPath(result.filePaths[0]);
    return { canceled: false, project };
  });

  ipcMain.handle("job:start", async (_event, request: StartJobRequest) => {
    return orchestrator.startJob(request);
  });

  ipcMain.handle("job:approveBatch", async (_event, jobId: string) => {
    return orchestrator.approveBatch(jobId);
  });

  ipcMain.handle("job:pollBatch", async (_event, jobId: string) => {
    return orchestrator.pollBatch(jobId);
  });

  ipcMain.handle("job:retry", async (_event, jobId: string) => {
    return orchestrator.retryJob(jobId);
  });

  ipcMain.handle("job:cancel", async (_event, jobId: string) => {
    return orchestrator.cancelJob(jobId);
  });

  ipcMain.handle("native:minimize", () => mainWindow?.minimize());
  ipcMain.handle("native:toggleMaximize", () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle("native:close", () => mainWindow?.close());
}

async function refreshApiKeyFlag(): Promise<void> {
  const configured = await secureStore.hasOpenAiApiKey();
  await stateStore.mutate((state) => {
    state.settings.hasOpenAiApiKey = configured;
  });
}
