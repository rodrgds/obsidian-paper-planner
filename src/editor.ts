// Obsidian's own Markdown editor for one entry: [[link]] and #tag
// suggestions, every plugin's editor suggestions, formatting hotkeys and Live
// Preview, the same as in a note.
//
// Obsidian has no public API for this. Its embedded-note view holds the
// editor class, so it is taken from there, the way the Kanban plugin has done
// for years. If that ever stops working, `entryEditor` returns null and the
// planner falls back to a plain text box.

import { Prec, type Extension, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { type App, type Component, type Editor, Platform, type TFile } from "obsidian";

/** What the planner does on the keys that end or move an entry. */
export interface EntryHandlers {
	enter(): void;
	escape(): void;
	/** Backspace in an empty entry. */
	backspaceEmpty(): void;
	blur(): void;
	change(): void;
}

/** A point on screen, in client coordinates. */
export interface Point {
	x: number;
	y: number;
}

export interface EntryEditor {
	readonly editor: Editor;
	/** Focus with the cursor on the character at `at`, or at the end. */
	focus(at?: Point): void;
	destroy(): void;
}

/** The editor's owner, standing in for a MarkdownView: suggestions read `file`. */
interface Owner {
	app: App;
	file: TFile | null;
	editMode?: Embedded;
	editor?: Editor;
	onMarkdownScroll(): void;
	getMode(): "source";
}

interface Embedded extends Component {
	readonly app: App;
	readonly cm: EditorView;
	readonly editor: Editor;
	handlers: EntryHandlers;
	owner: Owner;
	set(text: string, clear?: boolean): void;
	buildLocalExtensions(): Extension[];
}

type EmbeddedClass = new (app: App, container: HTMLElement, owner: Owner) => Embedded;

let entryClass: EmbeddedClass | null | undefined;

/** A line break typed (not pasted): text that ends in the only line break it brings. */
function typedLineBreak(tr: Transaction): boolean {
	if (!tr.isUserEvent("input") || tr.isUserEvent("input.paste")) return false;
	let found = false;
	tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
		const text = inserted.toString();
		if (text.endsWith("\n") && text.indexOf("\n") === text.length - 1) found = true;
	});
	return found;
}

function editorClass(app: App): EmbeddedClass | null {
	if (entryClass !== undefined) return entryClass;
	try {
		// SAFETY: private API, checked by use: any failure falls back to the text box.
		const registry = (app as unknown as { embedRegistry: { embedByExtension: Record<string, Function> } }).embedRegistry;
		const embed = registry.embedByExtension.md({ app, containerEl: createDiv(), state: {} }, null, "");
		embed.load();
		embed.editable = true;
		embed.showEditor();
		const Base = Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode)).constructor as EmbeddedClass;
		embed.unload();
		entryClass = class extends Base {
			declare handlers: EntryHandlers;
			buildLocalExtensions(): Extension[] {
				// Handlers are read when a key is pressed, after construction.
				const on = () => this.handlers;
				return [
					...super.buildLocalExtensions(),
					Prec.highest(
						keymap.of([
							{ key: "Enter", run: () => (on().enter(), true) },
							{ key: "Escape", run: () => (on().escape(), true) },
							{
								key: "Backspace",
								run: (view) => {
									if (view.state.doc.length > 0) return false;
									on().backspaceEmpty();
									return true;
								},
							},
						]),
					),
					EditorView.domEventHandlers({
						focus: () => {
							// Editor suggestions follow the workspace's active editor.
							this.app.workspace.activeEditor = this.owner as never;
							if (Platform.isMobile) (this.app as unknown as { mobileToolbar?: { update(): void } }).mobileToolbar?.update();
						},
						blur: () => on().blur(),
					}),
					EditorView.updateListener.of((update) => {
						if (!update.docChanged) return;
						// Phone keyboards often send Enter as a typed line break, not as
						// a key, right after a word. That is Enter all the same.
						if (update.transactions.some(typedLineBreak)) {
							const view = update.view;
							queueMicrotask(() => {
								if (!view.dom.isConnected) return;
								const text = view.state.doc.toString();
								const at = text.lastIndexOf("\n");
								if (at >= 0) view.dispatch({ changes: { from: at, to: at + 1 } });
								on().enter();
							});
							return;
						}
						on().change();
					}),
				];
			}
		} as unknown as EmbeddedClass;
	} catch (error) {
		console.warn("Paper Planner: Obsidian's editor is not available here; entries use a plain text box.", error);
		entryClass = null;
	}
	return entryClass;
}

/** Find Obsidian's editor ahead of the first entry, which then opens as fast as the rest. */
export function prepareEntryEditor(app: App): void {
	editorClass(app);
}

/** An entry editor in `container`, or null where Obsidian's editor is not available. */
export function entryEditor(
	app: App,
	parent: Component,
	container: HTMLElement,
	file: TFile | null,
	initial: string,
	handlers: EntryHandlers,
): EntryEditor | null {
	const Entry = editorClass(app);
	if (!Entry) return null;
	let embedded: Embedded;
	try {
		const owner: Owner = { app, file, onMarkdownScroll() {}, getMode: () => "source" };
		embedded = new Entry(app, container, owner);
		embedded.handlers = handlers;
		embedded.owner = owner;
		owner.editMode = embedded;
		owner.editor = embedded.editor;
		parent.addChild(embedded);
		embedded.set(initial);
	} catch (error) {
		console.warn("Paper Planner: could not open Obsidian's editor; using a plain text box.", error);
		container.empty();
		return null;
	}
	const { editor } = embedded;
	return {
		editor,
		focus(at) {
			const { cm } = embedded;
			const pos = at ? cm.posAtCoords(at, false) : cm.state.doc.length;
			cm.dispatch({ selection: { anchor: pos } });
			cm.focus();
		},
		destroy() {
			if (app.workspace.activeEditor === (embedded.owner as never)) app.workspace.activeEditor = null;
			parent.removeChild(embedded);
		},
	};
}
