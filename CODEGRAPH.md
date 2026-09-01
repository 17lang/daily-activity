# CODEGRAPH

- Source root: `/Users/ar/Projects_src/ob-daily-activity`. Old Vault path `/Users/ar/Downloads/Syn/Ob/Ob.temp/P02-软件项目/ob-daily-activity/02-processing/daily-activity` is a read-only rollback copy.
- `main.ts`: Obsidian lifecycle, persistent settings, command, folder-management settings UI, startup/resume scheduling, per-day cumulative activity state.
- `src/scheduler.ts`: fixed default schedule, future-safe gap validation, catch-up and single-flight execution.
- `src/scanner.ts`: Vault-only file comparison, folder-management filtering, first-run same-day file backfill, baseline and task-status routing.
- `src/classifier.ts`: supported note and canvas format classification plus exclusions.
- `src/folder-filter.ts`: normalized Vault-relative whitelist/blacklist scan policy, including root whitelist semantics, blacklist root rejection, dedupe, and invalid retained-folder detection for settings UI.
- `src/task-tracker.ts`: native Markdown checkbox marker snapshots and transitions.
- `src/diary-writer.ts`: current-day managed-block rendering, same-day activity merge/dedupe, and Vault API writes.
- `src/path-resolver.ts` / `src/settings.ts`: normalized Vault-relative diary directory setting plus persisted folder-management policy.
- `manifest.json`: Obsidian community-plugin metadata; V1 is desktop-only (`isDesktopOnly: true`) because path safety depends on desktop file-system capabilities.
- `versions.json`: Obsidian community-plugin version compatibility map; each release version must map to the corresponding minimum Obsidian app version from `manifest.json`.
- `tests/`: unit coverage for scheduler, classification, task tracking, scanning, managed blocks and settings normalization.

Validation commands:

```bash
npm test
npm run build
```
