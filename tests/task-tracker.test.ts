import { describe, expect, it } from "vitest";
import * as taskModule from "../src/task-tracker";

type TaskApi = {
  snapshotTaskMarkers(text: string): Record<string, " " | "/" | "x" | "-">;
  diffTaskMarkers(
    previous: Record<string, " " | "/" | "x" | "-">,
    next: Record<string, " " | "/" | "x" | "-">,
  ): Array<{ key: string; from: " " | "/" | "x" | "-"; to: " " | "/" | "x" | "-" }>;
};

const tasks = taskModule as unknown as TaskApi;

describe("native Markdown task status transitions", () => {
  it("records a checkbox marker change with the old and new markers", () => {
    const before = tasks.snapshotTaskMarkers("- [ ] Ship the foundation");
    const after = tasks.snapshotTaskMarkers("- [x] Ship the foundation");
    expect(tasks.diffTaskMarkers(before, after)).toEqual([
      { key: "Ship the foundation", from: " ", to: "x" },
    ]);
  });

  it.each(["/", "x", "-"] as const)("supports the %s marker", (marker) => {
    const before = tasks.snapshotTaskMarkers("- [ ] Review release");
    const after = tasks.snapshotTaskMarkers(`- [${marker}] Review release`);
    expect(tasks.diffTaskMarkers(before, after)).toEqual([
      { key: "Review release", from: " ", to: marker },
    ]);
  });

  it("does not treat task creation, deletion, or text edits as a status transition", () => {
    const before = tasks.snapshotTaskMarkers("- [ ] Keep\n- [ ] Rename me");
    const after = tasks.snapshotTaskMarkers("- [ ] Keep\n- [ ] Renamed\n- [x] New task");
    expect(tasks.diffTaskMarkers(before, after)).toEqual([]);
  });
});
