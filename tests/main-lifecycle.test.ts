import { describe, expect, it, vi } from "vitest";
import DailyActivityPlugin from "../main.ts";

describe("plugin lifecycle", () => {
  it("releases the scheduler when the plugin is unloaded", () => {
    const plugin = Object.create(DailyActivityPlugin.prototype) as DailyActivityPlugin;
    const stop = vi.fn();
    (plugin as unknown as { scheduler: { stop: () => void } | undefined }).scheduler = { stop };

    plugin.onunload();

    expect(stop).toHaveBeenCalledOnce();
    expect((plugin as unknown as { scheduler: unknown }).scheduler).toBeUndefined();
  });
});
