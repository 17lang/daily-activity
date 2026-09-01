# Daily Activity

Daily Activity is an Obsidian community-plugin project that records useful daily activity without real-time full-Vault watching.

Version `0.1.1` is the release candidate that adds Folder management. The earlier GitHub `0.1.0` release does not include Folder management.

## Round 1 behavior

- The plugin runs only while Obsidian is open, with fixed local-time scans at `12:30` and `23:59`.
- It can perform at most one same-day catch-up scan after startup or resume; it never replays all missed scan points.
- Editing, moving, and renaming files never trigger an automatic full scan outside the planned points.
- A single-flight guard prevents overlapping scans.
- The first run creates a per-Vault baseline without recording old files as today's activity.
- New output has exactly three categories: `笔记`, `白板、画布与脑图`, and `任务状态相关变动`.
- Supported board/canvas formats are `.canvas`, `.excalidraw`, and `.excalidraw.md`. Other mind-map formats are not supported in V1.
- Task activity records only native Markdown checkbox marker changes between `[ ]`, `[/]`, `[x]`, and `[-]`. Task creation, deletion, text edits, and third-party task metadata are excluded.
- “只打开未触碰” is intentionally removed. A scheduled scan cannot observe opening an unchanged note reliably.

## Settings and data

The Settings Tab has these V1 settings:

- **Diary directory** defaults to `X0.Diary`, accepts only normalized Vault-relative paths, and is persisted through Obsidian plugin data so it survives restarts.
- **Folder management** controls scan scope with one active mode at a time. Whitelist and blacklist lists are both preserved when switching modes, but only the active mode applies.

Folder management behavior:

- Whitelist mode with an empty list scans the whole Vault, still excluding fixed ignored folders and the diary output folder.
- Whitelist mode with selected folders scans only those folders and their descendants.
- Selecting the Vault root in whitelist mode is allowed and means whole-Vault scanning with the same exclusions.
- Blacklist mode with an empty list scans the whole Vault, still excluding fixed ignored folders and the diary output folder.
- Blacklist mode with selected folders scans the whole Vault except those folders and their descendants.
- The Vault root is not a valid blacklist selection.
- Missing, moved, or renamed configured folders remain in settings and are marked invalid until removed or re-added.
- V1 has no custom scan-time settings UI.

V1 is desktop-only. The Community Plugin manifest sets `isDesktopOnly` to `true` because diary directory safety resolves the vault root and the resolved diary path through Obsidian's desktop adapter plus CommonJS `fs`/`path` capabilities, then enforces a real-path boundary. If a path resolves outside Vault root (including symlink chains that escape), the configuration is rejected. If these desktop capabilities or real-path resolution are unavailable, the validation fails closed and the operation is blocked with a clear error. The production bundle does not dynamically import `node:fs/promises`.

Mobile and non-desktop adapters are not supported in the first release. Without the required desktop file-system capabilities, V1 fails closed instead of claiming mobile symlink protection.

Daily Activity stores its own per-Vault scan state through Obsidian's plugin data API. It does not read or migrate `~/.tagfeed-diary-state.json`, does not use Python, LaunchAgents, external processes, or absolute Vault paths, and makes no network requests.

Only the current day's managed `daily-activity` block is updated. Text outside that block and historical diary entries are left unchanged.

## Development

```bash
npm install
npm test
npm run build
```

`npm run build` produces `main.js`. The build output, `manifest.json`, `versions.json`, and the repository-root MIT license are required release assets, but release packaging and publication remain gated on independent review and QA.

## Delivery gates

Each release candidate must pass implementation self-check, independent code review, QA in a real Obsidian Vault, and Community Plugin release checks before publication.
