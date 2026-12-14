import { describe, expect, test } from "bun:test";
import { isoDate, shortDate, weekDays, weekRangeLabel, weekStartOf, weekdayName } from "../src/week";

const d = (s: string) => {
	const [y, m, day] = s.split("-").map(Number);
	return new Date(y, m - 1, day);
};

describe("week", () => {
	test("monday start", () => {
		expect(isoDate(weekStartOf(d("2026-12-14"), "monday"))).toBe("2026-12-14");
		expect(isoDate(weekStartOf(d("2026-12-20"), "monday"))).toBe("2026-12-14");
		expect(isoDate(weekStartOf(d("2026-12-17"), "monday"))).toBe("2026-12-14");
	});
	test("sunday start", () => {
		expect(isoDate(weekStartOf(d("2026-12-14"), "sunday"))).toBe("2026-12-13");
		expect(isoDate(weekStartOf(d("2026-12-13"), "sunday"))).toBe("2026-12-13");
	});
	test("seven dates across a month boundary", () => {
		expect(weekDays(d("2026-11-30")).map(isoDate)).toEqual([
			"2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
		]);
	});
	test("labels", () => {
		expect(weekdayName(d("2026-12-14"))).toBe("Monday");
		expect(shortDate(d("2026-12-14"))).toBe("Dec 14");
		expect(weekRangeLabel(d("2026-12-14"))).toBe("Dec 14 to 20, 2026");
		expect(weekRangeLabel(d("2026-11-30"))).toBe("Nov 30 to Dec 6, 2026");
		expect(weekRangeLabel(d("2026-12-28"))).toBe("Dec 28, 2026 to Jan 3, 2027");
	});
});
