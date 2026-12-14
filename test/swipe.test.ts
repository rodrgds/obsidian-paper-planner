import { describe, expect, test } from "bun:test";
import { startsNewSwipe } from "../src/swipe";

/** Feed wheel deltas 16 ms apart, after a swipe that moved a week at t=0 with an event of `first` pixels; returns the indices that started a new swipe. */
function newSwipes(first: number, deltas: number[]): number[] {
	const coast = { dir: Math.sign(first), at: 0, low: Math.abs(first) };
	return deltas.flatMap((d, i) => (startsNewSwipe(coast, d, 16 * (i + 1)) ? [i] : []));
}

const momentum = (from: number, n: number, k = 0.92) => Array.from({ length: n }, (_, i) => from * k ** (i + 1));

describe("trackpad momentum", () => {
	test("a long, fading momentum is the same swipe", () => {
		expect(newSwipes(40, momentum(40, 150, 0.975))).toEqual([]);
	});

	test("jittery momentum is the same swipe", () => {
		const jitter = momentum(40, 80, 0.94).map((d, i) => d * (1 + 0.3 * Math.sin(i * 7)));
		expect(newSwipes(40, jitter)).toEqual([]);
	});

	test("a finger still speeding up just after the week moved is the same swipe", () => {
		expect(newSwipes(20, [30, 45, 60, 70, ...momentum(70, 40)])).toEqual([]);
	});

	test("speeding up again during the momentum is the next swipe", () => {
		const fading = momentum(30, 12, 0.88);
		expect(newSwipes(30, [...fading, 25])).toEqual([fading.length]);
	});

	test("turning round during the momentum is the next swipe", () => {
		const fading = momentum(30, 12, 0.88);
		expect(newSwipes(30, [...fading, -10])).toEqual([fading.length]);
	});

	test("a tiny backwards jitter is not", () => {
		expect(newSwipes(30, [...momentum(30, 12, 0.88), -1])).toEqual([]);
	});
});
