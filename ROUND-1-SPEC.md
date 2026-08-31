# Round 1: Native plugin foundation

## Objective

Replace the local `LaunchAgent + Python` runtime with a self-contained Obsidian plugin that records daily activity without real-time full-Vault scanning.

## Public runtime contract

- The plugin only runs while Obsidian is running.
- Default scan times are `12:30` and `23:59` in the device's local time.
- The initial release exposes no custom-schedule settings UI. Its scheduler model must remain extensible for a later settings release, where every pair of effective times, including across midnight, must be at least 60 minutes apart.
- If Obsidian was closed or asleep at a scheduled time, the plugin performs at most one catch-up scan after startup or resume. It does not replay every missed point.
- File edits, moves, and renames never directly trigger an automatic full scan.
- Only one scan may run per Vault at a time.

## Activity contract

The generated daily activity block contains exactly these categories:

- `笔记`
- `白板、画布与脑图`
- `任务状态相关变动`

Known first-release file types for the second category are `.canvas`, `.excalidraw`, and `.excalidraw.md`. The display name is broader by product decision; README must state the actual supported formats.

Task activity means a Markdown checkbox marker changed between two scans. It does not include creating a task, editing task text, deleting a task, or support for third-party task-plugin metadata. The rendered entry must show the old and new checkbox markers so custom workflows remain understandable.

`只打开未触碰` is removed. Scheduled scanning cannot observe opening an unedited note reliably, so the plugin must not retain a zero-valued state, icon, legend, setting, or migration placeholder for it.

## Data and compatibility

- Use `Plugin.loadData()` and `Plugin.saveData()` for per-Vault state.
- Do not access `~/.tagfeed-diary-state.json`, `/Users/ar/bin`, a LaunchAgent, Python, or a Vault-external log file.
- On first install, create a scan baseline without turning old files into today’s activities.
- Do not modify historical diary entries. New scans only update the current day’s managed `daily-activity` block and preserve user text outside that block.
- Use the Vault API and file metadata to avoid reading unchanged file content where possible.

## Required implementation boundaries

- `main.ts`: plugin lifecycle, commands, settings registration.
- `scheduler.ts`: time normalization, next-run calculation, startup/resume catch-up, and single-flight control.
- `scanner.ts`: Vault file enumeration and changed-file detection.
- `classifier.ts`: notes and supported canvas-type file classification.
- `task-tracker.ts`: Markdown checkbox state snapshots and transition detection.
- `diary-writer.ts`: managed-block rendering and safe write behavior.
- `tests/`: scheduler, classifier, task transitions, renderer, and migration/baseline tests.

## Explicitly out of scope

- Running when Obsidian is closed.
- Reintroducing any real-time watcher to capture file opens.
- Generic support for every mind-map file format.
- A custom scan-time settings interface.
- Automatic backfill or rewriting of old diary entries.
- Task-text editing, task creation, and task deletion as task-status events.

## Gates

Coder implements this specification and records self-check evidence. Reviewer must issue a `PASS` for the same fixed commit before QA begins formal validation. QA follows `DA-QA-001-测试与验收计划.md`, including real Vault performance and clean-install evidence. No GitHub Release or community-directory submission occurs before both gates pass.
