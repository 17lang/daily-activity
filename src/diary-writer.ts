import { TFile, type Vault } from "obsidian";
import { diaryPathFor, ensureDiaryDirectorySafe, normalizeDiaryDirectory } from "./path-resolver";
import type { LocatedTaskTransition, TimedFile } from "./scanner";

export const DIARY_MARK_BEGIN = "<!-- daily-activity:begin -->";
export const DIARY_MARK_END = "<!-- daily-activity:end -->";
const MANAGED_BLOCK = /<!--\s*daily-activity:begin\b[^>]*-->[\s\S]*?<!--\s*daily-activity:end\s*-->/g;

export interface DiaryBlockInput {
  notes: TimedFile[];
  boards: TimedFile[];
  taskTransitions: LocatedTaskTransition[];
}

function linkFor(path: string): string {
  return `[[${path.endsWith(".md") ? path.slice(0, -3) : path}]]`;
}

function marker(marker: string): string {
  return `[${marker}]`;
}

function renderFileCategory(title: string, items: TimedFile[]): string[] {
  const lines = [`### ${title}`];
  if (!items.length) {
    lines.push("- 无");
    return lines;
  }
  for (const item of [...items].sort((left, right) => right.time.localeCompare(left.time))) {
    lines.push(`- ${item.time} ${linkFor(item.path)}`);
  }
  return lines;
}

function firstManagedBlock(content: string): string | undefined {
  MANAGED_BLOCK.lastIndex = 0;
  return MANAGED_BLOCK.exec(content)?.[0];
}

function pathFromLink(linkTarget: string, defaultMarkdownExtension: boolean): string {
  const path = linkTarget.split("|", 1)[0].split("#", 1)[0];
  if (defaultMarkdownExtension && !/\.[^/.]+$/.test(path)) {
    return `${path}.md`;
  }
  return path;
}

function mergeTimedFiles(existing: TimedFile[] | undefined, incoming: TimedFile[] | undefined): TimedFile[] {
  const byPath = new Map<string, TimedFile>();
  for (const item of [...(existing ?? []), ...(incoming ?? [])]) {
    const key = linkFor(item.path);
    const current = byPath.get(key);
    if (!current || item.time.localeCompare(current.time) > 0 || (item.time === current.time && item.mtime > current.mtime)) {
      byPath.set(key, { path: item.path, mtime: item.mtime, time: item.time });
    }
  }
  return [...byPath.values()];
}

function taskTransitionKey(transition: LocatedTaskTransition): string {
  return [transition.path, transition.key, transition.from, transition.to].join("\u0000");
}

function mergeTaskTransitions(
  existing: LocatedTaskTransition[] | undefined,
  incoming: LocatedTaskTransition[] | undefined,
): LocatedTaskTransition[] {
  const byKey = new Map<string, LocatedTaskTransition>();
  for (const transition of [...(existing ?? []), ...(incoming ?? [])]) {
    byKey.set(taskTransitionKey(transition), { ...transition });
  }
  return [...byKey.values()];
}

export function mergeDiaryBlockInputs(
  existing: DiaryBlockInput | undefined,
  incoming: DiaryBlockInput,
): DiaryBlockInput {
  return {
    notes: mergeTimedFiles(existing?.notes, incoming.notes),
    boards: mergeTimedFiles(existing?.boards, incoming.boards),
    taskTransitions: mergeTaskTransitions(existing?.taskTransitions, incoming.taskTransitions),
  };
}

function parseManagedBlock(block: string | undefined): DiaryBlockInput {
  const parsed: DiaryBlockInput = { notes: [], boards: [], taskTransitions: [] };
  if (!block) {
    return parsed;
  }

  let section: "notes" | "boards" | "tasks" | undefined;
  for (const line of block.split("\n")) {
    if (line === "### 笔记") {
      section = "notes";
      continue;
    }
    if (line === "### 白板、画布与脑图") {
      section = "boards";
      continue;
    }
    if (line === "### 任务状态相关变动") {
      section = "tasks";
      continue;
    }
    if (!section || line === "- 无") {
      continue;
    }

    if (section === "notes" || section === "boards") {
      const match = /^- (\d{2}:\d{2}) \[\[([^\]]+)]]$/.exec(line);
      if (!match) {
        continue;
      }
      const [, time, linkTarget] = match;
      const path = pathFromLink(linkTarget, section === "notes");
      const item = { path, mtime: 0, time };
      if (section === "notes") {
        parsed.notes.push(item);
      } else {
        parsed.boards.push(item);
      }
      continue;
    }

    const match = /^- \[\[([^\]]+)]] · (.*) · \[(.*)] → \[(.*)]$/.exec(line);
    if (!match) {
      continue;
    }
    const [, linkTarget, key, from, to] = match;
    parsed.taskTransitions.push({
      path: pathFromLink(linkTarget, true),
      key,
      from: from as LocatedTaskTransition["from"],
      to: to as LocatedTaskTransition["to"],
    });
  }

  return parsed;
}

function mergeWithExistingManagedBlock(existing: string, incoming: DiaryBlockInput): DiaryBlockInput {
  const parsed = parseManagedBlock(firstManagedBlock(existing));
  return mergeDiaryBlockInputs(parsed, incoming);
}

export function renderManagedBlock(input: DiaryBlockInput): string {
  const lines = [DIARY_MARK_BEGIN, "## 🕐 活动足迹（自动记录）", ""];
  lines.push(...renderFileCategory("笔记", input.notes), "");
  lines.push(...renderFileCategory("白板、画布与脑图", input.boards), "");
  lines.push("### 任务状态相关变动");
  if (!input.taskTransitions.length) {
    lines.push("- 无");
  } else {
    for (const transition of input.taskTransitions) {
      lines.push(`- ${linkFor(transition.path)} · ${transition.key} · ${marker(transition.from)} → ${marker(transition.to)}`);
    }
  }
  lines.push("", DIARY_MARK_END);
  return lines.join("\n");
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Scan was cancelled.", "AbortError");
  }
}

function throwIfCannotCommit(signal?: AbortSignal, commitToken?: { active: boolean }): void {
  throwIfCancelled(signal);
  if (commitToken && !commitToken.active) {
    throw new DOMException("Scan generation is not active.", "AbortError");
  }
}

export interface WriteContext {
  signal?: AbortSignal;
  commitToken?: { active: boolean };
}

function resolveWriteContext(signalOrContext?: AbortSignal | WriteContext): WriteContext {
  if (!signalOrContext) {
    return {};
  }
  if (signalOrContext instanceof Object && "commitToken" in signalOrContext) {
    return signalOrContext as WriteContext;
  }
  return { signal: signalOrContext as AbortSignal };
}

export function replaceManagedBlock(existing: string, block: string): string {
  let replaced = false;
  const replacedContent = existing.replace(MANAGED_BLOCK, () => {
    if (replaced) {
      return "";
    }
    replaced = true;
    return block;
  });
  if (replaced) {
    return replacedContent;
  }
  const trimmed = existing.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

async function ensureFolder(vault: Vault, directory: string): Promise<void> {
  const parts = directory.split("/");
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (vault.getAbstractFileByPath(current)) {
      continue;
    }
    try {
      await vault.createFolder(current);
    } catch (error) {
      if (!vault.getAbstractFileByPath(current)) {
        throw error;
      }
    }
  }
}

export async function writeTodayManagedBlock(
  vault: Vault,
  date: Date,
  diaryDirectory: string,
  input: DiaryBlockInput,
  signalOrContext?: AbortSignal | WriteContext,
): Promise<void> {
  const { signal, commitToken } = resolveWriteContext(signalOrContext);
  const safeDirectory = normalizeDiaryDirectory(diaryDirectory);
  throwIfCannotCommit(signal, commitToken);
  await ensureDiaryDirectorySafe(vault, safeDirectory);
  throwIfCannotCommit(signal, commitToken);
  const path = diaryPathFor(date, safeDirectory);
  const block = renderManagedBlock(input);
  const existing = vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) {
    throwIfCannotCommit(signal, commitToken);
    await vault.process(existing, (content) => {
      throwIfCannotCommit(signal, commitToken);
      return replaceManagedBlock(content, renderManagedBlock(mergeWithExistingManagedBlock(content, input)));
    });
    return;
  }
  if (existing) {
    throw new Error(`Diary path is not a file: ${path}`);
  }
  throwIfCannotCommit(signal, commitToken);
  await ensureFolder(vault, safeDirectory);
  throwIfCannotCommit(signal, commitToken);
  const heading = path.slice(path.lastIndexOf("/") + 1, -3);
  throwIfCannotCommit(signal, commitToken);
  await vault.create(path, `# ${heading}\n\n${block}\n`);
}
