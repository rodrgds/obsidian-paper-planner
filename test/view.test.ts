import { expect, mock, test } from "bun:test";

// Obsidian's ItemView sets up its header elements in its constructor and
// uses them (titleEl.setText) before onOpen. A subclass field with the same
// name would reset them to undefined, and the view would fail to open.
const inherited = ["app", "leaf", "containerEl", "contentEl", "headerEl", "titleEl", "navigation"];

class Stub {}
class ItemView {
	[key: string]: unknown;
	constructor(leaf: unknown) {
		for (const name of inherited) this[name] = { name };
		this.leaf = leaf;
	}
}

mock.module("obsidian", () => ({
	Component: Stub,
	ItemView,
	Keymap: Stub,
	MarkdownRenderer: Stub,
	Menu: Stub,
	Notice: Stub,
	Platform: { isMobile: false },
	requestUrl: async () => ({ status: 200, json: null }),
	TFile: Stub,
	debounce: (fn: unknown) => fn,
	setIcon: () => {},
	moment: () => ({}),
	normalizePath: (path: string) => path,
}));

test("the view keeps the fields ItemView sets up", async () => {
	const { PaperPlannerView } = await import("../src/view");
	const plugin = { settings: { weekStart: "monday" } };
	// SAFETY: the view reads only plugin.settings in its constructor.
	const view = new PaperPlannerView({} as never, plugin as never) as unknown as Record<string, unknown>;
	for (const name of inherited) expect(view[name], name).toBeDefined();
});
