# Daily Activity

Daily Activity is an Obsidian community-plugin project for recording useful daily activity without real-time file-system watching.

## Status

Pre-alpha. This repository is the public source of truth for the future `17lang/daily-activity` plugin. It is not installable yet and does not contain a release build.

## Current product direction

- Replace real-time watcher activity with scheduled scans. The initial schedule is `12:30` and `23:59` local time.
- Keep a minimum interval of 60 minutes between effective scheduled scans.
- Record activity in three categories: notes, whiteboards/canvases/mind maps, and task-status changes.
- Prove or remove the "opened but untouched" state based on whether scheduled scanning can observe it reliably.

## Delivery gates

The first installable version will not be published until implementation self-check, independent code review, QA in a real Obsidian vault, and Community Plugin release checks are complete.

## Development

The project is being migrated from a local runtime implementation into a distributable Obsidian plugin. Architecture, supported platforms, licensing, and release artifacts are under active review.
