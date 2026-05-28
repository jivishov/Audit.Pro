import { contextBridge, ipcRenderer } from "electron";
import type {
  ApiKeyStatus,
  AppSettings,
  AuditState,
  RendererEvent,
  RuntimeDetection,
  SelectFolderResponse,
  SlowJob,
  StartJobRequest,
  StartJobResponse
} from "../shared/types";

const api = {
  state: {
    load: (): Promise<AuditState> => ipcRenderer.invoke("state:load"),
    refreshCodex: (): Promise<AuditState> => ipcRenderer.invoke("state:refreshCodex"),
    updateSettings: (settings: Partial<AppSettings>): Promise<AuditState> =>
      ipcRenderer.invoke("state:updateSettings", settings),
    select: (selection: { projectId?: string; threadId?: string }): Promise<AuditState> =>
      ipcRenderer.invoke("state:select", selection)
  },
  runtime: {
    detect: (): Promise<RuntimeDetection> => ipcRenderer.invoke("runtime:detect")
  },
  security: {
    setOpenAiApiKey: (apiKey: string): Promise<ApiKeyStatus> =>
      ipcRenderer.invoke("security:setOpenAiApiKey", apiKey),
    clearOpenAiApiKey: (): Promise<ApiKeyStatus> => ipcRenderer.invoke("security:clearOpenAiApiKey")
  },
  project: {
    selectFolder: (): Promise<SelectFolderResponse> => ipcRenderer.invoke("project:selectFolder")
  },
  job: {
    start: (request: StartJobRequest): Promise<StartJobResponse> => ipcRenderer.invoke("job:start", request),
    approveBatch: (jobId: string): Promise<SlowJob> => ipcRenderer.invoke("job:approveBatch", jobId),
    pollBatch: (jobId: string): Promise<SlowJob> => ipcRenderer.invoke("job:pollBatch", jobId),
    retry: (jobId: string): Promise<SlowJob> => ipcRenderer.invoke("job:retry", jobId),
    cancel: (jobId: string): Promise<SlowJob> => ipcRenderer.invoke("job:cancel", jobId)
  },
  nativeWindow: {
    minimize: (): Promise<void> => ipcRenderer.invoke("native:minimize"),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke("native:toggleMaximize"),
    close: (): Promise<void> => ipcRenderer.invoke("native:close")
  },
  events: {
    subscribe: (handler: (event: RendererEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: RendererEvent): void => handler(payload);
      ipcRenderer.on("auditpro:event", listener);
      return () => ipcRenderer.removeListener("auditpro:event", listener);
    }
  }
};

contextBridge.exposeInMainWorld("auditPro", api);

export type AuditProApi = typeof api;
