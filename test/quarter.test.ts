import { describe, expect, test } from "bun:test";
import { focusTasks, goalProgress, plainText, quarterOf, quarterPath, quarterRange, quarterWeeks, weekInQuarter } from "../src/quarter";
import { isoDate } from "../src/week";

const d = (s: string) => {
	const [y, m, day] = s.split("-").map(Number);
	return new Date(y, m - 1, day);
};

describe("quarters", () => {
	test("calendar quarters", () => {
		expect(quarterOf(d("2026-01-01"))).toEqual({ year: 2026, q: 1 });
		expect(quarterOf(d("2026-03-31"))).toEqual({ year: 2026, q: 1 });
		expect(quarterOf(d("2026-04-01"))).toEqual({ year: 2026, q: 2 });
		expect(quarterOf(d("2026-12-31"))).toEqual({ year: 2026, q: 4 });
		expect(quarterRange(1)).toBe("Jan to Mar");
		expect(quarterRange(4)).toBe("Oct to Dec");
		expect(quarterPath("quarters", { year: 2026, q: 4 })).toBe("quarters/2026-Q4.md");
		expect(quarterPath("", { year: 2027, q: 1 })).toBe("2027-Q1.md");
	});

	// A week belongs to the quarter holding most of its days.
	test("weeks of a quarter, Monday start", () => {
		const q4 = quarterWeeks({ year: 2026, q: 4 }, "monday").map(isoDate);
		// Oct 1 2026 is a Thursday: that week is Q4's first.
		expect(q4[0]).toBe("2026-09-28");
		expect(q4[q4.length - 1]).toBe("2026-12-28");
		expect(q4).toHaveLength(14);
		const q1 = quarterWeeks({ year: 2027, q: 1 }, "monday").map(isoDate);
		expect(q1[0]).toBe("2027-01-04");
		expect(q1[q1.length - 1]).toBe("2027-03-22");
		expect(q1).toHaveLength(12);
	});

	test("week number within its quarter", () => {
		expect(weekInQuarter(d("2026-12-14"), "monday")).toEqual({ quarter: { year: 2026, q: 4 }, week: 12, weeks: 14 });
		expect(weekInQuarter(d("2026-09-28"), "monday")).toEqual({ quarter: { year: 2026, q: 4 }, week: 1, weeks: 14 });
		// Dec 28 2026 to Jan 3 2027: four days in December.
		expect(weekInQuarter(d("2026-12-28"), "monday").quarter).toEqual({ year: 2026, q: 4 });
		expect(weekInQuarter(d("2027-01-04"), "monday")).toEqual({ quarter: { year: 2027, q: 1 }, week: 1, weeks: 12 });
		// Sunday weeks: Sep 27 to Oct 3 2026 has three days in October.
		expect(weekInQuarter(d("2026-09-27"), "sunday").quarter).toEqual({ year: 2026, q: 3 });
		// Non-midnight Date still resolves the week number.
		expect(weekInQuarter(new Date(2026, 11, 14, 15, 30), "monday")).toEqual({ quarter: { year: 2026, q: 4 }, week: 12, weeks: 14 });
	});
});

describe("goals and focus", () => {
	test("progress counts tasks only", () => {
		const text = "---\ntags: [x]\n---\n- [x] Launch the course\n- [ ] Run a half marathon\nSome note\n- [X] Read 6 books\n";
		expect(goalProgress(text)).toEqual({ done: 2, total: 3 });
		expect(goalProgress("")).toEqual({ done: 0, total: 0 });
	});

	test("focus tasks carry the #focus tag", () => {
		const text = "- [ ] Ship the landing page #focus\n- [x] #Focus Write chapter 1\n- [ ] Gym\n- [ ] Not #focused\nPlain #focus line\n";
		expect(focusTasks(text)).toEqual([
			{ line: 0, raw: "- [ ] Ship the landing page #focus", checked: false },
			{ line: 1, raw: "- [x] #Focus Write chapter 1", checked: true },
		]);
	});
});

describe("summary text", () => {
	test("links, tags and marks", () => {
		expect(plainText("Ship [[Landing page|the page]] **today** #focus")).toBe("Ship the page today");
		expect(plainText("#focus Read [docs](https://x.y) and [[Book]]")).toBe("Read docs and Book");
		expect(plainText("Keep #focused and #work")).toBe("Keep #focused and #work");
	});
});
