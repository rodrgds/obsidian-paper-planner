// Highlights the rules in the recurring note while you edit it: a rule the
// planner understands is tinted and followed by its next dates; anything
// after " @ " that is not a rule is underlined. Every other note costs one
// path comparison per document change or scroll.

import { RangeSetBuilder } from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	type EditorView,
	ViewPlugin,
	type ViewUpdate,
	WidgetType,
} from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { nextDates, parseRule } from "./recurring";
import { shortDate } from "./week";

const RULE_LINE = /^(.*\S)\s+@\s+(\S.*)$/;
const ok = Decoration.mark({ class: "wp-rule" });
const bad = Decoration.mark({ class: "wp-rule is-invalid", attributes: { title: "Not a rule the planner knows" } });

class HintWidget extends WidgetType {
	constructor(
		private readonly text: string,
		private readonly invalid: boolean,
	) {
		super();
	}
	eq(other: HintWidget): boolean {
		return other.text === this.text && other.invalid === this.invalid;
	}
	toDOM(): HTMLElement {
		return createSpan({ cls: this.invalid ? "wp-rule-hint is-invalid" : "wp-rule-hint", text: this.text });
	}
	ignoreEvent(): boolean {
		return true;
	}
}

function weekdayShort(d: Date): string {
	return d.toLocaleDateString(undefined, { weekday: "short" });
}

function hintFor(rule: string, today: Date): { text: string; invalid: boolean } {
	const parsed = parseRule(rule);
	if (!parsed) return { text: "not a rule", invalid: true };
	const next = nextDates(parsed, today, 2);
	if (next.length === 0) return { text: "never", invalid: true };
	const label = (d: Date) =>
		`${weekdayShort(d)} ${shortDate(d)}${d.getFullYear() === today.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
	return { text: next.map(label).join(", "), invalid: false };
}

function build(view: EditorView): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	const doc = view.state.doc;
	// Lines inside frontmatter are not entries.
	let bodyFrom = 0;
	if (doc.lines > 1 && doc.line(1).text.trim() === "---") {
		for (let i = 2; i <= Math.min(doc.lines, 200); i++) {
			if (doc.line(i).text.trim() === "---") {
				bodyFrom = doc.line(i).to + 1;
				break;
			}
		}
	}
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const hints = new Map<string, { text: string; invalid: boolean }>();
	for (const { from, to } of view.visibleRanges) {
		for (let pos = Math.max(from, bodyFrom); pos <= to; ) {
			const line = doc.lineAt(pos);
			const m = RULE_LINE.exec(line.text.trimEnd());
			if (m) {
				const at = line.text.indexOf("@", m[1].length);
				const rule = m[2];
				let hint = hints.get(rule);
				if (!hint) {
					hint = hintFor(rule, today);
					hints.set(rule, hint);
				}
				const end = line.from + line.text.trimEnd().length;
				builder.add(line.from + at, end, hint.invalid ? bad : ok);
				builder.add(end, end, Decoration.widget({ widget: new HintWidget(hint.text, hint.invalid), side: 1 }));
			}
			pos = line.to + 1;
		}
	}
	return builder.finish();
}

/** The editor extension; `isRecurring` says whether a note path is the recurring note. */
export function recurringHighlight(isRecurring: (path: string) => boolean) {
	const active = (view: EditorView) => {
		const path = view.state.field(editorInfoField, false)?.file?.path;
		return path !== undefined && isRecurring(path);
	};
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = active(view) ? build(view) : Decoration.none;
			}
			update(update: ViewUpdate): void {
				if (!update.docChanged && !update.viewportChanged) return;
				this.decorations = active(update.view) ? build(update.view) : Decoration.none;
			}
		},
		{ decorations: (plugin) => plugin.decorations },
	);
}
