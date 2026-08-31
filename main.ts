import { Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { mergeDiaryBlockInputs, writeTodayManagedBlock, type DiaryBlockInput } from "./src/diary-writer";
import { ensureDiaryDirectorySafe, normalizeDiaryDirectory } from "./src/path-resolver";
import { scanVault, type ScanState } from "./src/scanner";
import { ScheduledScanService, type ScanReason, type ScanRunContext, type SchedulerState } from "./src/scheduler";
import { normalizeSettings, type DailyActivitySettings } from "./src/settings";

interface PluginData extends ScanState {
  settings?: DailyActivitySettings;
  scheduler?: SchedulerState;
  _scanGeneration?: number;
  dailyActivity?: Record<string, DiaryBlockInput>;
}

function localDayKey(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function normalizeDailyActivityByDate(input: PluginData["dailyActivity"] | undefined): Record<string, DiaryBlockInput> {
  if (!input) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(input).map(([date, activity]) => [
      date,
      {
        notes: activity.notes ?? [],
        boards: activity.boards ?? [],
        taskTransitions: activity.taskTransitions ?? [],
      },
    ]),
  );
}

function hasDiaryActivity(input: DiaryBlockInput): boolean {
  return Boolean(input.notes.length || input.boards.length || input.taskTransitions.length);
}

export default class DailyActivityPlugin extends Plugin {
  settings: DailyActivitySettings = normalizeSettings(undefined);
  private scanState: ScanState = {};
  private schedulerState: SchedulerState = {};
  private scheduler: ScheduledScanService | undefined;
  private scanStateGeneration = 0;
  private readonly stateCommitQueues = new Map<number, Promise<void>>();
  private dailyActivityByDate: Record<string, DiaryBlockInput> = {};

  async onload(): Promise<void> {
    const stored = (await this.loadData()) as PluginData | null;
    this.settings = normalizeSettings(stored?.settings);
    this.scanState = {
      initialized: stored?.initialized,
      files: stored?.files ?? {},
    };
    this.schedulerState = stored?.scheduler ?? {};
    this.dailyActivityByDate = normalizeDailyActivityByDate(stored?.dailyActivity);
    const loadedScanGeneration = stored?._scanGeneration;
    this.scanStateGeneration =
      typeof loadedScanGeneration === "number" && Number.isInteger(loadedScanGeneration)
        ? loadedScanGeneration
        : 0;

    this.addSettingTab(new DailyActivitySettingTab(this));
    this.addCommand({
      id: "scan-daily-activity-now",
      name: "Scan daily activity now",
      callback: () => {
        void this.runScan("manual").catch(() => undefined);
      },
    });

    this.scheduler = new ScheduledScanService({
      initialGeneration: this.scanStateGeneration,
      runScan: (reason, context) => this.runScan(reason, context),
      getState: () => this.schedulerState,
      saveState: async (state, context) => {
        await this.commitSchedulerState(state, context);
      },
    });
    const resume = () => {
      void this.scheduler?.handleResume();
    };
    const visibilityChange = () => {
      if (document.visibilityState === "visible") {
        resume();
      }
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", visibilityChange);
    this.register(() => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visibilityChange);
    });
    await this.scheduler.start();
  }

  onunload(): void {
    this.scheduler?.stop();
    this.scheduler = undefined;
  }

  async updateDiaryDirectory(input: string): Promise<void> {
    const diaryDirectory = normalizeDiaryDirectory(input);
    await ensureDiaryDirectorySafe(this.app.vault, diaryDirectory);
    this.settings = { diaryDirectory };
    await this.persist();
  }

  private async runScan(
    reason: ScanReason | "manual",
    context?: Pick<ScanRunContext, "signal" | "commitToken">,
  ): Promise<void> {
    try {
      const now = new Date();
      this.throwIfCancelled(context);
      const result = await scanVault(this.app.vault, this.scanState, now, this.settings.diaryDirectory, {
        signal: context?.signal,
        commitToken: context?.commitToken,
      });
      const nextScanState = result.state;
      if (result.baselineCreated) {
        this.throwIfCancelled(context);
        if (hasDiaryActivity(result)) {
          const dayKey = localDayKey(now);
          const todayActivity = mergeDiaryBlockInputs(this.dailyActivityByDate[dayKey], result);
          const nextDailyActivityByDate = { ...this.dailyActivityByDate, [dayKey]: todayActivity };
          await writeTodayManagedBlock(this.app.vault, now, this.settings.diaryDirectory, todayActivity, {
            signal: context?.signal,
            commitToken: context?.commitToken,
          });
          this.assertCanCommit(context);
          this.throwIfCancelled(context);
          await this.commitScanState(nextScanState, context, nextDailyActivityByDate);
        } else {
          await this.commitScanState(nextScanState, context);
        }
        if (reason === "manual") {
          new Notice("Daily Activity baseline created. The next scan records new changes.");
        }
        return;
      }
      this.throwIfCancelled(context);
      const dayKey = localDayKey(now);
      const todayActivity = mergeDiaryBlockInputs(this.dailyActivityByDate[dayKey], result);
      const nextDailyActivityByDate = { ...this.dailyActivityByDate, [dayKey]: todayActivity };
      await writeTodayManagedBlock(this.app.vault, now, this.settings.diaryDirectory, todayActivity, {
        signal: context?.signal,
        commitToken: context?.commitToken,
      });
      this.assertCanCommit(context);
      this.throwIfCancelled(context);
      await this.commitScanState(nextScanState, context, nextDailyActivityByDate);
      if (reason === "manual") {
        new Notice("Daily Activity scan complete.");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      console.error("Daily Activity scan failed", error);
      if (reason === "manual") {
        new Notice("Daily Activity scan failed. See the developer console for details.");
      }
      throw error;
    }
  }

  private async persist(): Promise<void> {
    await this.saveData({
      initialized: this.scanState.initialized ?? false,
      files: this.scanState.files ?? {},
      settings: this.settings,
      scheduler: this.schedulerState,
      _scanGeneration: this.scanStateGeneration,
      dailyActivity: this.dailyActivityByDate,
    } satisfies PluginData);
  }

  private async persistWithGeneration(
    nextScanState: ScanState,
    nextSchedulerState: SchedulerState,
    nextDailyActivityByDate = this.dailyActivityByDate,
    context?: Pick<ScanRunContext, "commitToken">,
  ): Promise<void> {
    const commitToken = context?.commitToken;
    if (!commitToken) {
      await this.saveData({
        initialized: nextScanState.initialized ?? false,
        files: nextScanState.files ?? {},
        settings: this.settings,
        scheduler: nextSchedulerState,
        _scanGeneration: this.scanStateGeneration,
        dailyActivity: nextDailyActivityByDate,
      } satisfies PluginData);
      return;
    }

    this.scanStateGeneration = Math.max(this.scanStateGeneration, commitToken.generation);
    if (!this.canCommit(context)) {
      return;
    }

    const nextGeneration = Math.max(commitToken.generation, this.scanStateGeneration);

    for (let check = 0; check < 2; check += 1) {
      if (!this.canCommit(context)) {
        return;
      }

      const existing = ((await this.loadData()) as PluginData | null) ?? {};
      const existingGeneration =
        typeof existing._scanGeneration === "number" && Number.isInteger(existing._scanGeneration)
          ? existing._scanGeneration
          : -1;
      if (nextGeneration < existingGeneration) {
        return;
      }

      if (check < 1) {
        await Promise.resolve();
      }
    }

    await this.saveData({
      initialized: nextScanState.initialized ?? false,
      files: nextScanState.files ?? {},
      settings: this.settings,
      scheduler: nextSchedulerState,
      _scanGeneration: nextGeneration,
      dailyActivity: nextDailyActivityByDate,
    } satisfies PluginData);
  }

  private async commitScanState(
    nextScanState: ScanState,
    context?: Pick<ScanRunContext, "commitToken">,
    nextDailyActivityByDate = this.dailyActivityByDate,
  ): Promise<void> {
    return this.commitState(context, async () => {
      if (!this.canCommit(context)) {
        return;
      }
      await this.persistWithGeneration(nextScanState, this.schedulerState, nextDailyActivityByDate, context);
      if (!this.canCommit(context)) {
        return;
      }
      this.scanState = { ...nextScanState };
      this.dailyActivityByDate = { ...nextDailyActivityByDate };
      if (context?.commitToken) {
        this.scanStateGeneration = Math.max(this.scanStateGeneration, context.commitToken.generation);
      }
    });
  }

  private async commitSchedulerState(
    nextSchedulerState: SchedulerState,
    context?: Pick<ScanRunContext, "commitToken">,
  ): Promise<void> {
    return this.commitState(context, async () => {
      if (!this.canCommit(context)) {
        return;
      }
      await this.persistWithGeneration(this.scanState, nextSchedulerState, this.dailyActivityByDate, context);
      if (!this.canCommit(context)) {
        return;
      }
      this.schedulerState = { ...nextSchedulerState };
    });
  }

  private commitState(
    context: Pick<ScanRunContext, "commitToken"> | undefined,
    apply: () => Promise<void>,
  ): Promise<void> {
    const commitToken = context?.commitToken;
    if (!commitToken) {
      return apply();
    }

    const generation = commitToken.generation;
    this.scanStateGeneration = Math.max(this.scanStateGeneration, generation);
    const base = this.stateCommitQueues.get(generation) ?? Promise.resolve();
    const next = base.then(async () => {
      await Promise.resolve();
      if (!this.canCommit(context)) {
        return;
      }
      await apply();
    });

    const cleanup = next.finally(() => {
      if (this.stateCommitQueues.get(generation) === next) {
        this.stateCommitQueues.delete(generation);
      }
    });

    this.stateCommitQueues.set(generation, cleanup);
    return next;
  }

  private canCommit(context?: Pick<ScanRunContext, "commitToken">): boolean {
    const commitToken = context?.commitToken;
    if (!commitToken) {
      return true;
    }
    return commitToken.active && commitToken.generation === this.scanStateGeneration;
  }

  private throwIfCancelled(context?: Pick<ScanRunContext, "signal">): void {
    if (context?.signal?.aborted) {
      throw new DOMException("Scan was cancelled.", "AbortError");
    }
  }

  private assertCanCommit(context?: Pick<ScanRunContext, "commitToken">): void {
    if (context?.commitToken && !context.commitToken.active) {
      throw new DOMException("Scan generation no longer allowed to commit.", "AbortError");
    }
  }
}

class DailyActivitySettingTab extends PluginSettingTab {
  constructor(private readonly plugin: DailyActivityPlugin) {
    super(plugin.app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Diary directory")
      .setDesc("Vault-relative directory for Daily Activity daily notes. Default: X0.Diary.")
      .addText((text) => {
        text.setPlaceholder("X0.Diary").setValue(this.plugin.settings.diaryDirectory);
        text.onChange(async (value) => {
          try {
            await this.plugin.updateDiaryDirectory(value);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : "Diary directory is invalid.");
          }
        });
      });
  }
}
