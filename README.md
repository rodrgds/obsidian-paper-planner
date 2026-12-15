# Paper Planner

[![Release](https://img.shields.io/github/v/release/rodrgds/obsidian-paper-planner)](https://github.com/rodrgds/obsidian-paper-planner/releases/latest)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.8%2B-7c3aed?logo=obsidian&logoColor=white)](https://obsidian.md)
[![License: MIT](https://img.shields.io/github/license/rodrgds/obsidian-paper-planner)](LICENSE)

A paper-style weekly planner for Obsidian, built on your daily notes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/week-dark.png">
  <img alt="A week in the planner with tasks, notes and photos" src="docs/week-light.png">
</picture>

## Features

- **Your daily notes, as a week.** Each line of a day's note is one entry, so everything stays plain Markdown.
- **Write straight on the page, with Obsidian's editor.** On desktop, each day and quarter card is a live Obsidian Live Preview editor on ruled paper, so clicking anywhere is instant and cut, paste, multi-line selection, undo, `[[links]]`, `#tags`, and hotkeys work just like in a note (`[] ` expands to a task). On mobile, tap a line to edit it in place.
- **Tasks.** Check them off right in the planner; on mobile, finished tasks move to the bottom.
- **Move things around.** On desktop, cut and paste across days or quarters like any note. On mobile, hold an entry to drag it to another day, or rest it at the left or right edge to carry it to the week or year before or after (or let go for its move/delete menu).
- **Swipe between weeks**, and between years in the year view. Swipe sideways (or two-finger swipe on a trackpad), as far as you like. **Today** brings you back.
- **Quarterly goals and a 12-week year**, with a year view of four quarters and each week's focus (see below).
- **Recurring entries**, added up to 30 days ahead (see below).
- **Follows your theme**, light or dark.
- **Pin it anywhere.** Any file ending in `.planner` (say, an empty `Planner.planner`) opens the planner, so you can bookmark it, link to it, or add it as a shortcut in Notebook Navigator.

### Drag entries between days

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/drag-dark.gif">
  <img alt="Dragging an entry from Monday to Wednesday" src="docs/drag-light.gif">
</picture>

### Drop in photos

Paste or drop an image onto a day and it is saved as an attachment and shown as a small thumbnail.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/image-drop-dark.gif">
  <img alt="Dropping a photo onto Wednesday" src="docs/image-drop-light.gif">
</picture>

## Install

Not in the community plugin list yet. Either:

- Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and add `rodrgds/obsidian-paper-planner`, or
- Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/rodrgds/obsidian-paper-planner/releases/latest) into `<vault>/.obsidian/plugins/paper-planner/`, then enable **Paper Planner** under Community plugins.

Open it from the calendar icon in the ribbon or the **Paper Planner: Open planner** command.

## Recurring entries

Put them in `daily/Recurring.md` (configurable), one per line, as an entry, then `@`, then a rule:

```
- [ ] Gym @ mon, wed, fri
Stand-up @ weekdays
- [ ] Clean the flat @ every 2 weeks sat
- [ ] Team retro @ every other week thu from 2026-12-17
Pay rent @ monthly 1
- [ ] Water the plants @ every 3 days
- [ ] Call grandma @ yearly 03-08
```

| Rule | Examples |
| --- | --- |
| Days | `daily`, `weekdays`, `weekends`, `mon, thu`, `weekly fri` |
| Months and years | `monthly 15`, `yearly 03-08` |
| Intervals | `every 2 weeks sat`, `every other week thu`, `biweekly mon, thu`, `every 3 days`, `every 2 months 15` |

Add `from YYYY-MM-DD` to an interval to choose where it starts. Without it, weeks are counted from a fixed Monday, so the pattern never shifts. While you edit the recurring note, every rule the planner understands is highlighted with its next two dates, and anything after `@` that is not a rule is underlined in red.

<img alt="The recurring note next to the planner, which shows the entries on their days" src="docs/recurring.png">

Each entry is added once to its days. Delete or move one and it stays that way. Editing a rule's text counts as a new rule, which fills the days ahead again.

## Quarterly goals

**Year** in the header shows the year's four quarters, two by two on every screen, phones included. Each quarter is a note in `quarters/`, such as `quarters/2026-Q4.md`, and each of its lines is a goal: write, tick, drag and move them as you do a day's entries. The quarter's heading shows how many goals are done, and its rule fills up to match.

The year works in 12-week stretches. A week counts towards the quarter that holds most of its days, so a quarter has 12 to 14 weeks; those after the twelfth are for review.

The week's focus is whichever of its tasks you tag `#focus`: the one or two things that move a goal forward this week. Each quarter shows a mark per week, filled once the week's focus is done and half filled while it is open; tap a mark to open that week. A recurring task on Sundays, such as `- [ ] Plan next week's focus @ sun`, keeps the habit.

The week view keeps its height for the days. Its header shows which week of its quarter it is (`Q4 Week 12 of 14`), how many goals are done, and the week's focus, to tick off or add to with **+** (it goes on the week's first day). Tap the week to see the quarter's goals and tick them off. Where the header is too narrow, the focus becomes a count in that menu; on a phone, the same line sits atop the days and scrolls away with them.

## Settings

Quarterly goals (on or off) and their folder, week start (Monday or Sunday), the recurring note, how many days ahead to fill, thumbnail height, and whether finished tasks go last.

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
