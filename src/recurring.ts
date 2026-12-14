import { bodyStart, insertLine } from "./lines";
import { addDays, isoDate, parseIsoDate } from "./week";

export type Rule =
	| { type: "daily" }
	| { type: "days"; days: number[] }
	| { type: "monthly"; day: number }
	| { type: "yearly"; month: number; day: number };

export interface RecurringItem {
	/** The full source line; identifies the rule in plugin data. */
	key: string;
	/** Entry markdown to add, tasks unchecked. */
	entry: string;
	rule: Rule;
}

const DAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function dayIndex(s: string): number | undefined {
	return DAYS[s.trim().toLowerCase().slice(0, 3)];
}

export function parseRule(input: string): Rule | null {
	const s = input.trim().toLowerCase();
	if (s === "daily") return { type: "daily" };
	if (s === "weekdays") return { type: "days", days: [1, 2, 3, 4, 5] };
	if (s === "weekends") return { type: "days", days: [0, 6] };
	let m = /^weekly\s+(\w+)$/.exec(s);
	if (m) {
		const d = dayIndex(m[1]);
		return d === undefined ? null : { type: "days", days: [d] };
	}
	m = /^monthly\s+(\d{1,2})$/.exec(s);
	if (m) {
		const day = Number(m[1]);
		return day >= 1 && day <= 31 ? { type: "monthly", day } : null;
	}
	m = /^yearly\s+(\d{1,2})-(\d{1,2})$/.exec(s);
	if (m) {
		const month = Number(m[1]);
		const day = Number(m[2]);
		return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { type: "yearly", month, day } : null;
	}
	const parts = s.split(",").map((p) => p.trim());
	if (parts.length === 0 || parts.some((p) => !/^[a-z]+$/.test(p))) return null;
	const days = parts.map((p) => (p.length >= 3 ? dayIndex(p) : undefined));
	if (days.some((d) => d === undefined)) return null;
	return { type: "days", days: [...new Set(days as number[])].sort() };
}

export function parseRecurring(text: string): RecurringItem[] {
	const lines = text.split("\n");
	const out: RecurringItem[] = [];
	for (let i = bodyStart(lines); i < lines.length; i++) {
		const line = lines[i].replace(/\r$/, "").trimEnd();
		const m = /^(.*\S)\s+@\s+(\S.*)$/.exec(line);
		if (!m) continue;
		const rule = parseRule(m[2]);
		if (!rule) continue;
		const entry = m[1].replace(/^(\s*[-*+]\s+\[)[^\]](\])/, "$1 $2");
		out.push({ key: line, entry, rule });
	}
	return out;
}

export function matches(rule: Rule, d: Date): boolean {
	switch (rule.type) {
		case "daily":
			return true;
		case "days":
			return rule.days.includes(d.getDay());
		case "monthly":
			return d.getDate() === rule.day;
		case "yearly":
			return d.getMonth() + 1 === rule.month && d.getDate() === rule.day;
	}
}

/** Comparison key for an entry line: ignores checkbox state and surrounding space. */
export function entryKey(raw: string): string {
	return raw.trim().replace(/^[-*+]\s+\[[^\]]\]\s*/, "- [ ] ");
}

export interface FillPlan {
	/** ISO date to entries to add on that day, in rule order. */
	byDate: Map<string, string[]>;
	/** Updated last-filled ISO date per rule key (only current rules are kept). */
	filled: Record<string, string>;
}

/**
 * Decide which entries to add: each rule fills matching days from today through
 * today + daysAhead, but only days after the last date it already filled.
 */
export function planFill(
	items: RecurringItem[],
	filled: Record<string, string>,
	today: Date,
	daysAhead: number,
): FillPlan {
	const byDate = new Map<string, string[]>();
	const next: Record<string, string> = {};
	const end = addDays(today, Math.max(0, daysAhead));
	const endIso = isoDate(end);
	for (const item of items) {
		const last = filled[item.key];
		let d = today;
		if (last && last >= isoDate(today)) d = addDays(parseIsoDate(last), 1);
		for (; isoDate(d) <= endIso; d = addDays(d, 1)) {
			if (!matches(item.rule, d)) continue;
			const iso = isoDate(d);
			const list = byDate.get(iso) ?? [];
			if (!list.includes(item.entry)) list.push(item.entry);
			byDate.set(iso, list);
		}
		next[item.key] = last && last > endIso ? last : endIso;
	}
	return { byDate, filled: next };
}

/** Append entries the note does not already contain. Returns the same text if nothing changed. */
export function mergeEntries(text: string, entries: string[]): string {
	const lines = text.split("\n");
	const present = new Set(lines.slice(bodyStart(lines)).map(entryKey));
	let out = text;
	for (const entry of entries) {
		const key = entryKey(entry);
		if (present.has(key)) continue;
		present.add(key);
		out = insertLine(null, null, entry)(out).text;
	}
	return out;
}
