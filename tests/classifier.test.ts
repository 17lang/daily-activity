import { describe, expect, it } from "vitest";
import * as classifierModule from "../src/classifier";

type ClassifierApi = {
  classifyPath(path: string): "笔记" | "白板、画布与脑图" | undefined;
  shouldIgnorePath(path: string, diaryDirectory: string): boolean;
};

const classifier = classifierModule as unknown as ClassifierApi;

describe("activity classification", () => {
  it("classifies Markdown as a note", () => {
    expect(classifier.classifyPath("Projects/plan.md")).toBe("笔记");
  });

  it.each(["Boards/roadmap.canvas", "Boards/ideas.excalidraw", "Boards/ideas.excalidraw.md"])(
    "classifies %s as a board, canvas, or mind map",
    (path) => {
      expect(classifier.classifyPath(path)).toBe("白板、画布与脑图");
    },
  );

  it("does not classify unsupported formats", () => {
    expect(classifier.classifyPath("Boards/map.mindnode")).toBeUndefined();
  });

  it.each(["X0.Diary/2026-08-31.md", "00index/tag-note.md", "X1.Knomo/index.md", "X2.Archived/script.md"])(
    "ignores generated or protected path %s",
    (path) => {
      expect(classifier.shouldIgnorePath(path, "X0.Diary")).toBe(true);
    },
  );
});
