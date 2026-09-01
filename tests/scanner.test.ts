import { describe, expect, it } from "vitest";
import * as scannerModule from "../src/scanner";

type ScanFile = { path: string; mtime: number; content?: string };
type ScanState = { initialized?: boolean; files?: Record<string, unknown> };
type FolderFilter = { mode: "whitelist" | "blacklist"; whitelistFolders: string[]; blacklistFolders: string[] };
type ScannerApi = {
  scanFiles(
    files: ScanFile[],
    state: ScanState,
    now: Date,
    diaryDirectory?: string,
    folderFilter?: FolderFilter,
  ): { baselineCreated: boolean; state: ScanState; notes: ScanFile[]; boards: ScanFile[]; taskTransitions: unknown[] };
};

const scanner = scannerModule as unknown as ScannerApi;
const yesterday = new Date("2026-08-30T09:00:00").getTime();
const today = new Date("2026-08-31T09:00:00").getTime();
const now = new Date("2026-08-31T12:30:00");
const laterToday = new Date("2026-08-31T13:00:00").getTime();

describe("Vault scan state", () => {
  it("creates a first-run baseline without reporting existing files as activity", () => {
    const result = scanner.scanFiles(
      [
        { path: "Notes/existing.md", mtime: yesterday, content: "- [ ] Existing task" },
        { path: "Boards/old.canvas", mtime: yesterday },
      ],
      {},
      now,
    );
    expect(result.baselineCreated).toBe(true);
    expect(result.notes).toEqual([]);
    expect(result.boards).toEqual([]);
    expect(result.taskTransitions).toEqual([]);
  });

  it("includes note and board files modified earlier on the same local day during first baseline", () => {
    const result = scanner.scanFiles(
      [
        { path: "Notes/morning.md", mtime: today, content: "Morning work" },
        { path: "Boards/morning.canvas", mtime: today },
        { path: "Notes/yesterday.md", mtime: yesterday, content: "Old work" },
        { path: "Notes/future.md", mtime: laterToday, content: "Clock skew" },
      ],
      {},
      now,
    );

    expect(result.baselineCreated).toBe(true);
    expect(result.notes.map((file) => file.path)).toEqual(["Notes/morning.md"]);
    expect(result.boards.map((file) => file.path)).toEqual(["Boards/morning.canvas"]);
  });

  it("does not infer task transitions during first baseline", () => {
    const result = scanner.scanFiles(
      [{ path: "Tasks/release.md", mtime: today, content: "- [x] Review" }],
      {},
      now,
    );

    expect(result.notes.map((file) => file.path)).toEqual(["Tasks/release.md"]);
    expect(result.taskTransitions).toEqual([]);
  });

  it("records changed notes and known board formats after the baseline", () => {
    const baseline = scanner.scanFiles([{ path: "Notes/plan.md", mtime: yesterday, content: "Plan" }], {}, now);
    const result = scanner.scanFiles(
      [
        { path: "Notes/plan.md", mtime: today, content: "Plan updated" },
        { path: "Boards/roadmap.canvas", mtime: today },
      ],
      baseline.state,
      now,
    );
    expect(result.notes.map((file) => file.path)).toEqual(["Notes/plan.md"]);
    expect(result.boards.map((file) => file.path)).toEqual(["Boards/roadmap.canvas"]);
  });

  it("puts checkbox marker changes only in task-status activity", () => {
    const baseline = scanner.scanFiles(
      [{ path: "Tasks/release.md", mtime: yesterday, content: "- [ ] Review" }],
      {},
      now,
    );
    const result = scanner.scanFiles(
      [{ path: "Tasks/release.md", mtime: today, content: "- [/] Review" }],
      baseline.state,
      now,
    );
    expect(result.notes).toEqual([]);
    expect(result.taskTransitions).toEqual([
      { path: "Tasks/release.md", key: "Review", from: " ", to: "/" },
    ]);
  });

  it("excludes diary and generated directories from scan state and output", () => {
    const result = scanner.scanFiles(
      [{ path: "X0.Diary/2026-08-31.md", mtime: today, content: "Diary" }],
      { initialized: true, files: {} },
      now,
    );
    expect(result.notes).toEqual([]);
    expect(result.state.files).toEqual({});
  });

  it("excludes the diary directory during first baseline backfill", () => {
    const result = scanner.scanFiles(
      [
        { path: "X0.Diary/2026-08-31.md", mtime: today, content: "Diary" },
        { path: "Notes/morning.md", mtime: today, content: "Morning work" },
      ],
      {},
      now,
    );

    expect(result.notes.map((file) => file.path)).toEqual(["Notes/morning.md"]);
    expect(result.state.files?.["X0.Diary/2026-08-31.md"]).toBeUndefined();
  });

  it("keeps an empty whitelist as full-vault scan while still excluding the diary directory", () => {
    const result = scanner.scanFiles(
      [
        { path: "Projects/a.md", mtime: today, content: "A" },
        { path: "X0.Diary/2026-08-31.md", mtime: today, content: "Diary" },
      ],
      {},
      now,
      "X0.Diary",
      { mode: "whitelist", whitelistFolders: [], blacklistFolders: ["Projects"] },
    );

    expect(result.notes.map((file) => file.path)).toEqual(["Projects/a.md"]);
    expect(result.state.files?.["X0.Diary/2026-08-31.md"]).toBeUndefined();
  });

  it("limits scanning to whitelisted folders and descendants", () => {
    const result = scanner.scanFiles(
      [
        { path: "Projects/Alpha/a.md", mtime: today, content: "A" },
        { path: "Projects/Beta/b.md", mtime: today, content: "B" },
        { path: "Archive/old.md", mtime: today, content: "Old" },
      ],
      {},
      now,
      "X0.Diary",
      { mode: "whitelist", whitelistFolders: ["Projects/Alpha"], blacklistFolders: ["Archive"] },
    );

    expect(result.notes.map((file) => file.path)).toEqual(["Projects/Alpha/a.md"]);
    expect(result.state.files?.["Archive/old.md"]).toBeUndefined();
  });

  it("treats the vault root in whitelist as full-vault scan with fixed exclusions", () => {
    const result = scanner.scanFiles(
      [
        { path: "Projects/a.md", mtime: today, content: "A" },
        { path: "Boards/map.canvas", mtime: today },
        { path: "X0.Diary/2026-08-31.md", mtime: today, content: "Diary" },
      ],
      {},
      now,
      "X0.Diary",
      { mode: "whitelist", whitelistFolders: [""], blacklistFolders: ["Projects"] },
    );

    expect(result.notes.map((file) => file.path)).toEqual(["Projects/a.md"]);
    expect(result.boards.map((file) => file.path)).toEqual(["Boards/map.canvas"]);
    expect(result.state.files?.["X0.Diary/2026-08-31.md"]).toBeUndefined();
  });

  it("keeps an empty blacklist as full-vault scan and excludes blacklisted descendants when present", () => {
    const full = scanner.scanFiles(
      [
        { path: "Projects/a.md", mtime: today, content: "A" },
        { path: "Archive/old.md", mtime: today, content: "Old" },
      ],
      {},
      now,
      "X0.Diary",
      { mode: "blacklist", whitelistFolders: ["Projects"], blacklistFolders: [] },
    );
    const filtered = scanner.scanFiles(
      [
        { path: "Projects/a.md", mtime: today, content: "A" },
        { path: "Archive/old.md", mtime: today, content: "Old" },
      ],
      {},
      now,
      "X0.Diary",
      { mode: "blacklist", whitelistFolders: [], blacklistFolders: ["Archive"] },
    );

    expect(full.notes.map((file) => file.path)).toEqual(["Projects/a.md", "Archive/old.md"]);
    expect(filtered.notes.map((file) => file.path)).toEqual(["Projects/a.md"]);
    expect(filtered.state.files?.["Archive/old.md"]).toBeUndefined();
  });

  it("applies folder filtering before task transition detection", () => {
    const baseline = scanner.scanFiles(
      [
        { path: "Projects/task.md", mtime: yesterday, content: "- [ ] Keep" },
        { path: "Archive/task.md", mtime: yesterday, content: "- [ ] Ignore" },
      ],
      {},
      now,
    );
    const result = scanner.scanFiles(
      [
        { path: "Projects/task.md", mtime: today, content: "- [x] Keep" },
        { path: "Archive/task.md", mtime: today, content: "- [x] Ignore" },
      ],
      baseline.state,
      now,
      "X0.Diary",
      { mode: "whitelist", whitelistFolders: ["Projects"], blacklistFolders: [] },
    );

    expect(result.taskTransitions).toEqual([
      { path: "Projects/task.md", key: "Keep", from: " ", to: "x" },
    ]);
    expect(result.state.files?.["Archive/task.md"]).toBeUndefined();
  });
});
