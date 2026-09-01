import { afterEach, describe, expect, it, vi } from "vitest";
import * as diaryWriter from "../src/diary-writer";
import * as scanner from "../src/scanner";
import { DEFAULT_SETTINGS, type DailyActivitySettings } from "../src/settings";
import DailyActivityPlugin from "../main.ts";
import { notices } from "./obsidian-stub";

type PluginInstance = DailyActivityPlugin & {
  saveData: (value: unknown) => Promise<void>;
  loadData: () => Promise<unknown>;
  settings: DailyActivitySettings;
};

interface PersistedPluginData {
  initialized: boolean;
  files: Record<string, { mtime: number }>;
  settings: DailyActivitySettings;
  scheduler?: unknown;
  _scanGeneration?: number;
  dailyActivity?: Record<string, {
    notes: Array<{ path: string; mtime: number; time: string }>;
    boards: Array<{ path: string; mtime: number; time: string }>;
    taskTransitions: Array<{ path: string; key: string; from: string; to: string }>;
  }>;
}

interface TestToken {
  active: boolean;
  generation: number;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (!predicate()) {
      if (Date.now() > deadline) {
        throw new Error("Timed out while waiting for condition");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  })();
}

function createPluginHarness(initialData?: Partial<PersistedPluginData>) {
  const plugin = Object.create(DailyActivityPlugin.prototype) as PluginInstance;
  const commands: Array<{ id: string; name: string; callback: () => unknown }> = [];
  const pluginState = plugin as unknown as {
    scanState: { initialized?: boolean; files?: Record<string, { mtime: number }> };
    schedulerState: Record<string, unknown>;
    scanStateGeneration: number;
    stateCommitQueues: Map<number, Promise<void>>;
    dailyActivityByDate: PersistedPluginData["dailyActivity"];
  };

  const persisted: PersistedPluginData[] = [];
  let onDisk: PersistedPluginData = {
    initialized: false,
    files: {},
    settings: DEFAULT_SETTINGS,
    _scanGeneration: 0,
    ...initialData,
  };
  let saveDataBehavior = async (value: unknown) => {
    const current = value as PersistedPluginData;
    onDisk = current;
    persisted.push(current);
  };

  const saveData = vi.fn(async (value: unknown) => {
    await saveDataBehavior(value);
  });
  const loadData = vi.fn(async () => onDisk);

  (plugin as unknown as { app: { vault: object } }).app = { vault: {} };
  (plugin as unknown as { addSettingTab: (tab: unknown) => void }).addSettingTab = vi.fn();
  (plugin as unknown as { addCommand: (command: unknown) => void }).addCommand = vi.fn((command) => {
    commands.push(command as { id: string; name: string; callback: () => unknown });
  });
  (plugin as unknown as { register: (callback: () => void) => void }).register = vi.fn();
  plugin.settings = DEFAULT_SETTINGS;
  pluginState.scanState = {
    initialized: onDisk.initialized,
    files: onDisk.files,
  };
  pluginState.schedulerState = {};
  pluginState.scanStateGeneration = onDisk._scanGeneration ?? 0;
  pluginState.stateCommitQueues = new Map();
  pluginState.dailyActivityByDate = onDisk.dailyActivity ?? {};
  plugin.saveData = saveData;
  plugin.loadData = loadData;

  return {
    plugin,
    commands,
    persisted,
    saveData,
    loadData,
    getOnDisk() {
      return onDisk;
    },
    setSaveDataBehavior(behavior: (value: unknown) => Promise<void>) {
      saveDataBehavior = behavior;
    },
  };
}

afterEach(() => {
  notices.splice(0, notices.length);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("plugin lifecycle", () => {
  it("releases the scheduler when the plugin is unloaded", () => {
    const plugin = Object.create(DailyActivityPlugin.prototype) as {
      onunload: () => void;
      scheduler?: { stop: () => void } | undefined;
    };
    const stop = vi.fn();
    (plugin as unknown as { scheduler?: { stop: () => void } }).scheduler = { stop };

    plugin.onunload();

    expect(stop).toHaveBeenCalledOnce();
    expect(plugin.scheduler).toBeUndefined();
  });

  it("does not expose raw filesystem details in the manual scan failure notice", async () => {
    const { plugin } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
    });
    const rawError = new Error("realpath failed for /Users/ar/private/vault/X0.Diary: lstat EACCES");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(scanner, "scanVault").mockRejectedValue(rawError);

    await expect((plugin as unknown as { runScan: Function }).runScan("manual")).rejects.toBe(rawError);

    expect(notices).toEqual(["Daily Activity scan failed. See the developer console for details."]);
    expect(notices[0]).not.toContain("/Users/ar/private");
    expect(notices[0]).not.toContain("realpath");
    expect(notices[0]).not.toContain("lstat");
    expect(consoleError).toHaveBeenCalledWith("Daily Activity scan failed", rawError);
  });

  it("handles manual command failures at the command boundary without an unhandled rejection", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T08:00:00"));
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const { plugin, commands, saveData } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
      scheduler: { lastAutomaticRunDate: "2026-08-31" },
      _scanGeneration: 1,
    });
    const rawError = new Error("realpath failed for /Users/ar/private/vault/X0.Diary: lstat EACCES");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(scanner, "scanVault").mockRejectedValue(rawError);
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };

    await (plugin as unknown as { onload: () => Promise<void> }).onload();
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      const command = commands.find((candidate) => candidate.id === "scan-daily-activity-now");
      expect(command).toBeDefined();

      const returned = command?.callback();
      await Promise.resolve();
      await Promise.resolve();

      expect(returned).toBeUndefined();
      expect(notices).toEqual(["Daily Activity scan failed. See the developer console for details."]);
      expect(consoleError).toHaveBeenCalledWith("Daily Activity scan failed", rawError);
      expect(unhandledRejections).toEqual([]);
      expect(saveData).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
      (plugin as unknown as { onunload: () => void }).onunload();
    }
  });

  it("commits the first automatic scan after restarting with a persisted generation greater than one", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T13:00:00"));
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const { plugin, persisted, getOnDisk } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
      scheduler: {},
      _scanGeneration: 7,
    });
    const result = {
      baselineCreated: false,
      state: { initialized: true, files: { latest: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const scanVault = vi.spyOn(scanner, "scanVault").mockResolvedValue(result);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { onload: () => Promise<void> }).onload();
    (plugin as unknown as { onunload: () => void }).onunload();

    expect(scanVault).toHaveBeenCalledOnce();
    expect(writeTodayManagedBlock).toHaveBeenCalledOnce();
    expect(persisted).toHaveLength(2);
    expect(getOnDisk()._scanGeneration).toBe(8);
    expect(getOnDisk().files).toMatchObject(result.state.files);
    expect(getOnDisk().scheduler).toMatchObject({ lastAutomaticRunDate: "2026-08-31" });
  });

  it("preserves generation after manual scan and allows the next restarted automatic scan to commit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T13:00:00"));
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const manualResult = {
      baselineCreated: false,
      state: { initialized: true, files: { manual: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const automaticResult = {
      baselineCreated: false,
      state: { initialized: true, files: { automatic: { mtime: 3 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const scanVault = vi.spyOn(scanner, "scanVault")
      .mockResolvedValueOnce(manualResult)
      .mockResolvedValueOnce(automaticResult);
    vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    const manualHarness = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
      scheduler: {},
      _scanGeneration: 6,
    });
    await (manualHarness.plugin as unknown as { runScan: Function }).runScan("manual");

    expect(manualHarness.getOnDisk()._scanGeneration).toBe(6);
    expect(manualHarness.getOnDisk().files).toMatchObject(manualResult.state.files);

    const restartedHarness = createPluginHarness(manualHarness.getOnDisk());
    await (restartedHarness.plugin as unknown as { onload: () => Promise<void> }).onload();
    (restartedHarness.plugin as unknown as { onunload: () => void }).onunload();

    expect(scanVault).toHaveBeenCalledTimes(2);
    expect(restartedHarness.getOnDisk()._scanGeneration).toBe(7);
    expect(restartedHarness.getOnDisk().files).toMatchObject(automaticResult.state.files);
    expect(restartedHarness.getOnDisk().scheduler).toMatchObject({ lastAutomaticRunDate: "2026-08-31" });
  });

  it("writes same-day file activity found during first baseline and keeps it on zero-delta rescan", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T12:30:00"));
    const { plugin, getOnDisk } = createPluginHarness();
    const baselineResult = {
      baselineCreated: true,
      state: { initialized: true, files: { morning: { mtime: 2 } } },
      notes: [{ path: "Notes/morning.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/morning.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [],
    };
    const rescanResult = {
      baselineCreated: false,
      state: { initialized: true, files: { morning: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    vi.spyOn(scanner, "scanVault")
      .mockResolvedValueOnce(baselineResult)
      .mockResolvedValueOnce(rescanResult);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { runScan: Function }).runScan("manual");
    await (plugin as unknown as { runScan: Function }).runScan("manual");

    const expectedActivity = {
      notes: [{ path: "Notes/morning.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/morning.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [],
    };
    expect(writeTodayManagedBlock).toHaveBeenCalledTimes(2);
    expect(writeTodayManagedBlock.mock.calls[0][3]).toEqual(expectedActivity);
    expect(writeTodayManagedBlock.mock.calls[1][3]).toEqual(expectedActivity);
    expect(getOnDisk().dailyActivity?.["2026-08-31"]).toEqual(expectedActivity);
  });

  it("keeps baseline-only behavior when first baseline has no same-day activity", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T12:30:00"));
    const { plugin, getOnDisk } = createPluginHarness();
    const baselineResult = {
      baselineCreated: true,
      state: { initialized: true, files: { old: { mtime: 1 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    vi.spyOn(scanner, "scanVault").mockResolvedValue(baselineResult);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { runScan: Function }).runScan("manual");

    expect(writeTodayManagedBlock).not.toHaveBeenCalled();
    expect(getOnDisk().files).toMatchObject(baselineResult.state.files);
    expect(getOnDisk().dailyActivity).toEqual({});
  });

  it("restores persisted same-day activity after restart and keeps it on zero-delta scan", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T13:00:00"));
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const persistedActivity = {
      notes: [{ path: "Notes/morning.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/morning.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [],
    };
    const { plugin } = createPluginHarness({
      initialized: true,
      files: { morning: { mtime: 2 } },
      scheduler: {},
      _scanGeneration: 4,
      dailyActivity: {
        "2026-08-31": persistedActivity,
      },
    });
    vi.spyOn(scanner, "scanVault").mockResolvedValue({
      baselineCreated: false,
      state: { initialized: true, files: { morning: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    });
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { onload: () => Promise<void> }).onload();
    (plugin as unknown as { onunload: () => void }).onunload();

    expect(writeTodayManagedBlock).toHaveBeenCalledOnce();
    expect(writeTodayManagedBlock.mock.calls[0][3]).toEqual(persistedActivity);
  });

  it("persists same-day cumulative activity across repeated scans when the second scan has no delta", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T12:30:00"));
    const { plugin, getOnDisk } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
    });
    const firstResult = {
      baselineCreated: false,
      state: { initialized: true, files: { note: { mtime: 2 } } },
      notes: [{ path: "Notes/plan.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/roadmap.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " " as const, to: "x" as const }],
    };
    const secondResult = {
      baselineCreated: false,
      state: { initialized: true, files: { note: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    vi.spyOn(scanner, "scanVault")
      .mockResolvedValueOnce(firstResult)
      .mockResolvedValueOnce(secondResult);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { runScan: Function }).runScan("manual");
    await (plugin as unknown as { runScan: Function }).runScan("manual");

    const expectedActivity = {
      notes: [{ path: "Notes/plan.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/roadmap.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " " as const, to: "x" as const }],
    };
    expect(writeTodayManagedBlock).toHaveBeenCalledTimes(2);
    expect(writeTodayManagedBlock.mock.calls[1][3]).toEqual(expectedActivity);
    expect(getOnDisk().dailyActivity?.["2026-08-31"]).toEqual(expectedActivity);
  });

  it("accumulates new same-day scan deltas by category without duplicating stable entries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T12:30:00"));
    const { plugin, getOnDisk } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
    });
    const firstResult = {
      baselineCreated: false,
      state: { initialized: true, files: { first: { mtime: 2 } } },
      notes: [{ path: "Notes/plan.md", mtime: 2, time: "09:10" }],
      boards: [{ path: "Boards/roadmap.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [{ path: "Tasks/release.md", key: "Review", from: " " as const, to: "x" as const }],
    };
    const secondResult = {
      baselineCreated: false,
      state: { initialized: true, files: { second: { mtime: 4 } } },
      notes: [
        { path: "Notes/plan.md", mtime: 4, time: "10:05" },
        { path: "Notes/new.md", mtime: 5, time: "10:06" },
      ],
      boards: [{ path: "Boards/roadmap.canvas", mtime: 3, time: "09:12" }],
      taskTransitions: [
        { path: "Tasks/release.md", key: "Review", from: " " as const, to: "x" as const },
        { path: "Tasks/release.md", key: "Review", from: "x" as const, to: " " as const },
      ],
    };
    vi.spyOn(scanner, "scanVault")
      .mockResolvedValueOnce(firstResult)
      .mockResolvedValueOnce(secondResult);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { runScan: Function }).runScan("manual");
    await (plugin as unknown as { runScan: Function }).runScan("manual");

    const cumulative = writeTodayManagedBlock.mock.calls[1][3];
    expect(cumulative.notes).toEqual([
      { path: "Notes/plan.md", mtime: 4, time: "10:05" },
      { path: "Notes/new.md", mtime: 5, time: "10:06" },
    ]);
    expect(cumulative.boards).toEqual([{ path: "Boards/roadmap.canvas", mtime: 3, time: "09:12" }]);
    expect(cumulative.taskTransitions).toEqual([
      { path: "Tasks/release.md", key: "Review", from: " " as const, to: "x" as const },
      { path: "Tasks/release.md", key: "Review", from: "x" as const, to: " " as const },
    ]);
    expect(getOnDisk().dailyActivity?.["2026-08-31"]).toEqual(cumulative);
  });

  it("keeps daily activity accumulation isolated by local diary day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T08:00:00"));
    const { plugin, getOnDisk } = createPluginHarness({
      initialized: true,
      files: { previous: { mtime: 1 } },
      dailyActivity: {
        "2026-08-31": {
          notes: [{ path: "Notes/yesterday.md", mtime: 2, time: "23:00" }],
          boards: [],
          taskTransitions: [],
        },
      },
    });
    const todayResult = {
      baselineCreated: false,
      state: { initialized: true, files: { today: { mtime: 3 } } },
      notes: [{ path: "Notes/today.md", mtime: 3, time: "08:00" }],
      boards: [],
      taskTransitions: [],
    };
    vi.spyOn(scanner, "scanVault").mockResolvedValue(todayResult);
    const writeTodayManagedBlock = vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockResolvedValue(undefined);

    await (plugin as unknown as { runScan: Function }).runScan("manual");

    expect(writeTodayManagedBlock.mock.calls[0][3]).toEqual({
      notes: [{ path: "Notes/today.md", mtime: 3, time: "08:00" }],
      boards: [],
      taskTransitions: [],
    });
    expect(getOnDisk().dailyActivity?.["2026-08-31"]?.notes).toEqual([
      { path: "Notes/yesterday.md", mtime: 2, time: "23:00" },
    ]);
    expect(getOnDisk().dailyActivity?.["2026-09-01"]).toEqual({
      notes: [{ path: "Notes/today.md", mtime: 3, time: "08:00" }],
      boards: [],
      taskTransitions: [],
    });
  });

  it("prevents stale generation state from being finalized before newer generation commits", async () => {
    const { plugin, persisted } = createPluginHarness();
    const oldResult = {
      baselineCreated: false,
      state: { initialized: true, files: { old: { mtime: 1 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const newResult = {
      baselineCreated: false,
      state: { initialized: true, files: { latest: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };

    let scanCalls = 0;
    vi.spyOn(scanner, "scanVault").mockImplementation(async () => {
      scanCalls += 1;
      return scanCalls === 1 ? oldResult : newResult;
    });

    let writeCalls = 0;
    const writeGate = deferred<void>();
    vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockImplementation(async () => {
      writeCalls += 1;
      if (writeCalls === 1) {
        await writeGate.promise;
      }
    });

    const oldToken = { active: true, generation: 1 } as TestToken;
    const newToken = { active: true, generation: 2 } as TestToken;

    const oldRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: oldToken,
    });
    await waitUntil(() => writeCalls === 1);

    const newRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: newToken,
    });
    oldToken.active = false;
    writeGate.resolve(undefined);

    await Promise.all([oldRun, newRun]);

    expect(scanCalls).toBe(2);
    expect(persisted).toHaveLength(1);
    expect(persisted.at(-1)?._scanGeneration).toBe(2);
    expect(persisted.at(-1)?.files).toMatchObject(newResult.state.files);
    const latestScanState = (plugin as unknown as { [key: string]: { files: Record<string, { mtime: number }> } }).scanState;
    expect(latestScanState.files).toMatchObject(newResult.state.files);
  });

  it("prevents stale baseline generation from overriding persisted state", async () => {
    const { plugin, persisted } = createPluginHarness();
    const oldResult = {
      baselineCreated: true,
      state: { initialized: true, files: { old: { mtime: 1 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const newResult = {
      baselineCreated: true,
      state: { initialized: true, files: { latest: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };

    let scanCalls = 0;
    vi.spyOn(scanner, "scanVault").mockImplementation(async () => {
      scanCalls += 1;
      return scanCalls === 1 ? oldResult : newResult;
    });

    const oldToken = { active: true, generation: 1 } as TestToken;
    const newToken = { active: true, generation: 2 } as TestToken;

    const oldRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: oldToken,
    });
    const newRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: newToken,
    });
    oldToken.active = false;

    await Promise.all([oldRun, newRun]);

    expect(scanCalls).toBe(2);
    expect(persisted).toHaveLength(1);
    expect(persisted.at(-1)?._scanGeneration).toBe(2);
    expect(persisted.at(-1)?.files).toMatchObject(newResult.state.files);
    const latestScanState = (plugin as unknown as { [key: string]: { files: Record<string, { mtime: number }> } }).scanState;
    expect(latestScanState.files).toMatchObject(newResult.state.files);
  });

  it("prevents stale state commit when old save overlaps a newer generation", async () => {
    const { plugin, persisted, setSaveDataBehavior } = createPluginHarness();
    const saveGate = deferred<void>();

    setSaveDataBehavior(async (value: unknown) => {
      const current = value as PersistedPluginData;
      if (current._scanGeneration === 1) {
        await saveGate.promise;
      }
      persisted.push(current);
    });

    const oldResult = {
      baselineCreated: false,
      state: { initialized: true, files: { old: { mtime: 1 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const newResult = {
      baselineCreated: false,
      state: { initialized: true, files: { latest: { mtime: 2 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };

    let scanCalls = 0;
    vi.spyOn(scanner, "scanVault").mockImplementation(async () => {
      scanCalls += 1;
      return scanCalls === 1 ? oldResult : newResult;
    });

    let writeCalls = 0;
    const writeGate = deferred<void>();
    vi.spyOn(diaryWriter, "writeTodayManagedBlock").mockImplementation(async () => {
      writeCalls += 1;
      if (writeCalls === 1) {
        await writeGate.promise;
      }
    });

    const oldToken = { active: true, generation: 1 } as TestToken;
    const newToken = { active: true, generation: 2 } as TestToken;

    const oldRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: oldToken,
    });
    await waitUntil(() => writeCalls === 1);

    const newRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: newToken,
    });
    oldToken.active = false;

    writeGate.resolve(undefined);
    await newRun;
    saveGate.resolve(undefined);
    await oldRun;

    expect(persisted).toHaveLength(1);
    expect(persisted.at(-1)?._scanGeneration).toBe(2);
    expect(persisted.at(-1)?.files).toMatchObject(newResult.state.files);
    expect(scanCalls).toBe(2);
  });

  it("prevents stale baseline branch commit after token invalidation", async () => {
    const { plugin, persisted, setSaveDataBehavior } = createPluginHarness();
    const baselineGate = deferred<void>();
    setSaveDataBehavior(async (value: unknown) => {
      const current = value as PersistedPluginData;
      if (current._scanGeneration === 1) {
        await baselineGate.promise;
      }
      persisted.push(current);
    });

    const oldResult = {
      baselineCreated: true,
      state: { initialized: true, files: { old: { mtime: 1 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };
    const newResult = {
      baselineCreated: true,
      state: { initialized: true, files: { latest: { mtime: 3 } } },
      notes: [],
      boards: [],
      taskTransitions: [],
    };

    let scanCalls = 0;
    vi.spyOn(scanner, "scanVault").mockImplementation(async () => {
      scanCalls += 1;
      return scanCalls === 1 ? oldResult : newResult;
    });

    const oldToken = { active: true, generation: 1 } as TestToken;
    const newToken = { active: true, generation: 2 } as TestToken;

    const oldRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: oldToken,
    });
    const newRun = (plugin as unknown as { runScan: Function }).runScan("scheduled", {
      signal: new AbortController().signal,
      commitToken: newToken,
    });

    oldToken.active = false;
    baselineGate.resolve(undefined);

    await Promise.all([oldRun, newRun]);

    expect(scanCalls).toBe(2);
    expect(persisted).toHaveLength(1);
    expect(persisted.at(-1)?._scanGeneration).toBe(2);
    expect(persisted.at(-1)?.files).toMatchObject(newResult.state.files);
  });
});
