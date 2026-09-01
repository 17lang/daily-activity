import { DEFAULT_DIARY_DIRECTORY, normalizeDiaryDirectory } from "./path-resolver";
import { DEFAULT_FOLDER_FILTER, normalizeFolderFilter, type FolderFilterSettings } from "./folder-filter";

export interface DailyActivitySettings {
  diaryDirectory: string;
  folderFilter: FolderFilterSettings;
}

export const DEFAULT_SETTINGS: DailyActivitySettings = {
  diaryDirectory: DEFAULT_DIARY_DIRECTORY,
  folderFilter: DEFAULT_FOLDER_FILTER,
};

export function normalizeSettings(input: Partial<DailyActivitySettings> | undefined): DailyActivitySettings {
  return {
    diaryDirectory: normalizeDiaryDirectory(input?.diaryDirectory),
    folderFilter: normalizeFolderFilter(input?.folderFilter),
  };
}
