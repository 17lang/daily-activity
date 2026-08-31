export const DEFAULT_SCAN_TIMES = [12 * 60 + 30, 23 * 60 + 59] as const;

export interface SchedulerState {
  lastAutomaticRunDate?: string;
  lastScheduledSlot?: string;
}

export type ScanReason = "scheduled" | "catch-up";

export function dayKey(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function normalizeScanTimes(times: readonly number[], minGapMinutes: number): number[] {
  if (!Number.isInteger(minGapMinutes) || minGapMinutes < 1) {
    throw new Error("Minimum scan interval must be at least 1 minute.");
  }
  const normalized = [...new Set(times)].sort((left, right) => left - right);
  if (!normalized.length) {
    throw new Error("At least one scan time is required.");
  }
  if (normalized.some((minute) => !Number.isInteger(minute) || minute < 0 || minute >= 24 * 60)) {
    throw new Error("Scan times must be valid local-time minutes.");
  }
  if (normalized.length > 1) {
    for (let index = 0; index < normalized.length; index += 1) {
      const current = normalized[index];
      const next = normalized[(index + 1) % normalized.length];
      const gap = (next - current + 24 * 60) % (24 * 60);
      if (gap < minGapMinutes) {
        throw new Error(`Effective scan times must be at least ${minGapMinutes} minutes apart.`);
      }
    }
  }
  return normalized;
}

export function nextScheduledTime(now: Date, times: readonly number[]): Date {
  const normalized = normalizeScanTimes(times, 1);
  for (const minute of normalized) {
    const candidate = new Date(now);
    candidate.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    if (candidate.getTime() >= now.getTime()) {
      return candidate;
    }
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const first = normalized[0];
  tomorrow.setHours(Math.floor(first / 60), first % 60, 0, 0);
  return tomorrow;
}

export function shouldCatchUp(now: Date, times: readonly number[], state: SchedulerState): boolean {
  if (state.lastAutomaticRunDate === dayKey(now)) {
    return false;
  }
  const currentMinute = now.getHours() * 60 + now.getMinutes();
  return normalizeScanTimes(times, 1).some((minute) => minute < currentMinute);
}

export class SingleFlight {
  private active: Promise<unknown> | undefined;

  run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active) {
      return this.active as Promise<T>;
    }
    const promise = Promise.resolve().then(operation).finally(() => {
      if (this.active === promise) {
        this.active = undefined;
      }
    });
    this.active = promise;
    return promise;
  }
}

export interface ScheduledScanServiceOptions {
  times?: readonly number[];
  minGapMinutes?: number;
  now?: () => Date;
  runScan: (reason: ScanReason) => Promise<void>;
  getState: () => SchedulerState;
  saveState: (state: SchedulerState) => Promise<void>;
  onError?: (error: unknown, reason: ScanReason, scheduledAt: Date) => void;
}

export class ScheduledScanService {
  private readonly times: number[];
  private readonly now: () => Date;
  private readonly flight = new SingleFlight();
  private timer: number | undefined;

  constructor(private readonly options: ScheduledScanServiceOptions) {
    this.times = normalizeScanTimes(options.times ?? DEFAULT_SCAN_TIMES, options.minGapMinutes ?? 60);
    this.now = options.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    try {
      await this.catchUpIfNeeded();
    } catch (error) {
      this.handleScanError(error, "catch-up", this.now());
    }
    this.scheduleNext();
  }

  async handleResume(): Promise<void> {
    try {
      await this.catchUpIfNeeded();
    } catch (error) {
      this.handleScanError(error, "catch-up", this.now());
    }
    this.scheduleNext();
  }

  stop(): void {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async catchUpIfNeeded(): Promise<void> {
    const now = this.now();
    if (!shouldCatchUp(now, this.times, this.options.getState())) {
      return;
    }
    await this.trigger("catch-up", now);
  }

  private scheduleNext(): void {
    this.stop();
    const now = this.now();
    const next = nextScheduledTime(now, this.times);
    this.timer = window.setTimeout(() => {
      void this.trigger("scheduled", next).finally(() => this.scheduleNext());
    }, Math.max(0, next.getTime() - now.getTime()));
  }

  private trigger(reason: ScanReason, scheduledAt: Date): Promise<void> {
    return this.flight.run(async () => {
      const state = { ...this.options.getState() };
      const current = this.now();
      if (reason === "catch-up" && !shouldCatchUp(current, this.times, state)) {
        return;
      }
      const slotKey = `${dayKey(scheduledAt)}T${String(scheduledAt.getHours()).padStart(2, "0")}:${String(scheduledAt.getMinutes()).padStart(2, "0")}`;
      if (reason === "scheduled" && state.lastScheduledSlot === slotKey) {
        return;
      }

      try {
        await this.options.runScan(reason);
      } catch (error) {
        this.handleScanError(error, reason, scheduledAt);
        return;
      }
      try {
        state.lastAutomaticRunDate = dayKey(current);
        if (reason === "scheduled") {
          state.lastScheduledSlot = slotKey;
        }
        await this.options.saveState(state);
      } catch (error) {
        this.handleScanError(error, reason, scheduledAt);
      }
    });
  }

  private handleScanError(error: unknown, reason: ScanReason, scheduledAt: Date): void {
    if (this.options.onError) {
      this.options.onError(error, reason, scheduledAt);
      return;
    }
    console.error(`Daily Activity scheduled scan failed: ${reason}`, error, scheduledAt);
  }
}
