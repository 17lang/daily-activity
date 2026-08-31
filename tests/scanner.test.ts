import { describe, expect, it } from "vitest";
import * as scannerModule from "../src/scanner";

type ScanFile = { path: string; mtime: number; content?: string };
type ScanState = { initialized?: boolean; files?: Record<string, unknown> };
type ScannerApi = {
  scanFiles(
    files: ScanFile[],
    state: ScanState,
    now: Date,
  ): { baselineCreated: boolean; state: ScanState; notes: ScanFile[]; boards: ScanFile[]; taskTransitions: unknown[] };
};

const scanner = scannerModule as unknown as ScannerApi;
const yesterday = new Date("2026-08-30T09:00:00").getTime();
const today = new Date("2026-08-31T09:00:00").getTime();
const now = new Date("2026-08-31T12:30:00");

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
});
