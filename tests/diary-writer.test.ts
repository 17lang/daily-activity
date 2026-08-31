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
    notes: Array<{ path: string; time: string }>;
    boards: Array<{ path: string; time: string }>;
    taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
  }): string;
  replaceManagedBlock(existing: string, block: string): string;
  writeTodayManagedBlock(
    vault: Vault,
    date: Date,
    diaryDirectory: string,
    input: {
      notes: Array<{ path: string; time: string }>;
      boards: Array<{ path: string; time: string }>;
      taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
    },
  ): Promise<void>;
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
