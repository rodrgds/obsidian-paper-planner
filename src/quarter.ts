/** Quarters, their weeks, goals and each week's focus. Pure helpers. */
import { classify, parseEntries } from "./lines";
import { addDays, isoDate, type WeekStart, weekStartOf } from "./week";

export interface Quarter {
	year: number;
	/** 1 to 4. */
	q: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function quarterOf(d: Date): Quarter {
	return { year: d.getFullYear(), q: Math.floor(d.getMonth() / 3) + 1 };
}

export function nextQuarter({ year, q }: Quarter): Quarter {
	return q === 4 ? { year: year + 1, q: 1 } : { year, q: q + 1 };
}

/** "Oct to Dec". */
export function quarterRange(q: number): string {
	return `${MONTHS[(q - 1) * 3]} to ${MONTHS[(q - 1) * 3 + 2]}`;
}

/** "quarters/2026-Q4.md". */
export function quarterPath(folder: string, { year, q }: Quarter): string {
	const dir = folder.trim().replace(/^\/+|\/+$/g, "");
	return `${dir ? `${dir}/` : ""}${year}-Q${q}.md`;
}

/** The quarter a week counts towards: the one holding most of its days. */
function quarterOfWeek(start: Date): Quarter {
	return quarterOf(addDays(start, 3));
}

/** The first day of every week that counts towards the quarter, in order (13 or 14). */
export function quarterWeeks(quarter: Quarter, weekStart: WeekStart): Date[] {
	const first = new Date(quarter.year, (quarter.q - 1) * 3, 1);
	let start = weekStartOf(first, weekStart);
	const same = (a: Quarter) => a.year === quarter.year && a.q === quarter.q;
	if (!same(quarterOfWeek(start))) start = addDays(start, 7);
	const weeks: Date[] = [];
	for (; same(quarterOfWeek(start)); start = addDays(start, 7)) weeks.push(start);
	return weeks;
}

/** Which quarter the week starting on `start` counts towards, and its number there. */
export function weekInQuarter(start: Date, weekStart: WeekStart): { quarter: Quarter; week: number; weeks: number } {
	const quarter = quarterOfWeek(start);
	const weeks = quarterWeeks(quarter, weekStart);
	const target = isoDate(start);
	const week = weeks.findIndex((w) => isoDate(w) === target) + 1;
	return { quarter, week, weeks: weeks.length };
}

/** How many of a quarter note's tasks are done. */
export function goalProgress(text: string): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (const entry of parseEntries(text)) {
		const kind = classify(entry.raw);
		if (kind.kind !== "task") continue;
		total++;
		if (kind.checked) done++;
	}
	return { done, total };
}

const FOCUS = /(^|\s)#focus(?=$|[\s.,;:!?)])/i;

export function isFocus(raw: string): boolean {
	const kind = classify(raw);
	return kind.kind === "task" && FOCUS.test(kind.text);
}

export interface FocusTask {
	line: number;
	raw: string;
	checked: boolean;
}

/** The tasks of a daily note tagged #focus: what the week is for. */
export function focusTasks(text: string): FocusTask[] {
	const out: FocusTask[] = [];
	for (const entry of parseEntries(text)) {
		if (!isFocus(entry.raw)) continue;
		const kind = classify(entry.raw);
		out.push({ line: entry.line, raw: entry.raw, checked: kind.kind === "task" && kind.checked });
	}
	return out;
}

/** An entry's text for a one-line summary: links as their names, no #focus tag or emphasis marks. */
export function plainText(text: string): string {
	return text
		.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) => alias ?? target)
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(new RegExp(FOCUS.source, "gi"), "$1")
		.replace(/(\*\*|__|~~|==|`)/g, "")
		.replace(/\s+/g, " ")
		.trim();
}
