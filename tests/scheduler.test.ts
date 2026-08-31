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
});
