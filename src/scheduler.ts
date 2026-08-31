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

export function shouldCatchUp(
  now: Date,
  times: readonly number[],
  state: SchedulerState,
): boolean {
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

export interface ScanRunContext {
  generation: number;
  signal: AbortSignal;
  scheduledAt: Date;
  commitToken: {
    active: boolean;
    generation: number;
  };
}

export interface ScheduledScanServiceOptions {
  times?: readonly number[];
  minGapMinutes?: number;
  initialGeneration?: number;
  now?: () => Date;
  runScan: (reason: ScanReason, context?: ScanRunContext) => Promise<void>;
  getState: () => SchedulerState;
  saveState: (state: SchedulerState, context?: ScanRunContext) => Promise<void>;
  onError?: (error: unknown, reason: ScanReason, scheduledAt: Date) => void;
  onStaleScanRecovery?: (details: {
    staleGeneration: number;
    nextGeneration: number;
    timeoutMs: number;
  }) => void;
  staleRunRecoveryTimeoutMs?: number;
}

export class ScheduledScanService {
  private readonly times: number[];
  private readonly now: () => Date;
  private readonly flights = new Map<number, SingleFlight>();
  private readonly scanControllers = new Map<number, AbortController>();
  private readonly staleRunRecoveryTimeoutMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private activeScanGeneration: number | undefined;
  private activeScanPromise: Promise<void> | undefined;
  private activeCommitToken: { generation: number; active: boolean } | undefined;

  constructor(private readonly options: ScheduledScanServiceOptions) {
    this.times = normalizeScanTimes(options.times ?? DEFAULT_SCAN_TIMES, options.minGapMinutes ?? 60);
    this.now = options.now ?? (() => new Date());
    this.staleRunRecoveryTimeoutMs = options.staleRunRecoveryTimeoutMs ?? 500;
    const initialGeneration = options.initialGeneration;
    this.generation = typeof initialGeneration === "number" && Number.isInteger(initialGeneration) && initialGeneration > 0
      ? initialGeneration
      : 0;
  }

  async start(): Promise<void> {
    const generation = ++this.generation;
    this.retainOnlyActiveGenerations(generation);
    this.setActiveCommitToken(generation);
    try {
      await this.catchUpIfNeeded(generation);
    } catch (error) {
      this.handleScanError(error, "catch-up", this.now());
    }
    this.scheduleNext(generation);
  }

  async handleResume(): Promise<void> {
    const generation = ++this.generation;
    this.retainOnlyActiveGenerations(generation);
    this.setActiveCommitToken(generation);
    try {
      await this.catchUpIfNeeded(generation);
    } catch (error) {
      this.handleScanError(error, "catch-up", this.now());
    }
    this.scheduleNext(generation);
  }

  stop(): void {
    this.retainOnlyActiveGenerations(this.generation + 1);
    this.generation += 1;
    if (this.activeCommitToken) {
      this.activeCommitToken.active = false;
      if (this.activeCommitToken.generation < this.generation) {
        this.activeCommitToken = undefined;
      }
    }
    const activeGeneration = this.activeScanGeneration;
    if (activeGeneration !== undefined) {
      const activeController = this.scanControllers.get(activeGeneration);
      if (activeController) {
        activeController.abort();
      }
      this.scanControllers.delete(activeGeneration);
      this.flights.delete(activeGeneration);
      this.activeScanGeneration = undefined;
      this.activeScanPromise = undefined;
    }
    this.clearTimer();
  }

  private isActive(generation: number): boolean {
    return this.generation === generation;
  }

  private retainOnlyActiveGenerations(activeGeneration: number): void {
    for (const key of [...this.flights.keys()]) {
      if (key < activeGeneration) {
        this.flights.delete(key);
      }
    }

    for (const key of [...this.scanControllers.keys()]) {
      if (key < activeGeneration) {
        const controller = this.scanControllers.get(key);
        if (controller) {
          controller.abort();
        }
        this.scanControllers.delete(key);
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      globalThis.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async catchUpIfNeeded(generation: number): Promise<void> {
    if (!this.isActive(generation)) {
      return;
    }
    const now = this.now();
    if (!shouldCatchUp(now, this.times, this.options.getState())) {
      return;
    }
    await this.trigger("catch-up", now, generation);
  }

  private scheduleNext(generation: number = this.generation): void {
    if (!this.isActive(generation)) {
      return;
    }
    this.clearTimer();
    const now = this.now();
    const next = nextScheduledTime(now, this.times);
    this.timer = globalThis.setTimeout(() => {
      if (!this.isActive(generation)) {
        return;
      }
      void this.trigger("scheduled", next, generation).finally(() => {
        if (!this.isActive(generation)) {
          return;
        }
        this.scheduleNext(generation);
      });
    }, Math.max(0, next.getTime() - now.getTime()));
  }

  private getFlight(generation: number): SingleFlight {
    let flight = this.flights.get(generation);
    if (!flight) {
      flight = new SingleFlight();
      this.flights.set(generation, flight);
    }
    return flight;
  }

  private getScanContext(generation: number): AbortController {
    let controller = this.scanControllers.get(generation);
    if (!controller) {
      controller = new AbortController();
      this.scanControllers.set(generation, controller);
    }
    return controller;
  }

  private setActiveCommitToken(generation: number): { active: boolean; generation: number } {
    if (this.activeCommitToken && this.activeCommitToken.generation === generation) {
      this.activeCommitToken.active = true;
      return this.activeCommitToken;
    }
    if (this.activeCommitToken) {
      this.activeCommitToken.active = false;
    }
    this.activeCommitToken = { generation, active: true };
    return this.activeCommitToken;
  }

  private throwIfAborted(signal: AbortSignal, generation: number): void {
    if (!this.isActive(generation) || signal.aborted) {
      throw new DOMException("Scan was cancelled.", "AbortError");
    }
  }

  private isAbortError(error: unknown): error is DOMException {
    return error instanceof DOMException && error.name === "AbortError";
  }

  private async waitForActiveScanToFinishIfNeeded(nextGeneration: number): Promise<void> {
    if (this.activeScanGeneration === undefined || this.activeScanGeneration === nextGeneration) {
      return;
    }

    const activeGeneration = this.activeScanGeneration;
    const activeScan = this.activeScanPromise;
    if (!activeScan) {
      this.activeScanGeneration = undefined;
      if (this.activeCommitToken && this.activeCommitToken.generation === activeGeneration) {
        this.activeCommitToken.active = false;
      }
      return;
    }

    const finished = await Promise.race([
      activeScan.then(() => true, () => true),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), this.staleRunRecoveryTimeoutMs);
      }),
    ]);

    if (!finished && this.activeScanGeneration === activeGeneration) {
      const controller = this.scanControllers.get(activeGeneration);
      if (controller) {
        controller.abort();
        this.scanControllers.delete(activeGeneration);
      }
      if (this.activeCommitToken && this.activeCommitToken.generation === activeGeneration) {
        this.activeCommitToken.active = false;
      }
      this.flights.delete(activeGeneration);
      const nextGeneration = this.generation;
      this.options.onStaleScanRecovery?.({
        staleGeneration: activeGeneration,
        nextGeneration,
        timeoutMs: this.staleRunRecoveryTimeoutMs,
      });
      console.warn(
        `[Daily Activity] recovered from stale scan generation ${activeGeneration} after ${this.staleRunRecoveryTimeoutMs}ms; allowing generation ${nextGeneration} to continue.`,
      );
      this.activeScanGeneration = undefined;
      this.activeScanPromise = undefined;
    }
  }

  private onScanRunFinished(generation: number, scanPromise: Promise<void>): void {
    this.flights.delete(generation);
    if (this.activeScanGeneration === generation && this.activeScanPromise === scanPromise) {
      this.activeScanGeneration = undefined;
      this.activeScanPromise = undefined;
    }
  }

  private trigger(
    reason: ScanReason,
    scheduledAt: Date,
    generation: number = this.generation,
  ): Promise<void> {
    if (!this.isActive(generation)) {
      return Promise.resolve();
    }

    return (async () => {
      await this.waitForActiveScanToFinishIfNeeded(generation);
      if (!this.isActive(generation)) {
        return;
      }
      const controller = this.getScanContext(generation);
      const commitToken = this.setActiveCommitToken(generation);
      const flight = this.getFlight(generation);
      const scanPromise = flight.run(async () => {
        if (!this.isActive(generation)) {
          return;
        }
        try {
          const state = { ...this.options.getState() };
          const current = this.now();
          this.throwIfAborted(controller.signal, generation);
          if (!this.isActive(generation)) {
            return;
          }
          if (reason === "catch-up" && !shouldCatchUp(current, this.times, state)) {
            return;
          }
          const slotKey = `${dayKey(scheduledAt)}T${String(scheduledAt.getHours()).padStart(2, "0")}:${String(scheduledAt.getMinutes()).padStart(2, "0")}`;
          if (reason === "scheduled" && state.lastScheduledSlot === slotKey) {
            return;
          }

          state.lastAutomaticRunDate = dayKey(current);
          if (reason === "scheduled") {
            state.lastScheduledSlot = slotKey;
          }
          this.throwIfAborted(controller.signal, generation);
          if (!this.isActive(generation)) {
            return;
          }
          await this.options.runScan(reason, {
            generation,
            signal: controller.signal,
            scheduledAt,
            commitToken,
          });
          this.throwIfAborted(controller.signal, generation);
          if (!this.isActive(generation)) {
            return;
          }
          await this.options.saveState(state, {
            generation,
            signal: controller.signal,
            scheduledAt,
            commitToken,
          });
        } catch (error) {
          if (this.isActive(generation) && !this.isAbortError(error)) {
            this.handleScanError(error, reason, scheduledAt);
          }
        }
      });

      this.activeScanGeneration = generation;
      this.activeScanPromise = scanPromise;
      scanPromise.finally(() => this.onScanRunFinished(generation, scanPromise));
      return scanPromise;
    })();
  }

  private handleScanError(error: unknown, reason: ScanReason, scheduledAt: Date): void {
    if (this.options.onError) {
      this.options.onError(error, reason, scheduledAt);
      return;
    }
    console.error(`Daily Activity scheduled scan failed: ${reason}`, error, scheduledAt);
  }
}
