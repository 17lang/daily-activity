import { describe, expect, it } from "vitest";
import * as resolverModule from "../src/path-resolver";
import * as settingsModule from "../src/settings";
import { ensureDiaryDirectorySafe } from "../src/path-resolver";
import type { Vault } from "obsidian";

type ResolverApi = {
  DEFAULT_DIARY_DIRECTORY: string;
  normalizeDiaryDirectory(input: string | undefined): string;
  diaryPathFor(date: Date, directory: string): string;
};
type SettingsApi = {
  normalizeSettings(input: { diaryDirectory?: string } | undefined): { diaryDirectory: string };
};

const resolver = resolverModule as unknown as ResolverApi;
const settings = settingsModule as unknown as SettingsApi;

describe("diary directory resolver", () => {
  it("uses X0.Diary when the setting is absent", () => {
    expect(resolver.DEFAULT_DIARY_DIRECTORY).toBe("X0.Diary");
    expect(resolver.normalizeDiaryDirectory(undefined)).toBe("X0.Diary");
  });

  it("normalizes a relative Vault path", () => {
    expect(resolver.normalizeDiaryDirectory("  Journals\\Daily// ")).toBe("Journals/Daily");
    expect(resolver.diaryPathFor(new Date("2026-08-31T12:00:00"), "Journals/Daily")).toBe(
      "Journals/Daily/2026-08-31.md",
    );
  });

  it.each(["/Users/ar/Diary", "../Diary", "Journals/../Diary", "C:\\Diary"])(
    "rejects a non-relative directory %s",
    (input) => {
      expect(() => resolver.normalizeDiaryDirectory(input)).toThrow();
    },
  );

  it("restores a normalized saved directory after restart", () => {
    expect(settings.normalizeSettings({ diaryDirectory: " Journal " })).toEqual({
      diaryDirectory: "Journal",
    });
  });

  it("rejects a diary directory that resolves outside the Vault root", async () => {
    const vault = {
      adapter: {
        getBasePath: () => "/Users/ar/obsidian-vault",
        getFilePath: (path: string) => `/Users/ar/link-target/${path}`,
      },
    } as unknown as Vault;
    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).rejects.toThrow(
      "Diary directory must resolve inside the Vault root.",
    );
  });

  it("accepts a desktop adapter path resolving inside the Vault root", async () => {
    const vault = {
      adapter: {
        getBasePath: () => "/Users/ar/obsidian-vault",
        getFilePath: (path: string) => `/Users/ar/obsidian-vault/${path}`,
      },
    } as unknown as Vault;
    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("gracefully skips symlink hardening checks on non-desktop adapters", async () => {
    const vault = {
      adapter: {},
    } as unknown as Vault;
    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });
});
