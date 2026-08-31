import { describe, expect, it } from "vitest";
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
});
