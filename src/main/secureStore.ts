import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeStorage } from "electron";

export class SecureStore {
  private keyPath: string;

  constructor(userDataPath: string) {
    this.keyPath = path.join(userDataPath, "secure", "openai-api-key.bin");
  }

  async hasOpenAiApiKey(): Promise<boolean> {
    if (process.env.OPENAI_API_KEY) {
      return true;
    }
    try {
      await readFile(this.keyPath);
      return true;
    } catch {
      return false;
    }
  }

  async getOpenAiApiKey(): Promise<string | null> {
    if (process.env.OPENAI_API_KEY) {
      return process.env.OPENAI_API_KEY;
    }
    try {
      const encrypted = await readFile(this.keyPath);
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error("Electron safeStorage encryption is not available.");
      }
      return safeStorage.decryptString(encrypted);
    } catch {
      return null;
    }
  }

  async setOpenAiApiKey(apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error("API key cannot be empty.");
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Electron safeStorage encryption is not available on this machine.");
    }
    await mkdir(path.dirname(this.keyPath), { recursive: true });
    await writeFile(this.keyPath, safeStorage.encryptString(trimmed));
  }

  async clearOpenAiApiKey(): Promise<void> {
    await rm(this.keyPath, { force: true });
  }
}
