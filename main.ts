import { Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { writeTodayManagedBlock } from "./src/diary-writer";
import { ensureDiaryDirectorySafe, normalizeDiaryDirectory } from "./src/path-resolver";
import { scanVault, type ScanState } from "./src/scanner";
import { ScheduledScanService, type ScanReason, type ScanRunContext, type SchedulerState } from "./src/scheduler";
import { normalizeSettings, type DailyActivitySettings } from "./src/settings";

interface PluginData extends ScanState {
  settings?: DailyActivitySettings;
  scheduler?: SchedulerState;
}

export default class DailyActivityPlugin extends Plugin {
  settings: DailyActivitySettings = normalizeSettings(undefined);
  private scanState: ScanState = {};
  private schedulerState: SchedulerState = {};
  private scheduler: ScheduledScanService | undefined;

  async onload(): Promise<void> {
    const stored = (await this.loadData()) as PluginData | null;
    this.settings = normalizeSettings(stored?.settings);
    this.scanState = {
      initialized: stored?.initialized,
      files: stored?.files ?? {},
    };
    this.schedulerState = stored?.scheduler ?? {};

    this.addSettingTab(new DailyActivitySettingTab(this));
    this.addCommand({
      id: "scan-daily-activity-now",
      name: "Scan daily activity now",
      callback: () => this.runScan("manual"),
    });

    this.scheduler = new ScheduledScanService({
      runScan: (reason, context) => this.runScan(reason, context),
      getState: () => this.schedulerState,
      saveState: async (state) => {
        this.schedulerState = { ...state };
        await this.persist();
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
      this.assertCanCommit(context);
      this.throwIfCancelled(context);
      if (result.baselineCreated) {
        this.assertCanCommit(context);
        this.throwIfCancelled(context);
        this.scanState = nextScanState;
        await this.persist();
        if (reason === "manual") {
          new Notice("Daily Activity baseline created. The next scan records new changes.");
        }
        return;
      }
      this.assertCanCommit(context);
      this.scanState = nextScanState;
      this.throwIfCancelled(context);
      await writeTodayManagedBlock(this.app.vault, now, this.settings.diaryDirectory, result, {
        signal: context?.signal,
        commitToken: context?.commitToken,
      });
      this.assertCanCommit(context);
      this.throwIfCancelled(context);
      await this.persist();
      this.assertCanCommit(context);
      this.throwIfCancelled(context);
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
    } satisfies PluginData);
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
