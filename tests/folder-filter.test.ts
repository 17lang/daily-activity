import { describe, expect, it } from "vitest";
import { TFolder } from "obsidian";
import * as folderFilterModule from "../src/folder-filter";

const folderFilter = folderFilterModule;

describe("folder filter settings", () => {
  it("defaults to whitelist mode with an empty list that allows the full vault", () => {
    const filter = folderFilter.normalizeFolderFilter(undefined);

    expect(filter).toEqual({ mode: "whitelist", whitelistFolders: [], blacklistFolders: [] });
    expect(folderFilter.folderFilterAllowsPath("Projects/a.md", filter)).toBe(true);
  });

  it("normalizes and deduplicates selected folders while preserving both lists", () => {
    expect(folderFilter.normalizeFolderFilter({
      mode: "blacklist",
      whitelistFolders: [" Projects\\Alpha ", "Projects/Alpha", ""],
      blacklistFolders: ["Archive//Old", "Archive/Old", ""],
    })).toEqual({
      mode: "blacklist",
      whitelistFolders: ["Projects/Alpha", ""],
      blacklistFolders: ["Archive/Old"],
    });
  });

  it.each(["../Secret", "Projects/../Secret", "/Users/ar/Vault", "C:\\Vault"])(
    "rejects unsafe folder path %s",
    (path) => {
      expect(() => folderFilter.normalizeFolderSelection(path, "whitelist")).toThrow();
    },
  );

  it("allows the vault root in whitelist mode and rejects it in blacklist mode", () => {
    expect(folderFilter.normalizeFolderSelection("", "whitelist")).toBe("");
    expect(() => folderFilter.normalizeFolderSelection("", "blacklist")).toThrow("请至少选择一个目录");
  });

  it("applies whitelist folders to descendants and keeps an empty whitelist as full-vault scan", () => {
    expect(folderFilter.folderFilterAllowsPath("Projects/Alpha/note.md", {
      mode: "whitelist",
      whitelistFolders: ["Projects"],
      blacklistFolders: ["Archive"],
    })).toBe(true);
    expect(folderFilter.folderFilterAllowsPath("Archive/note.md", {
      mode: "whitelist",
      whitelistFolders: ["Projects"],
      blacklistFolders: ["Archive"],
    })).toBe(false);
    expect(folderFilter.folderFilterAllowsPath("Archive/note.md", {
      mode: "whitelist",
      whitelistFolders: [],
      blacklistFolders: ["Archive"],
    })).toBe(true);
  });

  it("applies blacklist folders to descendants and keeps an empty blacklist as full-vault scan", () => {
    expect(folderFilter.folderFilterAllowsPath("Projects/Alpha/note.md", {
      mode: "blacklist",
      whitelistFolders: ["Projects"],
      blacklistFolders: ["Archive"],
    })).toBe(true);
    expect(folderFilter.folderFilterAllowsPath("Archive/Old/note.md", {
      mode: "blacklist",
      whitelistFolders: ["Projects"],
      blacklistFolders: ["Archive"],
    })).toBe(false);
    expect(folderFilter.folderFilterAllowsPath("Archive/Old/note.md", {
      mode: "blacklist",
      whitelistFolders: ["Projects"],
      blacklistFolders: [],
    })).toBe(true);
  });

  it("preserves invalid configured folders and reports their validity separately", () => {
    const existingFolder = Object.create(TFolder.prototype) as TFolder & { path: string };
    Object.defineProperty(existingFolder, "path", { value: "Projects" });
    const vault = {
      getAbstractFileByPath: (path: string) => path === "Projects" ? existingFolder : null,
    };

    const filter = folderFilter.normalizeFolderFilter({
      mode: "whitelist",
      whitelistFolders: ["Projects", "Missing"],
      blacklistFolders: [],
    });

    expect(filter.whitelistFolders).toEqual(["Projects", "Missing"]);
    expect(folderFilter.isConfiguredFolderValid(vault as never, "Projects")).toBe(true);
    expect(folderFilter.isConfiguredFolderValid(vault as never, "Missing")).toBe(false);
  });
});
