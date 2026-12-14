// Telling a trackpad's momentum from the next swipe. Once a swipe has moved a
// week, the trackpad keeps sending wheel events as it coasts, ever slower and
// the same way. A new swipe often starts before that has died down, with no
// pause between the two, so it shows only as the events speeding up again or
// turning round.

/** A swipe that has moved a week, and what has come since. */
export interface Coast {
	/** Its direction, 1 or -1. */
	dir: number;
	/** When it moved the week, in milliseconds. */
	at: number;
	/** The slowest event since, in pixels; until the finger has settled, its fastest. */
	low: number;
}

/** Events closer than this to the week moving are still the same swipe's finger. */
const SETTLE_MS = 120;
/** Below this, speed is noise. */
const MIN_SPEED = 4;

/** Whether a wheel event starts a new swipe rather than continuing `coast`'s momentum. Records it in `coast`. */
export function startsNewSwipe(coast: Coast, deltaX: number, now: number): boolean {
	const speed = Math.abs(deltaX);
	if (now - coast.at <= SETTLE_MS) {
		// The finger may still be speeding up: its momentum starts from its peak.
		coast.low = Math.max(coast.low, speed);
		return false;
	}
	const fresh = Math.sign(deltaX) !== coast.dir ? speed >= MIN_SPEED : speed > Math.max(MIN_SPEED, coast.low * 2);
	coast.low = Math.min(coast.low, speed);
	return fresh;
}
