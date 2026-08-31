import { afterEach, describe, expect, it, vi } from "vitest";
import * as diaryWriter from "../src/diary-writer";
import * as scanner from "../src/scanner";
import DailyActivityPlugin from "../main.ts";

type PluginInstance = DailyActivityPlugin & {
  saveData: (value: unknown) => Promise<void>;
  loadData: () => Promise<unknown>;
  settings: { diaryDirectory: string };
};

interface PersistedPluginData {
  initialized: boolean;
  files: Record<string, { mtime: number }>;
  settings: { diaryDirectory: string };
  scheduler?: unknown;
  _scanGeneration?: number;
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

function createPluginHarness() {
  const plugin = Object.create(DailyActivityPlugin.prototype) as PluginInstance;
  const pluginState = plugin as unknown as {
    scanState: { initialized?: boolean; files?: Record<string, { mtime: number }> };
    schedulerState: Record<string, unknown>;
    scanStateGeneration: number;
    stateCommitQueues: Map<number, Promise<void>>;
  };

  const persisted: PersistedPluginData[] = [];
  let onDisk: PersistedPluginData = {
    initialized: false,
    files: {},
    settings: { diaryDirectory: "X0.Diary" },
    _scanGeneration: 0,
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
  plugin.settings = { diaryDirectory: "X0.Diary" };
  pluginState.scanState = {};
  pluginState.schedulerState = {};
  pluginState.scanStateGeneration = 0;
  pluginState.stateCommitQueues = new Map();
  plugin.saveData = saveData;
  plugin.loadData = loadData;

  return {
    plugin,
    persisted,
    saveData,
    loadData,
    setSaveDataBehavior(behavior: (value: unknown) => Promise<void>) {
      saveDataBehavior = behavior;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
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
