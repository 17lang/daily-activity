import { describe, expect, it, vi } from "vitest";
import * as schedulerModule from "../src/scheduler";

type SchedulerApi = {
  DEFAULT_SCAN_TIMES: readonly number[];
  normalizeScanTimes(times: number[], minGapMinutes: number): number[];
  nextScheduledTime(now: Date, times: readonly number[]): Date;
  shouldCatchUp(
    now: Date,
    times: readonly number[],
    state: { lastAutomaticRunDate?: string },
  ): boolean;
  SingleFlight: new () => {
    run<T>(operation: () => Promise<T>): Promise<T>;
  };
};

const scheduler = schedulerModule as unknown as SchedulerApi;

function waitTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

type DeferredOperation = {
  resolve?: () => void;
  reject?: (error: Error) => void;
  done: Promise<void>;
};

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 1000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await waitTick();
  }
  throw new Error("Timed out while waiting for scheduler condition");
}

describe("schedule normalization", () => {
  it("keeps the two default scan points", () => {
    expect(scheduler.DEFAULT_SCAN_TIMES).toEqual([750, 1439]);
    expect(scheduler.normalizeScanTimes([750, 1439], 60)).toEqual([750, 1439]);
  });

  it("rejects scan points less than sixty minutes apart across midnight", () => {
    expect(() => scheduler.normalizeScanTimes([15, 1410], 60)).toThrow(/60/);
  });

  it("selects the next same-day point before rolling into tomorrow", () => {
    const next = scheduler.nextScheduledTime(
      new Date("2026-08-31T12:31:00"),
      scheduler.DEFAULT_SCAN_TIMES,
    );
    expect(next.toISOString()).toBe("2026-08-31T15:59:00.000Z");
  });
});

describe("startup and resume catch-up", () => {
  it("allows one catch-up after a missed point", () => {
    const now = new Date("2026-08-31T13:00:00");
    expect(scheduler.shouldCatchUp(now, scheduler.DEFAULT_SCAN_TIMES, {})).toBe(true);
  });

  it("does not repeat a same-day catch-up after an automatic run", () => {
    const now = new Date("2026-08-31T13:00:00");
    expect(
      scheduler.shouldCatchUp(now, scheduler.DEFAULT_SCAN_TIMES, {
        lastAutomaticRunDate: "2026-08-31",
      }),
    ).toBe(false);
  });

  it("handles getState errors via onError and still allows later trigger runs", async () => {
    const errors: unknown[] = [];
    const state = { lastAutomaticRunDate: undefined, lastScheduledSlot: undefined };
    const getState = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("state read failed");
      })
      .mockReturnValue(state);
    const runScan = vi.fn().mockResolvedValue(undefined);
    const saveState = vi.fn().mockResolvedValue(undefined);
    const triggerService = new schedulerModule.ScheduledScanService({
      runScan,
      getState,
      saveState,
      onError: (error) => errors.push(error),
    });

    const service = triggerService as unknown as {
      trigger: (reason: "scheduled", scheduledAt: Date) => Promise<void>;
    };

    const at = new Date("2026-08-31T12:30:00");
    await expect(service.trigger("scheduled", at)).resolves.toBeUndefined();
    await expect(service.trigger("scheduled", at)).resolves.toBeUndefined();

    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("state read failed");
    expect(runScan).toHaveBeenCalledTimes(1);
    expect(saveState).toHaveBeenCalledTimes(1);
  });
});

describe("single-flight execution", () => {
  it("joins overlapping scan requests into one operation", async () => {
    const flight = new scheduler.SingleFlight();
    let calls = 0;
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const operation = async () => {
      calls += 1;
      await pending;
      return "done";
    };

    const first = flight.run(operation);
    const second = flight.run(operation);
    expect(first).toBe(second);
    release?.();
    await expect(first).resolves.toBe("done");
    expect(calls).toBe(1);
  });

  it("captures scheduled scan failures and continues the next trigger", async () => {
    const errors: unknown[] = [];
    const state: { lastAutomaticRunDate?: string; lastScheduledSlot?: string } = {};
    const scheduler = new schedulerModule.ScheduledScanService({
      runScan: () => Promise.reject(new Error("scan failed")),
      getState: () => state,
      saveState: vi.fn(),
      onError: (error) => errors.push(error),
    });

    const service = scheduler as unknown as { trigger: (reason: "scheduled", scheduledAt: Date) => Promise<void> };
    const at = new Date("2026-08-31T12:30:00");
    await expect(service.trigger("scheduled", at)).resolves.toBeUndefined();
    await expect(service.trigger("scheduled", at)).resolves.toBeUndefined();

    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]).toMatchObject({ message: "scan failed" });
  });

  it("does not re-arm or write state after stop while scan is in flight", async () => {
    const errors: unknown[] = [];
    const runScanState: DeferredOperation[] = [];
    const runScan = vi.fn().mockImplementation(() => {
      const operation = (async () => {
        await waitTick();
        throw new Error("scan failed after stop");
      })();
      runScanState.push({ done: operation.catch(() => undefined) });
      return operation;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    expect(runScan).toHaveBeenCalledTimes(1);

    service.stop();
    await runScanState[0].done;
    await waitTick();
    await waitTick();

    expect(errors).toHaveLength(0);
    expect(saveState).toHaveBeenCalledTimes(0);
    expect(runScan).toHaveBeenCalledTimes(1);
  });

  it("supports restart after stop with a fresh generation and a new effective schedule", async () => {
    const runScanState: DeferredOperation[] = [];
    const runScan = vi.fn().mockImplementation(() => {
      let done: (() => void) | undefined;
      const donePromise = new Promise<void>((resolve) => {
        done = resolve;
      });
      const state: DeferredOperation = { done: donePromise };
      const deferred = new Promise<void>((resolve) => {
        state.resolve = resolve;
      });
      void deferred.catch(() => {});
      void deferred.finally(() => done?.());
      runScanState.push(state);
      return deferred;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    expect(runScan).toHaveBeenCalledTimes(1);
    expect(saveState).toHaveBeenCalledTimes(0);

    service.stop();
    runScanState[0].resolve?.();
    await runScanState[0].done;
    await waitTick();
    await waitTick();
    await waitUntil(() => saveState.mock.calls.length === 0);
    expect(saveState).toHaveBeenCalledTimes(0);

    await service.start();
    await waitUntil(() => runScanState.length >= 2);
    expect(runScan).toHaveBeenCalledTimes(2);
    runScanState[1].resolve?.();
    await waitUntil(() => saveState.mock.calls.length === 1);
    expect(saveState).toHaveBeenCalledTimes(1);
  });

  it("allows a pending old scan to be replaced by a new generation after stop", async () => {
    const errors: unknown[] = [];
    const runScanState: DeferredOperation[] = [];
    const runScan = vi.fn().mockImplementation(() => {
      let resolve: (() => void) | undefined;
      let reject: ((error: Error) => void) | undefined;
      const done = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      runScanState.push({ done: done.catch(() => undefined), resolve, reject });
      return done;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    expect(runScan).toHaveBeenCalledTimes(1);

    service.stop();
    await service.start();

    await waitUntil(() => runScanState.length >= 2);
    expect(runScan).toHaveBeenCalledTimes(2);
    expect(saveState).toHaveBeenCalledTimes(0);
    expect(errors).toHaveLength(0);

    runScanState[0].reject?.(new Error("old scan should stay silent after stop"));
    runScanState[1].resolve?.();
    await runScanState[1].done;

    await waitUntil(() => saveState.mock.calls.length === 1);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(0);
  });

  it("supports consecutive stop/start with mixed old scan outcomes and keeps new generation isolated", async () => {
    const errors: unknown[] = [];
    const runScanState: DeferredOperation[] = [];
    const runScan = vi.fn().mockImplementation(() => {
      let resolve: (() => void) | undefined;
      let reject: ((error: Error) => void) | undefined;
      const done = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      runScanState.push({ done: done.catch(() => undefined), resolve, reject });
      return done;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    service.stop();

    await service.start();
    await waitUntil(() => runScanState.length >= 2);
    service.stop();

    await service.start();
    await waitUntil(() => runScanState.length >= 3);

    runScanState[1].reject?.(new Error("middle scan rejected"));
    runScanState[0].resolve?.();
    runScanState[2].resolve?.();

    await runScanState[1].done;
    await runScanState[0].done;
    await runScanState[2].done;

    await waitUntil(() => saveState.mock.calls.length === 1);
    expect(runScan).toHaveBeenCalledTimes(3);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(0);
  });

  it("recovers from a hung old generation without blocking next generation", async () => {
    const errors: unknown[] = [];
    const runScanState: DeferredOperation[] = [];
    const staleRecoveries: Array<{ staleGeneration: number; nextGeneration: number; timeoutMs: number }> = [];
    const runScan = vi.fn().mockImplementation(() => {
      let resolve: (() => void) | undefined;
      let reject: ((error: Error) => void) | undefined;
      const done = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      runScanState.push({ done: done.catch(() => undefined), resolve, reject });
      return done;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      staleRunRecoveryTimeoutMs: 20,
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
      onStaleScanRecovery: (details) => staleRecoveries.push(details),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    await service.handleResume();

    await waitUntil(() => runScanState.length >= 2);
    runScanState[1].resolve?.();
    await runScanState[1].done;
    await waitUntil(() => saveState.mock.calls.length >= 1);

    expect(runScan).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(0);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(staleRecoveries).toHaveLength(1);
    expect(staleRecoveries[0]).toMatchObject({ staleGeneration: 1, nextGeneration: 2, timeoutMs: 20 });
    expect(runScanState[0].done).toBeDefined();
  });

  it("blocks stale generation results after timeout while allowing newer generation to commit", async () => {
    const committedGenerations: number[] = [];
    const runScanState: Array<{
      resolve?: () => void;
      done: Promise<void>;
      generation?: number;
      commitToken?: { active: boolean };
    }> = [];
    const runScan = vi.fn().mockImplementation((_, context) => {
      let resolve: (() => void) | undefined;
      const runSignal = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
      });
      const run = (async () => {
        await runSignal;
        if (context?.commitToken?.active) {
          committedGenerations.push(context.generation);
        }
      })();
      runScanState.push({
        generation: context?.generation,
        commitToken: context?.commitToken,
        resolve,
        done: run,
      });
      return run;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);
    const errors: unknown[] = [];
    const staleRecoveries: Array<{ staleGeneration: number; nextGeneration: number; timeoutMs: number }> = [];
    const service = new schedulerModule.ScheduledScanService({
      staleRunRecoveryTimeoutMs: 20,
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
      onStaleScanRecovery: (details) => staleRecoveries.push(details),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);

    await service.handleResume();
    await waitUntil(() => runScanState.length >= 2);
    expect(runScan).toHaveBeenCalledTimes(2);
    expect(staleRecoveries).toHaveLength(1);

    runScanState[1].resolve?.();
    await runScanState[1].done;
    await waitUntil(() => saveState.mock.calls.length === 1);
    runScanState[0].resolve?.();
    await runScanState[0].done;

    await waitTick();
    expect(committedGenerations).toEqual([2]);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(0);
  });

  it("does not surface stale old run errors and keeps recovery across stop/start/handleResume", async () => {
    const errors: unknown[] = [];
    const runScanState: DeferredOperation[] = [];
    const runScan = vi.fn().mockImplementation(() => {
      let resolve: (() => void) | undefined;
      let reject: ((error: Error) => void) | undefined;
      const done = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      runScanState.push({ done: done.catch(() => undefined), resolve, reject });
      return done;
    });
    const saveState = vi.fn().mockResolvedValue(undefined);

    const service = new schedulerModule.ScheduledScanService({
      staleRunRecoveryTimeoutMs: 20,
      times: [0],
      now: () => new Date(2026, 7, 31, 0, 0, 0, 0),
      runScan,
      getState: () => ({}),
      saveState,
      onError: (error) => errors.push(error),
    });

    service.start();
    await waitUntil(() => runScanState.length >= 1);
    service.stop();

    await service.handleResume();
    await waitUntil(() => runScanState.length >= 2);
    await service.stop();

    await service.handleResume();
    await waitUntil(() => runScanState.length >= 3);

    runScanState[1].reject?.(new Error("stale old run rejected"));
    runScanState[0].resolve?.();
    runScanState[2].resolve?.();

    await runScanState[2].done;
    await runScanState[1].done;
    await runScanState[0].done;

    await waitUntil(() => saveState.mock.calls.length === 1);
    expect(runScan).toHaveBeenCalledTimes(3);
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(0);
  });
});
