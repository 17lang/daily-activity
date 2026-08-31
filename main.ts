import { Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { writeTodayManagedBlock } from "./src/diary-writer";
import { ensureDiaryDirectorySafe, normalizeDiaryDirectory } from "./src/path-resolver";
import { scanVault, type ScanState } from "./src/scanner";
import { ScheduledScanService, type ScanReason, type ScanRunContext, type SchedulerState } from "./src/scheduler";
import { normalizeSettings, type DailyActivitySettings } from "./src/settings";

interface PluginData extends ScanState {
  settings?: DailyActivitySettings;
  scheduler?: SchedulerState;
  _scanGeneration?: number;
}

export default class DailyActivityPlugin extends Plugin {
  settings: DailyActivitySettings = normalizeSettings(undefined);
  private scanState: ScanState = {};
  private schedulerState: SchedulerState = {};
  private scheduler: ScheduledScanService | undefined;
  private scanStateGeneration = 0;
  private readonly stateCommitQueues = new Map<number, Promise<void>>();

  async onload(): Promise<void> {
    const stored = (await this.loadData()) as PluginData | null;
    this.settings = normalizeSettings(stored?.settings);
    this.scanState = {
      initialized: stored?.initialized,
      files: stored?.files ?? {},
    };
    this.schedulerState = stored?.scheduler ?? {};
    const loadedScanGeneration = stored?._scanGeneration;
    this.scanStateGeneration =
      typeof loadedScanGeneration === "number" && Number.isInteger(loadedScanGeneration)
        ? loadedScanGeneration
        : 0;

    this.addSettingTab(new DailyActivitySettingTab(this));
    this.addCommand({
      id: "scan-daily-activity-now",
      name: "Scan daily activity now",
      callback: () => this.runScan("manual"),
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
        await this.commitScanState(nextScanState, context);
        if (reason === "manual") {
          new Notice("Daily Activity baseline created. The next scan records new changes.");
        }
        return;
      }
      this.throwIfCancelled(context);
      await writeTodayManagedBlock(this.app.vault, now, this.settings.diaryDirectory, result, {
        signal: context?.signal,
        commitToken: context?.commitToken,
      });
      this.assertCanCommit(context);
      this.throwIfCancelled(context);
      await this.commitScanState(nextScanState, context);
      if (reason === "manual") {
        new Notice("Daily Activity scan complete.");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      console.error("Daily Activity scan failed", error);
      if (reason === "manual") {
        const message = error instanceof Error ? error.message : "See the developer console for details.";
        new Notice(`Daily Activity scan failed: ${message}`);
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
    } satisfies PluginData);
  }

  private async persistWithGeneration(
    nextScanState: ScanState,
    nextSchedulerState: SchedulerState,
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
    } satisfies PluginData);
  }

  private async commitScanState(
    nextScanState: ScanState,
    context?: Pick<ScanRunContext, "commitToken">,
  ): Promise<void> {
    return this.commitState(context, async () => {
      if (!this.canCommit(context)) {
        return;
      }
      await this.persistWithGeneration(nextScanState, this.schedulerState, context);
      if (!this.canCommit(context)) {
        return;
      }
      this.scanState = { ...nextScanState };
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
      await this.persistWithGeneration(this.scanState, nextSchedulerState, context);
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
