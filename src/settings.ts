import { DEFAULT_DIARY_DIRECTORY, normalizeDiaryDirectory } from "./path-resolver";

export interface DailyActivitySettings {
  diaryDirectory: string;
}

export const DEFAULT_SETTINGS: DailyActivitySettings = {
  diaryDirectory: DEFAULT_DIARY_DIRECTORY,
};

export function normalizeSettings(input: Partial<DailyActivitySettings> | undefined): DailyActivitySettings {
  return {
    diaryDirectory: normalizeDiaryDirectory(input?.diaryDirectory),
  };
}
