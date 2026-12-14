# Weekly Planner

[![Release](https://img.shields.io/github/v/release/rodrgds/obsidian-weekly-planner)](https://github.com/rodrgds/obsidian-weekly-planner/releases/latest)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.8%2B-7c3aed?logo=obsidian&logoColor=white)](https://obsidian.md)
[![License: MIT](https://img.shields.io/github/license/rodrgds/obsidian-weekly-planner)](LICENSE)

A paper-style weekly planner for Obsidian, built on your daily notes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The weekly planner showing a week of tasks and notes" src="docs/screenshot-light.png">
</picture>

## Features

- **Your daily notes, as a week.** Each line of a day's note is one entry, so everything stays plain Markdown.
- **Write in place.** Click a line to edit it, Enter for the next one, `[] ` for a task.
- **Tasks.** Check them off in the planner; finished ones move to the bottom.
- **Images.** Paste or drop a picture onto a day to add a small thumbnail.
- **Drag and drop** entries between days.
- **Recurring entries**, added up to 30 days ahead.
- **Follows your theme**, light or dark, and fits on mobile.

## Install

Not in the community plugin list yet. Either:

- Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and add `rodrgds/obsidian-weekly-planner`, or
- Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/rodrgds/obsidian-weekly-planner/releases/latest) into `<vault>/.obsidian/plugins/weekly-planner/`, then enable **Weekly Planner** under Community plugins.

Open it from the calendar icon in the ribbon or the **Open weekly planner** command.

## Recurring entries

Put them in `daily/Recurring.md` (configurable), one per line, as an entry, then `@`, then a rule:

```
- [ ] Gym @ mon, wed, fri
- [ ] Water the plants @ weekly sat
Pay rent @ monthly 1
Stand-up @ weekdays
- [ ] Call grandma @ yearly 03-08
```

Rules: `daily`, `weekdays`, `weekends`, a list of days (`mon, thu`), `weekly <day>`, `monthly <1-31>`, `yearly MM-DD`.

Each entry is added once to its days. Delete or move one and it stays that way. Editing a rule's text counts as a new rule, which fills the days ahead again.

## Settings

Week start (Monday or Sunday), the recurring note, how many days ahead to fill, thumbnail height, and whether finished tasks go last.

The planner uses the core Daily notes plugin's folder, date format and template, and only creates a note when you write to that day.

## Development

```sh
bun install
bun run check    # type check
bun test         # unit tests
bun run build    # main.js
OBSIDIAN_VAULT=/path/to/vault bun run install-vault
```

## License

[MIT](LICENSE)
