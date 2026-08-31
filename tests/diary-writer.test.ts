import { describe, expect, it } from "vitest";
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
};

const writer = writerModule as unknown as WriterApi;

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
});
