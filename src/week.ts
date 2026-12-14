export type WeekStart = "monday" | "sunday";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function startOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

export function weekStartOf(d: Date, start: WeekStart): Date {
	const day = d.getDay();
	const offset = start === "monday" ? (day + 6) % 7 : day;
	return addDays(d, -offset);
}

export function weekDays(start: Date): Date[] {
	return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

const pad = (n: number) => String(n).padStart(2, "0");

export function isoDate(d: Date): string {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseIsoDate(s: string): Date {
	const [y, m, d] = s.split("-").map(Number);
	return new Date(y, m - 1, d);
}

export function weekdayName(d: Date): string {
	return DAY_NAMES[d.getDay()];
}

export function shortDate(d: Date): string {
	return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** "Dec 14 to 20, 2026", "Nov 30 to Dec 6, 2026", "Dec 28, 2026 to Jan 3, 2027". */
export function weekRangeLabel(start: Date): string {
	const end = addDays(start, 6);
	if (start.getFullYear() !== end.getFullYear()) {
		return `${shortDate(start)}, ${start.getFullYear()} to ${shortDate(end)}, ${end.getFullYear()}`;
	}
	const endPart = start.getMonth() === end.getMonth() ? String(end.getDate()) : shortDate(end);
	return `${shortDate(start)} to ${endPart}, ${end.getFullYear()}`;
}
