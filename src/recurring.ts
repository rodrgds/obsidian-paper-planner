import { bodyStart, insertLine } from "./lines";
import { addDays, isoDate, parseIsoDate } from "./week";

export type Rule =
	| { type: "daily" }
	| { type: "days"; days: number[] }
	| { type: "monthly"; day: number }
	| { type: "yearly"; month: number; day: number }
	/** Every n days, weeks (on `days`) or months (on `day`), counted from `from`. */
	| { type: "every"; unit: "day" | "week" | "month"; n: number; days: number[]; day: number; from: number | null };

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

/** Days since 1970-01-01 for a local calendar date, free of DST shifts. */
function dayNumber(d: Date): number {
	return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

/** Interval rules without `from` count from this Monday, so their weeks stay put. */
const EPOCH = dayNumber(new Date(2024, 0, 1));

function parseDays(s: string): number[] | null {
	if (s === "weekdays") return [1, 2, 3, 4, 5];
	if (s === "weekends") return [0, 6];
	const parts = s.split(",").map((p) => p.trim());
	if (parts.length === 0 || parts.some((p) => !/^[a-z]+$/.test(p))) return null;
	const days = parts.map((p) => (p.length >= 3 ? dayIndex(p) : undefined));
	if (days.some((d) => d === undefined)) return null;
	return [...new Set(days as number[])].sort();
}

function parseEvery(s: string): Rule | null {
	let from: Date | null = null;
	const f = /^(.*?)\s+from\s+(\d{4})-(\d{2})-(\d{2})$/.exec(s);
	if (f) {
		from = new Date(Number(f[2]), Number(f[3]) - 1, Number(f[4]));
		if (from.getMonth() !== Number(f[3]) - 1 || from.getDate() !== Number(f[4])) return null;
		s = f[1];
	}
	const bi = /^biweekly\s+(.+)$/.exec(s);
	const m = bi ? null : /^every\s+(?:(other|\d+)\s+)?(day|week|month)s?(?:\s+on)?(?:\s+(.+))?$/.exec(s);
	if (!bi && !m) return null;
	const n = bi ? 2 : m?.[1] === "other" ? 2 : m?.[1] ? Number(m[1]) : 1;
	const unit = bi ? "week" : (m?.[2] as "day" | "week" | "month");
	const rest = (bi ? bi[1] : m?.[3] ?? "").trim();
	if (n < 1 || n > 366) return null;
	const base = { type: "every" as const, unit, n, days: [] as number[], day: 0, from: from ? dayNumber(from) : null };
	if (unit === "day") return rest ? null : base;
	if (unit === "week") {
		const days = rest ? parseDays(rest) : from ? [from.getDay()] : null;
		return days ? { ...base, days } : null;
	}
	const day = rest ? Number(rest) : from ? from.getDate() : NaN;
	return Number.isInteger(day) && day >= 1 && day <= 31 && (!rest || /^\d{1,2}$/.test(rest)) ? { ...base, day } : null;
}

export function parseRule(input: string): Rule | null {
	const s = input.trim().toLowerCase();
	if (s.startsWith("every ") || s.startsWith("biweekly")) return parseEvery(s);
	if (s === "daily") return { type: "daily" };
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
	const days = parseDays(s);
	return days ? { type: "days", days } : null;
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
		case "every":
			return matchesEvery(rule, d);
	}
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

function matchesEvery(rule: Extract<Rule, { type: "every" }>, d: Date): boolean {
	const day = dayNumber(d);
	if (rule.from !== null && day < rule.from) return false;
	const anchor = rule.from ?? EPOCH;
	if (rule.unit === "day") return mod(day - anchor, rule.n) === 0;
	if (rule.unit === "week") {
		if (!rule.days.includes(d.getDay())) return false;
		// Weeks start on Monday: day numbers count from a Thursday.
		const monday = (x: number) => x - mod(x - 4, 7);
		return mod((monday(day) - monday(anchor)) / 7, rule.n) === 0;
	}
	if (d.getDate() !== rule.day) return false;
	const a = new Date(anchor * 86_400_000);
	const months = d.getFullYear() * 12 + d.getMonth() - (a.getUTCFullYear() * 12 + a.getUTCMonth());
	return mod(months, rule.n) === 0;
}

/** The rule's next `count` dates from `from` on, looking at most about three years ahead. */
export function nextDates(rule: Rule, from: Date, count: number): Date[] {
	const out: Date[] = [];
	for (let i = 0; i < 1200 && out.length < count; i++) {
		const d = addDays(from, i);
		if (matches(rule, d)) out.push(d);
	}
	return out;
}

/** Comparison key for an entry line: ignores checkbox state and surrounding space. */
export function entryKey(raw: string): string {
	return raw.trim().replace(/^[-*+]\s+\[[^\]]\]\s*/, "- [ ] ");
}

export interface FillPlan {
	/** ISO date to entries to add on that day, in rule order. */
	byDate: Map<string, string[]>;
	/** ISO date to entries to take back on that day: copies from rules since edited or deleted. */
	remove: Map<string, string[]>;
	/** Updated last-filled ISO date per rule key (only current rules are kept). */
	filled: Record<string, string>;
}

/**
 * Decide which entries to add: each rule fills matching days from today through
 * today + daysAhead, but only days after the last date it already filled.
 *
 * A rule is known by its whole line, so editing one makes a new rule. The old
 * one's copies from today on, through what it filled, are taken back, so an
 * edit replaces them instead of adding to them. Past days keep theirs.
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
	const remove = new Map<string, string[]>();
	for (const [key, last] of Object.entries(filled)) {
		if (key in next) continue;
		const old = parseRecurring(key)[0];
		if (!old) continue;
		for (let d = today; isoDate(d) <= last; d = addDays(d, 1)) {
			if (!matches(old.rule, d)) continue;
			const iso = isoDate(d);
			// The same entry on the same day from the rule's new form: leave it where it is.
			const adding = byDate.get(iso);
			const kept = adding?.indexOf(old.entry) ?? -1;
			if (adding && kept >= 0) {
				adding.splice(kept, 1);
				if (adding.length === 0) byDate.delete(iso);
				continue;
			}
			remove.set(iso, [...(remove.get(iso) ?? []), old.entry]);
		}
	}
	return { byDate, remove, filled: next };
}

/** Take out one copy of each entry, as it was added: unchecked. Returns the same text if nothing changed. */
export function removeEntries(text: string, entries: string[]): string {
	const lines = text.split("\n");
	const start = bodyStart(lines);
	let changed = false;
	for (const entry of entries) {
		const at = lines.findIndex((line, i) => i >= start && line.trim() === entry.trim());
		if (at < 0) continue;
		lines.splice(at, 1);
		changed = true;
	}
	return changed ? lines.join("\n") : text;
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
