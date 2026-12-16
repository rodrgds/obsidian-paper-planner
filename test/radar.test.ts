import { describe, expect, test } from "bun:test";
import {
	collectUnfinishedTasks,
	filterSnoozed,
	parseRadarFeed,
	pruneSnoozes,
	radarFreshness,
	sortRadarItems,
} from "../src/radar";

describe("radar feed parsing", () => {
	test("parses versioned feed and drops unsafe URLs", () => {
		const feed = parseRadarFeed({
			version: 1,
			generatedAt: "2026-12-16T09:05:00Z",
			items: [
				{
					id: "nas.volume",
					severity: "critical",
					title: "NAS volume1 94% full",
					detail: "212 GB free",
					url: "https://nas.example.com",
					since: "2026-12-16T07:00:00Z",
				},
				{
					id: "bad.url",
					severity: "warning",
					title: "Bad link",
					url: "javascript:alert(1)",
				},
				{ title: "   " },
			],
		});
		expect(feed).not.toBeNull();
		expect(feed?.items).toHaveLength(2);
		expect(feed?.items[0].url).toBe("https://nas.example.com");
		expect(feed?.items[1].url).toBeUndefined();
	});

	test("accepts a bare array of items", () => {
		const feed = parseRadarFeed([{ id: "x", severity: "info", title: "PinePods 12h queue" }]);
		expect(feed?.version).toBe(1);
		expect(feed?.items).toHaveLength(1);
		expect(feed?.items[0].severity).toBe("info");
	});
});

describe("sorting and snoozing", () => {
	test("sorts critical before warning before info, oldest since first", () => {
		const sorted = sortRadarItems([
			{ id: "i", severity: "info", title: "Info" },
			{ id: "w2", severity: "warning", title: "Newer warn", since: "2026-12-16T08:00:00Z" },
			{ id: "c", severity: "critical", title: "Crit" },
			{ id: "w1", severity: "warning", title: "Older warn", since: "2026-12-16T06:00:00Z" },
		]);
		expect(sorted.map((x) => x.id)).toEqual(["c", "w1", "w2", "i"]);
	});

	test("snoozes items until tomorrow and prunes old snoozes", () => {
		const items = [
			{ id: "a", severity: "warning" as const, title: "A" },
			{ id: "b", severity: "warning" as const, title: "B" },
		];
		const snoozes = { a: "2026-12-16", old: "2026-12-15" };
		expect(filterSnoozed(items, snoozes, "2026-12-16").map((x) => x.id)).toEqual(["b"]);
		expect(filterSnoozed(items, snoozes, "2026-12-17").map((x) => x.id)).toEqual(["a", "b"]);
		expect(pruneSnoozes(snoozes, "2026-12-16")).toEqual({ a: "2026-12-16" });
	});
});

describe("freshness and unfinished tasks", () => {
	test("marks feed stale past 30 minutes", () => {
		const now = Date.parse("2026-12-16T10:00:00Z");
		expect(radarFreshness("2026-12-16T09:56:00Z", undefined, now)).toMatchObject({
			minutes: 4,
			stale: false,
			agoLabel: "4m ago",
		});
		expect(radarFreshness("2026-12-16T09:20:00Z", undefined, now)).toMatchObject({
			minutes: 40,
			stale: true,
		});
	});

	test("collects only unchecked tasks from earlier days", () => {
		const tasks = collectUnfinishedTasks([
			{ date: new Date(2026, 11, 14), dayLabel: "Mon", text: "- [x] Done\n- [ ] Carry over\nPlain note" },
			{ date: new Date(2026, 11, 15), dayLabel: "Tue", text: "- [ ] Second task" },
		]);
		expect(tasks.map((t) => `${t.dayLabel}: ${t.raw}`)).toEqual(["Mon: - [ ] Carry over", "Tue: - [ ] Second task"]);
	});
});
