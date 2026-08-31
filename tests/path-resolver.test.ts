import { afterEach, describe, expect, it } from "vitest";
import { rm, mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const tempRoots: string[] = [];

async function createTempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `daily-activity-${prefix}-`));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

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

  it("allows a desktop adapter target that resolves inside the Vault real path", async () => {
    const root = await createTempRoot("inside");
    const vaultRoot = join(root, "vault");
    const diaryPath = join(vaultRoot, "X0.Diary");
    await mkdir(vaultRoot, { recursive: true });
    await mkdir(diaryPath, { recursive: true });

    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: (path: string) => join(vaultRoot, path),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("rejects a desktop adapter target that resolves outside the Vault root", async () => {
    const root = await createTempRoot("outside");
    const vaultRoot = join(root, "vault");
    const outsideRoot = join(root, "outside");
    await mkdir(vaultRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });

    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: () => join(outsideRoot, "X0.Diary"),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).rejects.toThrow(
      "Diary directory must resolve inside the Vault root.",
    );
  });

  it("rejects a desktop adapter where a Vault-relative path resolves via symlink to outside", async () => {
    const root = await createTempRoot("symlink");
    const vaultRoot = join(root, "vault");
    const outsideRoot = join(root, "outside");
    await mkdir(vaultRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    const linkPath = join(vaultRoot, "outside-link");
    await symlink(outsideRoot, linkPath, "dir");

    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: () => join(vaultRoot, "outside-link"),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "outside-link")).rejects.toThrow(
      "Diary directory must resolve inside the Vault root.",
    );
  });

  it("fails closed when Vault real root cannot be resolved", async () => {
    const root = await createTempRoot("no-realpath");
    const vaultRoot = join(root, "missing");
    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: (path: string) => join(vaultRoot, path),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).rejects.toThrow(
      "Cannot resolve Vault real root path for safety check",
    );
  });

  it("does not perform desktop realpath hardening for non-desktop adapters", async () => {
    const vault = {
      adapter: {},
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });
});
