import type { Vault } from "obsidian";

export const DEFAULT_DIARY_DIRECTORY = "X0.Diary";

type DesktopFileAdapter = {
  getBasePath: () => string;
  getFilePath: (normalizedPath: string) => string;
};

type FsModules = typeof import("node:fs/promises");
type NodePath = typeof import("node:path");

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

function getDesktopAdapter(vault: Vault): DesktopFileAdapter | undefined {
  const adapter = vault.adapter as Partial<DesktopFileAdapter>;
  if (typeof adapter.getBasePath === "function" && typeof adapter.getFilePath === "function") {
    return adapter as DesktopFileAdapter;
  }
  return undefined;
}

async function loadNodeModules(): Promise<[FsModules, NodePath]> {
  const [fs, nodePath] = await Promise.all([import("node:fs/promises"), import("node:path")]);
  return [fs, nodePath];
}

function isWithinVaultRoot(basePath: string, targetPath: string, nodePath: NodePath): boolean {
  const resolvedBase = nodePath.resolve(basePath);
  const resolvedTarget = nodePath.resolve(targetPath);

  if (!resolvedBase || !resolvedTarget) {
    return false;
  }

  if (resolvedTarget === resolvedBase) {
    return true;
  }

  const relative = nodePath.relative(resolvedBase, resolvedTarget);
  if (!relative || relative === ".") {
    return true;
  }

  return !relative.startsWith("..");
}

async function resolveRealPathUnderBase(
  basePath: string,
  baseRealPath: string,
  targetPath: string,
  fs: FsModules,
  nodePath: NodePath,
): Promise<string> {
  const normalizedBase = nodePath.resolve(basePath);
  const normalizedTarget = nodePath.resolve(targetPath);
  const relative = nodePath.relative(normalizedBase, normalizedTarget);
  if (!relative || relative === "." || relative.startsWith(`..${nodePath.sep}`) || relative === "..") {
    return normalizedTarget;
  }

  const segments = relative.split(nodePath.sep).filter(Boolean);
  if (segments.length === 0) {
    return baseRealPath;
  }

  let virtualCursor = normalizedBase;
  let physicalCursor = baseRealPath;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const nextVirtual = nodePath.join(virtualCursor, segment);
    try {
      const stat = await fs.lstat(nextVirtual);
      if (stat.isSymbolicLink()) {
        physicalCursor = await fs.realpath(nextVirtual);
      } else {
        physicalCursor = nodePath.join(physicalCursor, segment);
      }
      virtualCursor = nextVirtual;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return nodePath.join(physicalCursor, ...segments.slice(index));
      }
      throw new Error(`Failed to inspect target directory segment '${nextVirtual}': ${(error as Error).message}`);
    }
  }

  return physicalCursor;
}

export async function ensureDiaryDirectorySafe(vault: Vault, diaryDirectory: string): Promise<void> {
  const adapter = getDesktopAdapter(vault);
  if (!adapter) {
    return;
  }
  const safeDirectory = normalizeDiaryDirectory(diaryDirectory);
  const basePath = adapter.getBasePath();
  const targetPath = adapter.getFilePath(safeDirectory);
  const [fs, nodePath] = await loadNodeModules();

  let baseRealPath: string;
  try {
    baseRealPath = await fs.realpath(basePath);
  } catch (error) {
    throw new Error(`Cannot resolve Vault real root path for safety check: ${(error as Error).message}`);
  }

  let targetRealPath: string;
  try {
    targetRealPath = await resolveRealPathUnderBase(basePath, baseRealPath, targetPath, fs, nodePath);
  } catch (error) {
    throw new Error(`Cannot resolve Diary directory real path for safety check: ${(error as Error).message}`);
  }

  if (!isWithinVaultRoot(baseRealPath, targetRealPath, nodePath)) {
    throw new Error("Diary directory must resolve inside the Vault root.");
  }
}

export function diaryPathFor(date: Date, directory: string): string {
  const safeDirectory = normalizeDiaryDirectory(directory);
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return `${safeDirectory}/${day}.md`;
}
