import { existsSync } from "node:fs";
import path from "node:path";

export function resolvePreloadPath(mainDir = __dirname): string {
  const candidates = ["index.mjs", "index.js"].map((fileName) => path.join(mainDir, "../preload", fileName));
  const preloadPath = candidates.find((candidate) => existsSync(candidate));
  if (!preloadPath) {
    throw new Error(`Preload script was not found. Checked: ${candidates.join(", ")}`);
  }
  return preloadPath;
}
