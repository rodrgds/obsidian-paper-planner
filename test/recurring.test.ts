import { describe, expect, test } from "bun:test";
import { matches, mergeEntries, nextDates, parseRecurring, parseRule, planFill, removeEntries } from "../src/recurring";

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
	test("an edited rule takes its copies back from today on, and the new one fills in", () => {
		const old = "- [ ] Cut nails @ sat";
		const renamed = parseRecurring("- [ ] Nails @ sat")[0];
		const plan = planFill([renamed], { [old]: "2026-12-27" }, d("2026-12-14"), 14);
		expect([...plan.remove.entries()]).toEqual([
			["2026-12-19", ["- [ ] Cut nails"]],
			["2026-12-26", ["- [ ] Cut nails"]],
		]);
		expect([...plan.byDate.entries()]).toEqual([
			["2026-12-19", ["- [ ] Nails"]],
			["2026-12-26", ["- [ ] Nails"]],
		]);
		expect(plan.filled).toEqual({ [renamed.key]: "2026-12-28" });
	});
	test("a rescheduled rule leaves the days it still covers alone", () => {
		const wider = parseRecurring("- [ ] Gym @ mon, wed")[0];
		const plan = planFill([wider], { "- [ ] Gym @ mon": "2026-12-21" }, d("2026-12-14"), 7);
		expect([...plan.remove.entries()]).toEqual([]);
		expect([...plan.byDate.entries()]).toEqual([["2026-12-16", ["- [ ] Gym"]]]);
	});
	test("a deleted rule takes back only what it filled", () => {
		const plan = planFill([], { "Stand-up @ weekdays": "2026-12-15" }, d("2026-12-14"), 30);
		expect([...plan.remove.entries()]).toEqual([
			["2026-12-14", ["Stand-up"]],
			["2026-12-15", ["Stand-up"]],
		]);
	});
});

describe("removeEntries", () => {
	test("removes one unchecked copy, keeping done ones and everything else", () => {
		const t = "---\na: 1\n---\n- [x] Nails\nCall mum\n- [ ] Nails\n- [ ] Nails\n";
		expect(removeEntries(t, ["- [ ] Nails"])).toBe("---\na: 1\n---\n- [x] Nails\nCall mum\n- [ ] Nails\n");
	});
	test("returns the same text when there is nothing to remove", () => {
		const t = "- [x] Nails\n";
		expect(removeEntries(t, ["- [ ] Nails"])).toBe(t);
	});
});

describe("mergeEntries", () => {
	test("skips entries present regardless of checkbox state", () => {
		expect(mergeEntries("---\na: 1\n---\n- [x] Gym\n", ["- [ ] Gym", "Read"])).toBe("---\na: 1\n---\n- [x] Gym\nRead\n");
		const t = "Read\n";
		expect(mergeEntries(t, ["Read"])).toBe(t);
	});
});

describe("interval rules", () => {
	const on = (rule: string, from: string, to: string) => {
		const r = parseRule(rule);
		if (!r) throw new Error(`no rule: ${rule}`);
		const out: string[] = [];
		for (let x = d(from); x <= d(to); x = new Date(x.getFullYear(), x.getMonth(), x.getDate() + 1)) {
			if (matches(r, x)) out.push(`${x.getMonth() + 1}-${x.getDate()}`);
		}
		return out;
	};

	test("every 2 weeks on given days, counted from the start date's week", () => {
		expect(on("every 2 weeks mon, thu from 2026-12-14", "2026-12-01", "2027-01-10")).toEqual([
			"12-14",
			"12-17",
			"12-28",
			"12-31",
		]);
	});

	test("every other week and biweekly mean every 2 weeks", () => {
		const two = on("every 2 weeks fri from 2026-12-14", "2026-12-14", "2027-01-31");
		expect(on("every other week fri from 2026-12-14", "2026-12-14", "2027-01-31")).toEqual(two);
		expect(on("biweekly fri from 2026-12-14", "2026-12-14", "2027-01-31")).toEqual(two);
	});

	test("a week rule without days repeats the start date's weekday", () => {
		expect(on("every 3 weeks from 2026-12-16", "2026-12-01", "2027-01-31")).toEqual(["12-16", "1-6", "1-27"]);
	});

	test("without a start date the weeks are counted from a fixed Monday, so the pattern is stable", () => {
		const a = on("every 2 weeks mon", "2026-12-01", "2027-01-31");
		expect(a.length).toBe(4);
		expect(a).toEqual(on("every 2 weeks on mon", "2026-12-01", "2027-01-31"));
	});

	test("every N days and every N months", () => {
		expect(on("every 3 days from 2026-12-30", "2026-12-28", "2027-01-08")).toEqual(["12-30", "1-2", "1-5", "1-8"]);
		expect(on("every 2 months 15 from 2026-11-01", "2026-10-01", "2027-04-30")).toEqual(["11-15", "1-15", "3-15"]);
		expect(on("every month 31", "2027-01-01", "2027-04-30")).toEqual(["1-31", "3-31"]);
	});

	test("rejects incomplete interval rules", () => {
		for (const s of ["every 2 weeks", "every 0 days", "every 2 months", "every 2 days mon", "biweekly", "every 2 weeks mon from 2026-13-01"])
			expect(parseRule(s)).toBeNull();
	});

	test("next dates for the rule hint", () => {
		const r = parseRule("every 2 weeks mon from 2026-12-14");
		if (!r) throw new Error("no rule");
		expect(nextDates(r, d("2026-12-15"), 2).map((x) => x.getDate())).toEqual([28, 11]);
		const never = parseRule("yearly 02-30");
		if (!never) throw new Error("no rule");
		expect(nextDates(never, d("2026-12-15"), 2)).toEqual([]);
	});
});
