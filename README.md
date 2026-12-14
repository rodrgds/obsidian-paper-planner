# Weekly Planner

A week view for Obsidian that looks like a paper weekly planner. Each day is a ruled card backed by your daily note, so everything you write in the planner is plain Markdown in your vault.

- Monday, Tuesday and Wednesday on the top row; Thursday, Friday, and Saturday and Sunday stacked in the third column.
- Previous and next week arrows, a Today button, and today's card highlighted with your accent color.
- One column on narrow screens and on mobile.
- Styled only with Obsidian theme variables, so it follows your theme.

## Daily notes

The planner uses the settings of the core Daily notes plugin: its folder, date format and template. If the plugin is off, it uses the folder `daily` and the format `YYYY-MM-DD`.

Opening the planner never creates notes. A day's note is created the first time you write to that day. When a template is set, its text is used as the starting content, with `{{date}}`, `{{time}}` and `{{title}}` filled in. Templater commands are not run.

Each non-empty line of the note body (after the frontmatter) is one entry:

| Line | Shown as |
| --- | --- |
| `Call the dentist` | Text, with links, tags and formatting |
| `- Milk` | A bulleted item |
| `- [ ] Gym` | A task with a checkbox |
| `![[photo.png]]` or `![](https://...)` | An image thumbnail |

Frontmatter and every line you do not edit stay as they are.

## Writing

- Click an entry to edit its Markdown in place. Enter saves and starts a new entry below. Escape cancels. Backspace on an empty entry deletes it and moves to the entry above. Clicking elsewhere saves.
- Click the empty ruled space below a day's entries to add one at the end.
- Type `[] ` at the start of an entry to make it a task.
- Click a checkbox to check or uncheck the task in the note.
- Paste or drop an image onto a day to save it as an attachment and add it as an entry. Click a thumbnail to open the image.
- Drag an entry onto another day to move it there.
- With the planner focused, use the left and right arrow keys (or Alt with them) to change week.

The planner updates a day when its note changes on disk, except while you are editing that day.

## Recurring entries

Write recurring entries in a note, by default `daily/Recurring.md`. Each line is an entry, then ` @ `, then a rule:

```
- [ ] Gym @ mon, wed, fri
- [ ] Water the plants @ weekly sat
Pay rent @ monthly 1
Stand-up notes @ weekdays
- [ ] Call grandma @ yearly 03-08
```

| Rule | Days |
| --- | --- |
| `daily` | Every day |
| `weekdays` | Monday to Friday |
| `weekends` | Saturday and Sunday |
| `mon`, `tue`, ... | A comma-separated list of weekdays |
| `weekly <day>` | One weekday, for example `weekly fri` |
| `monthly <1-31>` | That day of every month |
| `yearly MM-DD` | That date every year |

Once a day, and whenever the recurring note changes, the plugin adds each entry (without the rule, tasks unchecked) to every matching day from today up to the number of days ahead in settings, creating daily notes as needed. A day that already has the same entry, checked or not, is skipped. Each rule remembers the last day it filled, so an entry you delete from a day is not added back. Changing a rule's text makes it a new rule.

## Settings

- **Week starts on**: Monday or Sunday.
- **Recurring note**: path of the recurring entries note.
- **Days ahead**: how far ahead recurring entries are added (default 30).
- **Image height**: maximum thumbnail height, in ruled lines (default 3).
- **Finished tasks last**: show checked tasks at the bottom of each day (default on). Only the display changes; the note keeps its order.

## Performance

The planner reads only the seven notes of the visible week, does no polling, and listens to vault changes only while it is open. Outside the view, the plugin only checks the recurring note when it changes and fills recurring entries once a day.

## Development

```
bun install
bun run check   # type check
bun test        # unit tests
bun run build   # main.js
OBSIDIAN_VAULT=/path/to/vault bun run install-vault
```

## License

MIT
