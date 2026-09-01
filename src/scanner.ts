import type { TFile, Vault } from "obsidian";
import { classifyPath, shouldIgnorePath } from "./classifier";
import { folderFilterAllowsPath, type FolderFilterSettings } from "./folder-filter";
import type { TaskMarker, TaskSnapshot, TaskTransition } from "./task-tracker";
import { diffTaskMarkers, snapshotTaskMarkers } from "./task-tracker";

export interface ScanFile {
  path: string;
  mtime: number;
  content?: string;
}

export interface FileSnapshot {
  mtime: number;
  taskMarkers?: TaskSnapshot;
}

export interface ScanState {
  initialized?: boolean;
  files?: Record<string, FileSnapshot>;
}

export interface TimedFile extends ScanFile {
  time: string;
}

export interface LocatedTaskTransition extends TaskTransition {
  path: string;
}

export interface ScanResult {
  baselineCreated: boolean;
  state: Required<ScanState>;
  notes: TimedFile[];
  boards: TimedFile[];
  taskTransitions: LocatedTaskTransition[];
}

function throwIfCancelled(
  signal?: AbortSignal,
  commitToken?: { active: boolean },
): void {
  if (signal?.aborted) {
    throw new DOMException("Scan was cancelled.", "AbortError");
  }
  if (commitToken && !commitToken.active) {
    throw new DOMException("Scan generation is not active.", "AbortError");
  }
}

function isSameLocalDay(timestamp: number, now: Date): boolean {
  const date = new Date(timestamp);
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

function isCurrentLocalDaySoFar(timestamp: number, now: Date): boolean {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return timestamp >= startOfDay && timestamp <= now.getTime();
}

function timeFor(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function cloneSnapshots(files: Record<string, FileSnapshot> | undefined): Record<string, FileSnapshot> {
  return Object.fromEntries(
    Object.entries(files ?? {}).map(([path, snapshot]) => [
      path,
      { ...snapshot, taskMarkers: snapshot.taskMarkers ? { ...snapshot.taskMarkers } : undefined },
    ]),
  );
}

function shouldScanPath(path: string, diaryDirectory: string, folderFilter: FolderFilterSettings | undefined): boolean {
  return !shouldIgnorePath(path, diaryDirectory) && folderFilterAllowsPath(path, folderFilter);
}

export function scanFiles(
  files: ScanFile[],
  state: ScanState,
  now: Date,
  diaryDirectory = "X0.Diary",
  folderFilter?: FolderFilterSettings,
): ScanResult {
  const baselineCreated = !state.initialized;
  const nextFiles = cloneSnapshots(state.files);
  const notes: TimedFile[] = [];
  const boards: TimedFile[] = [];
  const taskTransitions: LocatedTaskTransition[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    if (!shouldScanPath(file.path, diaryDirectory, folderFilter)) {
      delete nextFiles[file.path];
      continue;
    }
    const category = classifyPath(file.path);
    if (!category) {
      continue;
    }
    seen.add(file.path);
    const previous = nextFiles[file.path];
    const changed = !previous || previous.mtime !== file.mtime;
    const taskMarkers = file.path.toLowerCase().endsWith(".md") && file.content !== undefined
      ? snapshotTaskMarkers(file.content)
      : previous?.taskMarkers;
    nextFiles[file.path] = { mtime: file.mtime, taskMarkers };

    if (baselineCreated && !isCurrentLocalDaySoFar(file.mtime, now)) {
      continue;
    }
    if (!baselineCreated && (!changed || !isSameLocalDay(file.mtime, now))) {
      continue;
    }

    const transitions = !baselineCreated && previous?.taskMarkers && taskMarkers
      ? diffTaskMarkers(previous.taskMarkers, taskMarkers)
      : [];
    if (transitions.length) {
      taskTransitions.push(...transitions.map((transition) => ({ ...transition, path: file.path })));
      continue;
    }

    const timed = { ...file, time: timeFor(file.mtime) };
    if (category === "笔记") {
      notes.push(timed);
    } else {
      boards.push(timed);
    }
  }

  for (const path of Object.keys(nextFiles)) {
    if (!seen.has(path)) {
      delete nextFiles[path];
    }
  }

  return {
    baselineCreated,
    state: { initialized: true, files: nextFiles },
    notes,
    boards,
    taskTransitions,
  };
}

export async function scanVault(
  vault: Vault,
  state: ScanState,
  now: Date,
  diaryDirectory: string,
  options?: {
    signal?: AbortSignal;
    commitToken?: {
      active: boolean;
    };
    folderFilter?: FolderFilterSettings;
  },
): Promise<ScanResult> {
  const baselineCreated = !state.initialized;
  const files = vault.getFiles();
  const scanFilesInput: ScanFile[] = [];
  for (const file of files) {
    if (!shouldScanPath(file.path, diaryDirectory, options?.folderFilter) || !classifyPath(file.path)) {
      continue;
    }
    const previous = state.files?.[file.path];
    throwIfCancelled(options?.signal, options?.commitToken);
    const shouldRead = file.path.toLowerCase().endsWith(".md") && (baselineCreated || !previous || previous.mtime !== file.stat.mtime);
    const content = shouldRead ? await vault.read(file as TFile) : undefined;
    throwIfCancelled(options?.signal, options?.commitToken);
    if (content !== undefined || shouldRead) {
      scanFilesInput.push({
        path: file.path,
        mtime: file.stat.mtime,
        content,
      });
    } else {
      scanFilesInput.push({ path: file.path, mtime: file.stat.mtime });
    }
  }
  return scanFiles(scanFilesInput, state, now, diaryDirectory, options?.folderFilter);
}
