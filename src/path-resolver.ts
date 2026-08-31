import type { Vault } from "obsidian";

export const DEFAULT_DIARY_DIRECTORY = "X0.Diary";

type DesktopFileAdapter = {
  getBasePath: () => string;
  getFilePath: (normalizedPath: string) => string;
};

type NodeRequire = (id: string) => unknown;
type FsPromises = {
  lstat: (path: string) => Promise<{ isSymbolicLink: () => boolean }>;
  realpath: (path: string) => Promise<string>;
};
type NodePath = {
  join: (...paths: string[]) => string;
  parse: (path: string) => { root: string };
  relative: (from: string, to: string) => string;
  resolve: (...paths: string[]) => string;
  sep: string;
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

function getDesktopAdapter(vault: Vault): DesktopFileAdapter | undefined {
  const adapter = vault.adapter as Partial<DesktopFileAdapter>;
  if (typeof adapter.getBasePath === "function" && typeof adapter.getFilePath === "function") {
    return adapter as DesktopFileAdapter;
  }
  return undefined;
}

function getRuntimeRequire(): NodeRequire | undefined {
  const globalRequire = (globalThis as { require?: NodeRequire }).require;
  if (typeof globalRequire === "function") {
    return globalRequire;
  }
  if (typeof require === "function") {
    return require;
  }
  return undefined;
}

function loadNodeModules(): [FsPromises, NodePath] {
  const runtimeRequire = getRuntimeRequire();
  if (!runtimeRequire) {
    throw new Error("Desktop file-system safety check is unavailable in this Obsidian runtime.");
  }

  let fsModule: unknown;
  let nodePath: unknown;
  try {
    fsModule = runtimeRequire("fs");
    nodePath = runtimeRequire("path");
  } catch (error) {
    throw new Error(`Desktop file-system safety check is unavailable: ${(error as Error).message}`);
  }

  const fs = (fsModule as { promises?: Partial<FsPromises> }).promises;
  if (typeof fs?.lstat !== "function" || typeof fs.realpath !== "function") {
    throw new Error("Desktop file-system safety check is unavailable: fs.promises is missing.");
  }
  const pathModule = nodePath as Partial<NodePath>;
  if (
    typeof pathModule.join !== "function" ||
    typeof pathModule.parse !== "function" ||
    typeof pathModule.relative !== "function" ||
    typeof pathModule.resolve !== "function" ||
    typeof pathModule.sep !== "string"
  ) {
    throw new Error("Desktop file-system safety check is unavailable: path module is missing.");
  }

  return [fs as FsPromises, pathModule as NodePath];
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

  return relative !== ".." && !relative.startsWith(`..${nodePath.sep}`);
}

function normalizeAdapterFilePath(adapterPath: string): string {
  if (/^file:\/\//i.test(adapterPath)) {
    try {
      const pathname = decodeURIComponent(new URL(adapterPath).pathname);

      return /^\/[A-Za-z]:\//.test(pathname) ? pathname.slice(1) : pathname;
    } catch {
      throw new Error("Desktop adapter returned an invalid file URL for diary directory.");
    }
  }

  if (/^[A-Za-z][A-Za-z\d+.-]*:/.test(adapterPath)) {
    throw new Error("Desktop adapter returned a non-file URL for diary directory.");
  }

  return adapterPath;
}

async function resolveRealPathForExistingPrefix(
  targetPath: string,
  fs: FsPromises,
  nodePath: NodePath,
): Promise<string> {
  const normalizedTarget = nodePath.resolve(targetPath);
  const parsedTarget = nodePath.parse(normalizedTarget);
  const segments = normalizedTarget.slice(parsedTarget.root.length).split(nodePath.sep).filter(Boolean);
  if (segments.length === 0) {
    return fs.realpath(normalizedTarget);
  }

  let virtualCursor = parsedTarget.root;
  let physicalCursor: string;
  try {
    physicalCursor = await fs.realpath(parsedTarget.root);
  } catch {
    physicalCursor = parsedTarget.root;
  }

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
  const basePath = normalizeAdapterFilePath(adapter.getBasePath());
  const targetPath = normalizeAdapterFilePath(adapter.getFilePath(safeDirectory));
  const [fs, nodePath] = loadNodeModules();

  let baseRealPath: string;
  try {
    baseRealPath = await fs.realpath(basePath);
  } catch (error) {
    throw new Error(`Cannot resolve Vault real root path for safety check: ${(error as Error).message}`);
  }

  let targetRealPath: string;
  try {
    targetRealPath = await resolveRealPathForExistingPrefix(targetPath, fs, nodePath);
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
