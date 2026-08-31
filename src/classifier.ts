export type FileActivityCategory = "笔记" | "白板、画布与脑图";

const FIXED_IGNORED_ROOTS = new Set([
  ".obsidian",
  ".git",
  ".trash",
  "00index",
  "X0.Diary",
  "X1.Knomo",
  "X2.Archived",
  "X.Attachment",
  "attachments",
  "Assets",
  "assets",
]);

function normalizedPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function classifyPath(path: string): FileActivityCategory | undefined {
  const lower = normalizedPath(path).toLowerCase();
  if (lower.endsWith(".excalidraw.md") || lower.endsWith(".excalidraw") || lower.endsWith(".canvas")) {
    return "白板、画布与脑图";
  }
  if (lower.endsWith(".md")) {
    return "笔记";
  }
  return undefined;
}

export function shouldIgnorePath(path: string, diaryDirectory: string): boolean {
  const parts = normalizedPath(path).split("/");
  const normalizedDiaryDirectory = normalizedPath(diaryDirectory).replace(/\/+$/, "");
  const diaryParts = normalizedDiaryDirectory.split("/");
  if (parts.length >= diaryParts.length && diaryParts.every((part, index) => parts[index] === part)) {
    return true;
  }
  return parts.some((part) => FIXED_IGNORED_ROOTS.has(part) || part.startsWith("."));
}
