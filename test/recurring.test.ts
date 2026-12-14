import { describe, expect, test } from "bun:test";
import { matches, mergeEntries, parseRecurring, parseRule, planFill } from "../src/recurring";

const d = (s: string) => {
	const [y, m, day] = s.split("-").map(Number);
	return new Date(y, m - 1, day);
};

describe("parseRule", () => {
	test("all forms", () => {
		expect(parseRule("daily")).toEqual({ type: "daily" });
		expect(parseRule("weekdays")).toEqual({ type: "days", days: [1, 2, 3, 4, 5] });
		expect(parseRule("weekends")).toEqual({ type: "days", days: [0, 6] });
		expect(parseRule("mon, wed, fri")).toEqual({ type: "days", days: [1, 3, 5] });
		expect(parseRule("weekly Tue")).toEqual({ type: "days", days: [2] });
		expect(parseRule("monthly 15")).toEqual({ type: "monthly", day: 15 });
		expect(parseRule("yearly 03-08")).toEqual({ type: "yearly", month: 3, day: 8 });
	});
	test("rejects junk", () => {
		for (const s of ["", "monthly 40", "yearly 13-01", "someday", "mo", "weekly xyz"]) expect(parseRule(s)).toBeNull();
	});
});

describe("parseRecurring", () => {
	test("splits entry and rule, unchecks tasks, ignores other lines", () => {
		const items = parseRecurring("---\na: 1\n---\n# Recurring\n- [x] Gym @ mon, wed, fri\nmail me@x.com @ monthly 1\nno rule here\nbad @ never\n");
		expect(items).toEqual([
			{ key: "- [x] Gym @ mon, wed, fri", entry: "- [ ] Gym", rule: { type: "days", days: [1, 3, 5] } },
			{ key: "mail me@x.com @ monthly 1", entry: "mail me@x.com", rule: { type: "monthly", day: 1 } },
		]);
	});
});

describe("matches", () => {
	test("dates", () => {
		expect(matches({ type: "days", days: [1, 2, 3, 4, 5] }, d("2026-12-19"))).toBe(false); // Saturday
		expect(matches({ type: "days", days: [0, 6] }, d("2026-12-19"))).toBe(true);
		expect(matches({ type: "monthly", day: 14 }, d("2026-12-14"))).toBe(true);
		expect(matches({ type: "yearly", month: 12, day: 25 }, d("2026-12-25"))).toBe(true);
		expect(matches({ type: "yearly", month: 12, day: 25 }, d("2026-11-25"))).toBe(false);
	});
});

describe("planFill", () => {
	const gym = parseRecurring("- [ ] Gym @ mon, wed, fri")[0];
	test("fills matching days from today through days ahead", () => {
		const plan = planFill([gym], {}, d("2026-12-14"), 7);
		expect([...plan.byDate.keys()]).toEqual(["2026-12-14", "2026-12-16", "2026-12-18", "2026-12-21"]);
		expect(plan.filled).toEqual({ [gym.key]: "2026-12-21" });
	});
	test("only fills days after the last filled date", () => {
		const plan = planFill([gym], { [gym.key]: "2026-12-21" }, d("2026-12-16"), 7);
		expect([...plan.byDate.keys()]).toEqual(["2026-12-23"]);
		expect(plan.filled[gym.key]).toBe("2026-12-23");
	});
	test("a stale last date starts at today, and removed rules are dropped", () => {
		const plan = planFill([gym], { [gym.key]: "2026-01-01", "old @ daily": "2026-12-30" }, d("2026-12-18"), 0);
		expect([...plan.byDate.entries()]).toEqual([["2026-12-18", ["- [ ] Gym"]]]);
		expect(plan.filled).toEqual({ [gym.key]: "2026-12-18" });
	});
});

describe("mergeEntries", () => {
	test("skips entries present regardless of checkbox state", () => {
		expect(mergeEntries("---\na: 1\n---\n- [x] Gym\n", ["- [ ] Gym", "Read"])).toBe("---\na: 1\n---\n- [x] Gym\nRead\n");
		const t = "Read\n";
		expect(mergeEntries(t, ["Read"])).toBe(t);
	});
});
