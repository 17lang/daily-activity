import { TFolder, type Vault } from "obsidian";

export type FolderFilterMode = "whitelist" | "blacklist";

export interface FolderFilterSettings {
  mode: FolderFilterMode;
  whitelistFolders: string[];
  blacklistFolders: string[];
}

export const DEFAULT_FOLDER_FILTER: FolderFilterSettings = {
  mode: "whitelist",
  whitelistFolders: [],
  blacklistFolders: [],
};

function normalizeVaultRelativePath(input: string): string {
  const raw = input.trim();
  if (/^(?:[A-Za-z]:[\\/]|[\\/]|~)/.test(raw)) {
    throw new Error("Folder must be inside the Vault.");
  }
  const normalized = raw.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) {
    return "";
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Folder must be a normalized Vault-relative path.");
  }
  return normalized;
}

function normalizeFolderList(input: readonly string[] | undefined): string[] {
  const folders: string[] = [];
  const seen = new Set<string>();
  for (const value of input ?? []) {
    const normalized = normalizeVaultRelativePath(value);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      folders.push(normalized);
    }
  }
  return folders;
}

export function normalizeFolderFilter(input: Partial<FolderFilterSettings> | undefined): FolderFilterSettings {
  const mode = input?.mode === "blacklist" ? "blacklist" : "whitelist";
  return {
    mode,
    whitelistFolders: normalizeFolderList(input?.whitelistFolders),
    blacklistFolders: normalizeFolderList(input?.blacklistFolders).filter((folder) => folder !== ""),
  };
}

export function normalizeFolderSelection(input: string, mode: FolderFilterMode): string {
  const normalized = normalizeVaultRelativePath(input);
  if (mode === "blacklist" && normalized === "") {
    throw new Error("请至少选择一个目录");
  }
  return normalized;
}

function pathIsInOrUnderFolder(path: string, folder: string): boolean {
  if (folder === "") {
    return true;
  }
  return path === folder || path.startsWith(`${folder}/`);
}

export function folderFilterAllowsPath(path: string, filter: FolderFilterSettings | undefined): boolean {
  const normalized = normalizeFolderFilter(filter);
  if (normalized.mode === "whitelist") {
    if (!normalized.whitelistFolders.length || normalized.whitelistFolders.includes("")) {
      return true;
    }
    return normalized.whitelistFolders.some((folder) => pathIsInOrUnderFolder(path, folder));
  }
  return !normalized.blacklistFolders.some((folder) => pathIsInOrUnderFolder(path, folder));
}

export function addFolderToActiveFilter(filter: FolderFilterSettings, folder: string): FolderFilterSettings {
  const normalized = normalizeFolderFilter(filter);
  const selected = normalizeFolderSelection(folder, normalized.mode);
  const key = normalized.mode === "whitelist" ? "whitelistFolders" : "blacklistFolders";
  return normalizeFolderFilter({
    ...normalized,
    [key]: [...normalized[key], selected],
  });
}

export function removeFolderFromActiveFilter(filter: FolderFilterSettings, folder: string): FolderFilterSettings {
  const normalized = normalizeFolderFilter(filter);
  const selected = normalizeFolderSelection(folder, normalized.mode);
  const key = normalized.mode === "whitelist" ? "whitelistFolders" : "blacklistFolders";
  return normalizeFolderFilter({
    ...normalized,
    [key]: normalized[key].filter((candidate) => candidate !== selected),
  });
}

export function isConfiguredFolderValid(vault: Vault, folder: string): boolean {
  const normalized = normalizeFolderSelection(folder, "whitelist");
  if (normalized === "") {
    return true;
  }
  return vault.getAbstractFileByPath(normalized) instanceof TFolder;
}

