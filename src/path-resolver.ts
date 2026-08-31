import type { Vault } from "obsidian";

export const DEFAULT_DIARY_DIRECTORY = "X0.Diary";

type DesktopFileAdapter = {
  getBasePath: () => string;
  getFilePath: (normalizedPath: string) => string;
};

export function normalizeDiaryDirectory(input: string | undefined): string {
  const raw = input?.trim();
  if (!raw) {
    return DEFAULT_DIARY_DIRECTORY;
  }
  if (/^(?:[A-Za-z]:[\\/]|[\\/]|~)/.test(raw)) {
    throw new Error("Diary directory must be relative to the Vault.");
  }

  const normalized = raw.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
  const segments = normalized.split("/");
  if (!normalized || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Diary directory must be a normalized Vault-relative path.");
  }
  return normalized;
}

function normalizeFsPath(input: string): string {
  return input.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/\/+$/, "");
}

function pathLooksLikeVaultSibling(basePath: string, candidatePath: string): boolean {
  const base = normalizeFsPath(basePath);
  const candidate = normalizeFsPath(candidatePath);
  if (!base || !candidate) {
    return false;
  }
  if (candidate === base) {
    return true;
  }
  if (candidate.startsWith(`${base}/`)) {
    return true;
  }
  if (/^[a-zA-Z]:\//.test(base)) {
    const lowerBase = base.toLowerCase();
    const lowerCandidate = candidate.toLowerCase();
    return lowerCandidate === lowerBase || lowerCandidate.startsWith(`${lowerBase}/`);
  }
  return false;
}

export async function ensureDiaryDirectorySafe(vault: Vault, diaryDirectory: string): Promise<void> {
  const adapter = vault.adapter as Partial<DesktopFileAdapter>;
  if (typeof adapter.getBasePath !== "function" || typeof adapter.getFilePath !== "function") {
    return;
  }
  const basePath = adapter.getBasePath();
  const resolvedPath = adapter.getFilePath(diaryDirectory);
  if (!pathLooksLikeVaultSibling(basePath, resolvedPath)) {
    throw new Error("Diary directory must resolve inside the Vault root.");
  }
}

export function diaryPathFor(date: Date, directory: string): string {
  const safeDirectory = normalizeDiaryDirectory(directory);
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return `${safeDirectory}/${day}.md`;
}
