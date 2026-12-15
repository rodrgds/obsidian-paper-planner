/** Pure helpers for reading and editing the body lines of a daily note. */

export interface Entry {
	/** Line index in the full note text (frontmatter included). */
	line: number;
	raw: string;
}

export type EntryKind =
	| { kind: "task"; checked: boolean; text: string }
	| { kind: "list"; text: string }
	| { kind: "image"; target: string; embed: boolean }
	| { kind: "text"; text: string };

/** Result of an edit: the new note text and the line the edit landed on (-1 if none). */
export interface EditResult {
	text: string;
	line: number;
}

export type Edit = (text: string) => EditResult;

const TASK = /^(\s*[-*+]\s+\[)([^\]])(\]\s?)(.*)$/;
const LIST = /^\s*[-*+]\s+(.*)$/;
const WIKI_IMAGE = /^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/;
const MD_IMAGE = /^!\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)$/;

export function bodyStart(lines: string[]): number {
	if (lines.length === 0 || lines[0].trim() !== "---") return 0;
	for (let i = 1; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "---" || t === "...") return i + 1;
	}
	return 0;
}

/** Split a note into its frontmatter prefix (including trailing newline, or "") and body text. */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
	const normalized = text.replace(/\r\n/g, "\n");
	const lines = normalized.split("\n");
	const start = bodyStart(lines);
	if (start === 0) return { frontmatter: "", body: normalized.replace(/\n$/, "") };
	return {
		frontmatter: `${lines.slice(0, start).join("\n")}\n`,
		body: lines.slice(start).join("\n").replace(/\n$/, ""),
	};
}

/** Rejoin frontmatter and editor body into file text. */
export function joinFrontmatter(frontmatter: string, body: string): string {
	const clean = body.replace(/\r\n/g, "\n");
	const withNewline = clean ? `${clean}\n` : "";
	return frontmatter ? frontmatter + withNewline : withNewline;
}

export function parseEntries(text: string): Entry[] {
	const lines = text.split("\n");
	const out: Entry[] = [];
	for (let i = bodyStart(lines); i < lines.length; i++) {
		const raw = lines[i].replace(/\r$/, "");
		if (raw.trim() !== "") out.push({ line: i, raw });
	}
	return out;
}

export function classify(raw: string): EntryKind {
	const trimmed = raw.trim();
	const task = TASK.exec(raw);
	if (task) return { kind: "task", checked: task[2] !== " ", text: task[4] };
	const wiki = WIKI_IMAGE.exec(trimmed);
	if (wiki) return { kind: "image", target: wiki[1].trim(), embed: true };
	const md = MD_IMAGE.exec(trimmed);
	if (md) return { kind: "image", target: md[1], embed: false };
	const list = LIST.exec(raw);
	if (list) return { kind: "list", text: list[1] };
	return { kind: "text", text: raw };
}

/** Typing `[] ` (or `[ ] `) at the start of an entry makes it a task. */
export function expandShortcuts(raw: string): string {
	return raw.replace(/^\[ ?\] /, "- [ ] ");
}

/** Find a line by index, falling back to the first body line with the same text. */
export function locate(lines: string[], line: number, expected: string): number {
	const same = (i: number) => lines[i] !== undefined && lines[i].replace(/\r$/, "") === expected;
	if (same(line)) return line;
	for (let i = bodyStart(lines); i < lines.length; i++) if (same(i)) return i;
	return -1;
}

export function toggleTask(line: number, expected: string): Edit {
	return (text) => {
		const lines = text.split("\n");
		const i = locate(lines, line, expected);
		const m = i < 0 ? null : TASK.exec(lines[i]);
		if (!m) return { text, line: -1 };
		lines[i] = `${m[1]}${m[2] === " " ? "x" : " "}${m[3]}${m[4]}`;
		return { text: lines.join("\n"), line: i };
	};
}

export function replaceLine(line: number, expected: string, value: string): Edit {
	return (text) => {
		const lines = text.split("\n");
		const i = locate(lines, line, expected);
		if (i < 0) return insertLine(null, null, value)(text);
		lines[i] = value;
		return { text: lines.join("\n"), line: i };
	};
}

export function deleteLine(line: number, expected: string): Edit {
	return (text) => {
		const lines = text.split("\n");
		const i = locate(lines, line, expected);
		if (i < 0) return { text, line: -1 };
		lines.splice(i, 1);
		return { text: lines.join("\n"), line: i };
	};
}

/**
 * Insert a line after `after` (located by index and expected text), or after the
 * last non-empty body line when `after` is null or cannot be found.
 */
export function insertLine(after: number | null, afterExpected: string | null, value: string): Edit {
	return (text) => {
		const lines = text.split("\n");
		const start = bodyStart(lines);
		let at = -1;
		if (after !== null && afterExpected !== null) {
			const i = locate(lines, after, afterExpected);
			if (i >= 0) at = i + 1;
		}
		if (at < 0) {
			at = start;
			for (let i = lines.length - 1; i >= start; i--) {
				if (lines[i].trim() !== "") {
					at = i + 1;
					break;
				}
			}
		}
		lines.splice(at, 0, value);
		return { text: lines.join("\n"), line: at };
	};
}

/** The order entries are shown in: with `doneLast`, finished tasks follow
 * the rest. Each group keeps its order in the note, which is not changed. */
export function displayOrder(entries: Entry[], doneLast: boolean): Entry[] {
	if (!doneLast) return entries;
	const isDone = (entry: Entry) => {
		const kind = classify(entry.raw);
		return kind.kind === "task" && kind.checked;
	};
	return [...entries.filter((e) => !isDone(e)), ...entries.filter(isDone)];
}
