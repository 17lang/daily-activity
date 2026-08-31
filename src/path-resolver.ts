export const DEFAULT_DIARY_DIRECTORY = "X0.Diary";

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

export function diaryPathFor(date: Date, directory: string): string {
  const safeDirectory = normalizeDiaryDirectory(directory);
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return `${safeDirectory}/${day}.md`;
}
