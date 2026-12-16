import { classify, parseEntries } from "./lines";

export type RadarSeverity = "critical" | "warning" | "info";

export interface RadarItem {
	id: string;
	severity: RadarSeverity;
	title: string;
	detail?: string;
	url?: string;
	category?: string;
	since?: string;
}

export interface RadarFeed {
	version: number;
	generatedAt?: string;
	items: RadarItem[];
}

export interface RadarCache {
	feed: RadarFeed;
	fetchedAt: number;
}

export interface UnfinishedTask {
	date: Date;
	dayLabel: string;
	raw: string;
	line: number;
}

const SEVERITY_RANK: Record<RadarSeverity, number> = {
	critical: 0,
	warning: 1,
	info: 2,
};

const ALLOWED_URL = /^(?:https?|obsidian):\/\//i;

function normalizeSeverity(raw: unknown): RadarSeverity {
	if (raw === "critical" || raw === "warning" || raw === "info") return raw;
	return "info";
}

function normalizeItem(raw: unknown, index: number): RadarItem | null {
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Record<string, unknown>;
	const title = typeof obj.title === "string" ? obj.title.trim() : "";
	if (!title) return null;
	const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `item-${index}-${title.slice(0, 24)}`;
	const detail = typeof obj.detail === "string" && obj.detail.trim() ? obj.detail.trim() : undefined;
	const urlRaw = typeof obj.url === "string" ? obj.url.trim() : "";
	const url = urlRaw && ALLOWED_URL.test(urlRaw) ? urlRaw : undefined;
	const category = typeof obj.category === "string" && obj.category.trim() ? obj.category.trim() : undefined;
	const since = typeof obj.since === "string" && obj.since.trim() ? obj.since.trim() : undefined;
	return {
		id,
		severity: normalizeSeverity(obj.severity),
		title,
		detail,
		url,
		category,
		since,
	};
}

/** Parse a Radar JSON response: `{ version, generatedAt, items }` or a bare `RadarItem[]`. */
export function parseRadarFeed(raw: unknown): RadarFeed | null {
	if (Array.isArray(raw)) {
		const items = raw.map((entry, i) => normalizeItem(entry, i)).filter((x): x is RadarItem => x !== null);
		return { version: 1, items };
	}
	if (!raw || typeof raw !== "object") return null;
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.items)) return null;
	const items = obj.items.map((entry, i) => normalizeItem(entry, i)).filter((x): x is RadarItem => x !== null);
	const generatedAt = typeof obj.generatedAt === "string" && obj.generatedAt.trim() ? obj.generatedAt.trim() : undefined;
	const version = typeof obj.version === "number" && Number.isFinite(obj.version) ? obj.version : 1;
	return { version, generatedAt, items };
}

/** Sort critical first, then warning, then info; oldest `since` first within a severity. */
export function sortRadarItems(items: RadarItem[]): RadarItem[] {
	return [...items].sort((a, b) => {
		const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
		if (rankDiff !== 0) return rankDiff;
		const ta = a.since ? Date.parse(a.since) : Number.POSITIVE_INFINITY;
		const tb = b.since ? Date.parse(b.since) : Number.POSITIVE_INFINITY;
		if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
		return a.title.localeCompare(b.title);
	});
}

/** Keep items that have not been snoozed for `todayIso` (YYYY-MM-DD). */
export function filterSnoozed(items: RadarItem[], snoozes: Record<string, string>, todayIso: string): RadarItem[] {
	return items.filter((item) => (snoozes[item.id] ?? "") < todayIso);
}

/** Drop expired snooze entries older than `todayIso`. */
export function pruneSnoozes(snoozes: Record<string, string>, todayIso: string): Record<string, string> {
	const next: Record<string, string> = {};
	for (const [id, day] of Object.entries(snoozes)) {
		if (typeof day === "string" && day >= todayIso) next[id] = day;
	}
	return next;
}

/** Freshness info for a Radar feed; stale when older than 30 minutes. */
export function radarFreshness(
	generatedAt: string | undefined,
	fetchedAt: number | undefined,
	nowMs: number,
): { minutes: number; stale: boolean; agoLabel: string; clockLabel: string } {
	const parsed = generatedAt ? Date.parse(generatedAt) : Number.NaN;
	const refMs = Number.isFinite(parsed) ? parsed : fetchedAt ?? nowMs;
	const diffMs = Math.max(0, nowMs - refMs);
	const minutes = Math.floor(diffMs / 60_000);
	const stale = minutes > 30;
	const agoLabel =
		minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
	const d = new Date(refMs);
	const clockLabel = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return { minutes, stale, agoLabel, clockLabel };
}

/** Collect unchecked tasks from earlier days of the current week. */
export function collectUnfinishedTasks(
	earlierDays: Array<{ date: Date; dayLabel: string; text: string }>,
): UnfinishedTask[] {
	const out: UnfinishedTask[] = [];
	for (const day of earlierDays) {
		for (const entry of parseEntries(day.text)) {
			const kind = classify(entry.raw);
			if (kind.kind === "task" && !kind.checked) {
				out.push({ date: day.date, dayLabel: day.dayLabel, raw: entry.raw, line: entry.line });
			}
		}
	}
	return out;
}
