import { describe, expect, test } from "bun:test";
import {
	classify,
	deleteLine,
	displayOrder,
	expandShortcuts,
	insertLine,
	joinFrontmatter,
	parseEntries,
	replaceLine,
	splitFrontmatter,
	toggleTask,
} from "../src/lines";

const note = "---\ntags: [daily]\n---\n- [ ] Gym\n\nCall mom\n";

describe("parseEntries", () => {
	test("skips frontmatter and blank lines", () => {
		expect(parseEntries(note)).toEqual([
			{ line: 3, raw: "- [ ] Gym" },
			{ line: 5, raw: "Call mom" },
		]);
	});
	test("no frontmatter", () => {
		expect(parseEntries("a\nb")).toEqual([{ line: 0, raw: "a" }, { line: 1, raw: "b" }]);
	});
});

describe("classify", () => {
	test("kinds", () => {
		expect(classify("- [ ] Gym")).toEqual({ kind: "task", checked: false, text: "Gym" });
		expect(classify("- [x] Gym")).toEqual({ kind: "task", checked: true, text: "Gym" });
		expect(classify("- milk")).toEqual({ kind: "list", text: "milk" });
		expect(classify("![[a b.png|200]]")).toEqual({ kind: "image", target: "a b.png", embed: true });
		expect(classify("![x](https://e.com/a.png)")).toEqual({ kind: "image", target: "https://e.com/a.png", embed: false });
		expect(classify("**bold** [[Link]]")).toEqual({ kind: "text", text: "**bold** [[Link]]" });
	});
	test("shortcut", () => {
		expect(expandShortcuts("[] buy")).toBe("- [ ] buy");
		expect(expandShortcuts("a [] b")).toBe("a [] b");
	});
});

describe("edits", () => {
	test("toggle task both ways, preserving the rest", () => {
		const once = toggleTask(3, "- [ ] Gym")(note);
		expect(once.text).toBe("---\ntags: [daily]\n---\n- [x] Gym\n\nCall mom\n");
		expect(toggleTask(3, "- [x] Gym")(once.text).text).toBe(note);
	});
	test("replace finds a moved line by text", () => {
		expect(replaceLine(1, "Call mom", "Call dad")(note).text).toBe("---\ntags: [daily]\n---\n- [ ] Gym\n\nCall dad\n");
	});
	test("insert after a line and at the end", () => {
		const a = insertLine(3, "- [ ] Gym", "Stretch")(note);
		expect(a).toEqual({ text: "---\ntags: [daily]\n---\n- [ ] Gym\nStretch\n\nCall mom\n", line: 4 });
		const b = insertLine(null, null, "Read")(note);
		expect(b).toEqual({ text: "---\ntags: [daily]\n---\n- [ ] Gym\n\nCall mom\nRead\n", line: 6 });
	});
	test("insert into empty and frontmatter-only notes", () => {
		expect(insertLine(null, null, "x")("").text).toBe("x\n");
		expect(insertLine(null, null, "x")("---\na: 1\n---\n").text).toBe("---\na: 1\n---\nx\n");
	});
	test("delete", () => {
		expect(deleteLine(5, "Call mom")(note).text).toBe("---\ntags: [daily]\n---\n- [ ] Gym\n\n");
		expect(deleteLine(5, "Nope")(note).text).toBe(note);
	});
});

describe("displayOrder", () => {
	const entries = parseEntries("- [x] done one\nplain\n- [ ] open\n- [X] done two\n![[pic.png]]\n");
	const raws = (list: { raw: string }[]) => list.map((e) => e.raw);

	test("moves finished tasks after the rest, each group in note order", () => {
		expect(raws(displayOrder(entries, true))).toEqual([
			"plain",
			"- [ ] open",
			"![[pic.png]]",
			"- [x] done one",
			"- [X] done two",
		]);
	});

	test("keeps note order when turned off", () => {
		expect(raws(displayOrder(entries, false))).toEqual(raws(entries));
	});
});

describe("frontmatter split and join", () => {
	test("preserves frontmatter separately from editor body", () => {
		const split = splitFrontmatter(note);
		expect(split).toEqual({
			frontmatter: "---\ntags: [daily]\n---\n",
			body: "- [ ] Gym\n\nCall mom",
		});
		expect(joinFrontmatter(split.frontmatter, split.body)).toBe(note);
		expect(joinFrontmatter(split.frontmatter, "")).toBe("---\ntags: [daily]\n---\n");
	});

	test("handles notes without frontmatter and empty notes", () => {
		expect(splitFrontmatter("")).toEqual({ frontmatter: "", body: "" });
		expect(splitFrontmatter("- [ ] One\n- [ ] Two\n")).toEqual({ frontmatter: "", body: "- [ ] One\n- [ ] Two" });
		expect(joinFrontmatter("", "- [ ] One")).toBe("- [ ] One\n");
		expect(joinFrontmatter("", "")).toBe("");
	});
});
