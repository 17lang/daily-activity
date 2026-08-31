import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TFile, type Vault } from "obsidian";
import * as writerModule from "../src/diary-writer";

type WriterApi = {
  DIARY_MARK_BEGIN: string;
  DIARY_MARK_END: string;
  renderManagedBlock(input: {
    notes: Array<{ path: string; mtime?: number; time: string }>;
    boards: Array<{ path: string; mtime?: number; time: string }>;
    taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
  }): string;
  replaceManagedBlock(existing: string, block: string): string;
  writeTodayManagedBlock(
    vault: Vault,
    date: Date,
    diaryDirectory: string,
    input: {
      notes: Array<{ path: string; mtime?: number; time: string }>;
      boards: Array<{ path: string; mtime?: number; time: string }>;
      taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
    },
  ): Promise<void>;
  mergeDiaryBlockInputs(
    existing: {
      notes: Array<{ path: string; mtime?: number; time: string }>;
      boards: Array<{ path: string; mtime?: number; time: string }>;
      taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
    } | undefined,
    incoming: {
      notes: Array<{ path: string; mtime?: number; time: string }>;
      boards: Array<{ path: string; mtime?: number; time: string }>;
      taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
    },
  ): {
    notes: Array<{ path: string; mtime?: number; time: string }>;
    boards: Array<{ path: string; mtime?: number; time: string }>;
    taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
  };
};

const writer = writerModule as unknown as WriterApi;
const tempRoots: string[] = [];

function fileFor(path: string): TFile {
  const file = new TFile();
  return Object.assign(file, { path });
}

async function createTempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `daily-activity-writer-${prefix}-`));
  tempRoots.push(root);
  return root;
}

function createMemoryVault(vaultRoot: string, initialFiles: Record<string, string>) {
  const files = new Map(Object.entries(initialFiles));
  const folders = new Set<string>();
  const vault = {
    adapter: {
      getBasePath: () => vaultRoot,
      getFilePath: (path: string) => join(vaultRoot, path),
    },
    getAbstractFileByPath: (path: string) => {
      if (files.has(path)) {
        return fileFor(path);
      }
      if (folders.has(path)) {
        return { path };
      }
      return null;
    },
    createFolder: async (path: string) => {
      folders.add(path);
      await mkdir(join(vaultRoot, path), { recursive: true });
    },
    create: async (path: string, content: string) => {
      files.set(path, content);
      return fileFor(path);
    },
    process: async (file: TFile, update: (content: string) => string) => {
      files.set(file.path, update(files.get(file.path) ?? ""));
    },
  } as unknown as Vault;

  return { vault, files };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("daily managed block", () => {
  it("renders exactly the three first-release categories without an opened-but-untouched state", () => {
    const block = writer.renderManagedBlock({
      notes: [{ path: "Notes/plan.md", time: "12:30" }],
      boards: [{ path: "Boards/roadmap.canvas", time: "12:30" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " ", to: "x" }],
    });
    expect(block).toContain("### 笔记");
    expect(block).toContain("### 白板、画布与脑图");
    expect(block).toContain("### 任务状态相关变动");
    expect(block).toContain("[ ] → [x]");
    expect(block).not.toContain("只打开");
    expect(block).not.toContain("👀");
  });

  it("replaces only its own block and is idempotent", () => {
    const block = writer.renderManagedBlock({ notes: [], boards: [], taskTransitions: [] });
    const existing = `# 2026-08-31\n\nMy own text\n\n${writer.DIARY_MARK_BEGIN}\nold\n${writer.DIARY_MARK_END}\n\nTail`;
    const updated = writer.replaceManagedBlock(existing, block);
    expect(updated).toContain("My own text");
    expect(updated).toContain("Tail");
    expect(updated.match(new RegExp(writer.DIARY_MARK_BEGIN, "g"))?.length).toBe(1);
    expect(writer.replaceManagedBlock(updated, block)).toBe(updated);
  });

  it("replaces legacy begin marker variants and removes duplicate managed blocks", () => {
    const block = writer.renderManagedBlock({ notes: [{ path: "Notes/legacy.md", time: "12:30" }], boards: [], taskTransitions: [] });
    const legacyBlock = `<!-- daily-activity:begin -- note from previous release -->\nold\n<!-- daily-activity:end -->`;
    const existing = `# 2026-08-31\n\nBefore block\n\n${legacyBlock}\n\n手写说明\n\n${legacyBlock}\n`;
    const updated = writer.replaceManagedBlock(existing, block);
    expect(updated).toContain("Before block");
    expect(updated).toContain("手写说明");
    expect(updated).toContain(block);
    expect(updated.match(new RegExp(writer.DIARY_MARK_BEGIN, "g"))?.length).toBe(1);
    expect(updated.match(new RegExp("old", "g"))).toEqual(null);
  });

  it("keeps existing same-day activity when a later scan has no new items", async () => {
    vi.stubGlobal("require", createRequire(import.meta.url));
    const vaultRoot = await createTempRoot("same-day-zero");
    await mkdir(vaultRoot, { recursive: true });
    const path = "X0.Diary/2026-08-31.md";
    const existingBlock = writer.renderManagedBlock({
      notes: [{ path: "Notes/plan.md", time: "09:10" }],
      boards: [{ path: "Boards/roadmap.canvas", time: "09:12" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " ", to: "x" }],
    });
    const { vault, files } = createMemoryVault(vaultRoot, {
      [path]: `# 2026-08-31\n\n用户手写前文\n\n${existingBlock}\n\n用户手写尾注\n`,
    });

    await writer.writeTodayManagedBlock(
      vault,
      new Date("2026-08-31T12:30:00"),
      "X0.Diary",
      { notes: [], boards: [], taskTransitions: [] },
    );

    const updated = files.get(path) ?? "";
    expect(updated).toContain("用户手写前文");
    expect(updated).toContain("用户手写尾注");
    expect(updated).toContain("- 09:10 [[Notes/plan]]");
    expect(updated).toContain("- 09:12 [[Boards/roadmap.canvas]]");
    expect(updated).toContain("- [[Tasks/release]] · Review · [ ] → [x]");
  });

  it("accumulates new same-day activity and deduplicates by stable category keys", async () => {
    vi.stubGlobal("require", createRequire(import.meta.url));
    const vaultRoot = await createTempRoot("same-day-merge");
    await mkdir(vaultRoot, { recursive: true });
    const path = "X0.Diary/2026-08-31.md";
    const existingBlock = writer.renderManagedBlock({
      notes: [{ path: "Notes/plan.md", time: "09:10" }],
      boards: [{ path: "Boards/roadmap.canvas", time: "09:12" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " ", to: "x" }],
    });
    const { vault, files } = createMemoryVault(vaultRoot, {
      [path]: `# 2026-08-31\n\n${existingBlock}\n`,
    });

    await writer.writeTodayManagedBlock(
      vault,
      new Date("2026-08-31T12:30:00"),
      "X0.Diary",
      {
        notes: [
          { path: "Notes/plan.md", time: "10:05" },
          { path: "Notes/new.md", time: "10:06" },
        ],
        boards: [{ path: "Boards/roadmap.canvas", time: "09:12" }],
        taskTransitions: [
          { path: "Tasks/release.md", key: "Review", from: " ", to: "x" },
          { path: "Tasks/release.md", key: "Review", from: "x", to: " " },
        ],
      },
    );

    const updated = files.get(path) ?? "";
    expect(updated).toContain("- 10:05 [[Notes/plan]]");
    expect(updated).not.toContain("- 09:10 [[Notes/plan]]");
    expect(updated).toContain("- 10:06 [[Notes/new]]");
    expect(updated.match(/Boards\/roadmap\.canvas/g)?.length).toBe(1);
    expect(updated.match(/Review · \[ \] → \[x]/g)?.length).toBe(1);
    expect(updated.match(/Review · \[x] → \[ ]/g)?.length).toBe(1);
  });

  it("writes the managed block to the default desktop diary directory without node: dynamic imports", async () => {
    vi.stubGlobal("require", createRequire(import.meta.url));
    const vaultRoot = await createTempRoot("default");
    await mkdir(vaultRoot, { recursive: true });
    const files = new Map<string, string>();
    const folders = new Set<string>();
    const vault = {
      adapter: {
        getBasePath: () => vaultRoot,
        getFilePath: (path: string) => join(vaultRoot, path),
      },
      getAbstractFileByPath: (path: string) => {
        if (files.has(path)) {
          return fileFor(path);
        }
        if (folders.has(path)) {
          return { path };
        }
        return null;
      },
      createFolder: async (path: string) => {
        folders.add(path);
        await mkdir(join(vaultRoot, path), { recursive: true });
      },
      create: async (path: string, content: string) => {
        files.set(path, content);
        const diskPath = join(vaultRoot, path);
        await mkdir(dirname(diskPath), { recursive: true });
        await writeFile(diskPath, content, "utf8");
        return fileFor(path);
      },
    } as unknown as Vault;

    await writer.writeTodayManagedBlock(
      vault,
      new Date("2026-08-31T20:40:00"),
      "X0.Diary",
      {
        notes: [{ path: "2026-08-31-托尔斯泰.md", time: "20:40" }],
        boards: [],
        taskTransitions: [],
      },
    );

    expect(files.get("X0.Diary/2026-08-31.md")).toContain(writer.DIARY_MARK_BEGIN);
    expect(files.get("X0.Diary/2026-08-31.md")).toContain("[[2026-08-31-托尔斯泰]]");
  });
});

describe("managed block board dedupe regressions", () => {
  it("does not duplicate an existing .excalidraw.md board when the rendered link omits .md", async () => {
    const root = await createTempRoot("excalidraw-md-dedupe");
    await mkdir(join(root, "X0.Diary"), { recursive: true });
    const existingBlock = writer.renderManagedBlock({
      notes: [],
      boards: [{ path: "Boards/清晨脑图.excalidraw.md", mtime: 100, time: "06:25" }],
      taskTransitions: [],
    });
    const { vault, files } = createMemoryVault(root, {
      "X0.Diary/2026-09-01.md": `# 2026-09-01\n\n用户手写开头\n\n${existingBlock}\n\n用户手写结尾\n`,
    });

    await writer.writeTodayManagedBlock(vault, new Date("2026-09-01T06:30:00"), "X0.Diary", {
      notes: [],
      boards: [{ path: "Boards/清晨脑图.excalidraw.md", mtime: 100, time: "06:25" }],
      taskTransitions: [],
    });

    const content = files.get("X0.Diary/2026-09-01.md") ?? "";
    expect(content).toContain("用户手写开头");
    expect(content).toContain("用户手写结尾");
    expect(content.match(/- 06:25 \[\[Boards\/清晨脑图\.excalidraw]]/g)).toHaveLength(1);
  });

  it("renders canvas, excalidraw, and excalidraw markdown boards in the board category", () => {
    const block = writer.renderManagedBlock({
      notes: [],
      boards: [
        { path: "Boards/plan.canvas", mtime: 1, time: "06:20" },
        { path: "Boards/sketch.excalidraw", mtime: 2, time: "06:21" },
        { path: "Boards/mindmap.excalidraw.md", mtime: 3, time: "06:22" },
      ],
      taskTransitions: [],
    });

    expect(block).toContain("### 白板、画布与脑图");
    expect(block).toContain("[[Boards/plan.canvas]]");
    expect(block).toContain("[[Boards/sketch.excalidraw]]");
    expect(block).toContain("[[Boards/mindmap.excalidraw]]");
  });
});
