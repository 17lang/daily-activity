import { TFile, type Vault } from "obsidian";
import { diaryPathFor } from "./path-resolver";
import type { LocatedTaskTransition, TimedFile } from "./scanner";

export const DIARY_MARK_BEGIN = "<!-- daily-activity:begin -->";
export const DIARY_MARK_END = "<!-- daily-activity:end -->";
const MANAGED_BLOCK = /<!--\s*daily-activity:begin\s*-->[\s\S]*?<!--\s*daily-activity:end\s*-->/;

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

export function replaceManagedBlock(existing: string, block: string): string {
  if (MANAGED_BLOCK.test(existing)) {
    return existing.replace(MANAGED_BLOCK, block);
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
): Promise<void> {
  const path = diaryPathFor(date, diaryDirectory);
  const block = renderManagedBlock(input);
  const existing = vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) {
    await vault.process(existing, (content) => replaceManagedBlock(content, block));
    return;
  }
  if (existing) {
    throw new Error(`Diary path is not a file: ${path}`);
  }
  await ensureFolder(vault, diaryDirectory);
  const heading = path.slice(path.lastIndexOf("/") + 1, -3);
  await vault.create(path, `# ${heading}\n\n${block}\n`);
}
