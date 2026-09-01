import { afterEach, describe, expect, it, vi } from "vitest";
import esbuild from "esbuild";
import { rm, mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
  normalizeSettings(input: { diaryDirectory?: string } | undefined): typeof settingsModule.DEFAULT_SETTINGS;
};

const resolver = resolverModule as unknown as ResolverApi;
const settings = settingsModule as unknown as SettingsApi;
const tempRoots: string[] = [];

async function createTempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `daily-activity-${prefix}-`));
  tempRoots.push(root);
  return root;
}

async function createTmpVaultRoot(prefix: string): Promise<{ virtualVaultRoot: string; realVaultRoot: string }> {
  const root = await mkdtemp(join("/tmp", `daily-activity-${prefix}-`));
  tempRoots.push(root);
  const virtualVaultRoot = join(root, "vault");
  await mkdir(virtualVaultRoot, { recursive: true });
  return {
    virtualVaultRoot,
    realVaultRoot: await realpath(virtualVaultRoot),
  };
}

function installRuntimeRequire(): void {
  vi.stubGlobal("require", createRequire(import.meta.url));
}

afterEach(async () => {
  vi.unstubAllGlobals();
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
      ...settingsModule.DEFAULT_SETTINGS,
      diaryDirectory: "Journal",
    });
  });

  it("allows a desktop adapter target that resolves inside the Vault real path", async () => {
    installRuntimeRequire();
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

  it("allows a pending default diary directory when /tmp and /private/tmp aliases differ", async () => {
    installRuntimeRequire();
    const { virtualVaultRoot, realVaultRoot } = await createTmpVaultRoot("tmp-pending");
    const vault = {
      adapter: {
        getBasePath: () => realVaultRoot,
        getFilePath: (path: string) => join(virtualVaultRoot, path),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("allows an existing default diary directory when /tmp and /private/tmp aliases differ", async () => {
    installRuntimeRequire();
    const { virtualVaultRoot, realVaultRoot } = await createTmpVaultRoot("tmp-existing");
    await mkdir(join(virtualVaultRoot, "X0.Diary"), { recursive: true });
    const vault = {
      adapter: {
        getBasePath: () => realVaultRoot,
        getFilePath: (path: string) => join(virtualVaultRoot, path),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("allows a pending default diary directory when the desktop adapter returns a file URL target", async () => {
    installRuntimeRequire();
    const { virtualVaultRoot, realVaultRoot } = await createTmpVaultRoot("file-url-pending");
    const vault = {
      adapter: {
        getBasePath: () => realVaultRoot,
        getFilePath: (path: string) => pathToFileURL(join(virtualVaultRoot, path)).href,
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("allows an existing default diary directory when the desktop adapter returns a file URL target", async () => {
    installRuntimeRequire();
    const { virtualVaultRoot, realVaultRoot } = await createTmpVaultRoot("file-url-existing");
    await mkdir(join(virtualVaultRoot, "X0.Diary"), { recursive: true });
    const vault = {
      adapter: {
        getBasePath: () => realVaultRoot,
        getFilePath: (path: string) => pathToFileURL(join(virtualVaultRoot, path)).href,
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("fails closed when the desktop adapter returns a non-file URL target", async () => {
    installRuntimeRequire();
    const root = await createTempRoot("non-file-url");
    const vaultRoot = join(root, "vault");
    await mkdir(vaultRoot, { recursive: true });
    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: () => "app://vault/X0.Diary",
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).rejects.toThrow(
      "Desktop adapter returned a non-file URL for diary directory.",
    );
  });

  it("rejects a desktop adapter target that resolves outside the Vault root", async () => {
    installRuntimeRequire();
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
    installRuntimeRequire();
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

  it("rejects a desktop adapter where a nested Vault-relative path escapes through symlink", async () => {
    installRuntimeRequire();
    const root = await createTempRoot("nested-symlink");
    const vaultRoot = join(root, "vault");
    const outsideRoot = join(root, "outside");
    await mkdir(join(vaultRoot, "Links"), { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await symlink(outsideRoot, join(vaultRoot, "Links", "Escape"), "dir");

    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: (path: string) => join(vaultRoot, path),
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "Links/Escape/X0.Diary")).rejects.toThrow(
      "Diary directory must resolve inside the Vault root.",
    );
  });

  it("fails closed when Vault real root cannot be resolved", async () => {
    installRuntimeRequire();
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

  it("fails closed for desktop adapters when runtime file-system APIs are unavailable", async () => {
    vi.stubGlobal("require", () => {
      throw new Error("require unavailable");
    });
    const vault = {
      adapter: {
        getBasePath: () => "/vault",
        getFilePath: (path: string) => `/vault/${path}`,
      },
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).rejects.toThrow(
      "Desktop file-system safety check is unavailable",
    );
  });

  it("does not perform desktop realpath hardening for non-desktop adapters", async () => {
    const vault = {
      adapter: {},
    } as unknown as Vault;

    await expect(ensureDiaryDirectorySafe(vault, "X0.Diary")).resolves.toBeUndefined();
  });

  it("does not include unsupported node: module specifiers in the production bundle", async () => {
    const result = await esbuild.build({
      entryPoints: ["main.ts"],
      bundle: true,
      external: ["obsidian"],
      platform: "node",
      format: "cjs",
      target: "es2018",
      write: false,
    });
    const bundle = result.outputFiles[0].text;

    expect(bundle).not.toContain("node:fs/promises");
    expect(bundle).not.toContain("node:path");
  });
});
