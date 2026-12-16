// Obsidian's own Markdown editor inside the planner: [[link]] and #tag
// suggestions, every plugin's editor suggestions, formatting hotkeys and Live
// Preview, the same as in a note.
//
// Obsidian has no public API for this. Its embedded-note view holds the
// editor class, so it is taken from there, the way the Kanban plugin has done
// for years. If that ever stops working, `entryEditor` and `noteEditor` return
// null and the planner falls back to plain text boxes / static rows.

import { Prec, type Extension, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { type App, type Component, type Editor, Platform, type TFile } from "obsidian";

/** What the planner does on the keys that end or move a single-line entry (mobile). */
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

/** Callbacks for a whole-card Live Preview editor (desktop). */
export interface NoteHandlers {
	change(value: string): void;
	blur(value: string): void;
	focus(): void;
	escape(): void;
}

export interface NoteEditor {
	readonly editor: Editor;
	readonly cm: EditorView;
	getValue(): string;
	setValue(text: string, clearHistory?: boolean): void;
	focusEnd(): void;
	/** Focus a fresh line at the bottom of the note (without marking dirty until typed). */
	focusBottom(): void;
	hasFocus(): boolean;
	setFile(file: TFile | null): void;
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
	noteHandlers: NoteHandlers;
	setting: boolean;
	owner: Owner;
	set(text: string, clear?: boolean): void;
	buildLocalExtensions(): Extension[];
}

type EmbeddedClass = new (app: App, container: HTMLElement, owner: Owner) => Embedded;

let baseClass: EmbeddedClass | null | undefined;
let entryClass: EmbeddedClass | null | undefined;
let noteClass: EmbeddedClass | null | undefined;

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

function baseEditorClass(app: App): EmbeddedClass | null {
	if (baseClass !== undefined) return baseClass;
	try {
		// SAFETY: private API, checked by use: any failure falls back cleanly.
		const registry = (app as unknown as { embedRegistry: { embedByExtension: Record<string, Function> } }).embedRegistry;
		const embed = registry.embedByExtension.md({ app, containerEl: createDiv(), state: {} }, null, "");
		embed.load();
		embed.editable = true;
		embed.showEditor();
		baseClass = Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode)).constructor as EmbeddedClass;
		embed.unload();
	} catch (error) {
		console.warn("Paper Planner: Obsidian's editor is not available here; falling back.", error);
		baseClass = null;
	}
	return baseClass;
}

function editorClass(app: App): EmbeddedClass | null {
	if (entryClass !== undefined) return entryClass;
	const Base = baseEditorClass(app);
	if (!Base) return (entryClass = null);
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
	return entryClass;
}

const SHORTCUT = /^\[ ?\] /;

/** Move the active line (or selected lines) up or down by one line, keeping selection intact. */
function moveLines(view: EditorView, dir: -1 | 1): boolean {
	const { state } = view;
	const { doc, selection } = state;
	const sel = selection.main;
	const fromLine = doc.lineAt(sel.from);
	// Selecting through a line's trailing newline puts sel.to at column 0 of the next line.
	const endPos = sel.to > sel.from && sel.to === doc.lineAt(sel.to).from ? sel.to - 1 : sel.to;
	const toLine = doc.lineAt(endPos);
	if (dir < 0) {
		if (fromLine.number === 1) return true;
		const prev = doc.line(fromLine.number - 1);
		const block = doc.sliceString(fromLine.from, toLine.to);
		const delta = -(prev.text.length + 1);
		view.dispatch({
			changes: { from: prev.from, to: toLine.to, insert: `${block}\n${prev.text}` },
			selection: { anchor: sel.anchor + delta, head: sel.head + delta },
			scrollIntoView: true,
			userEvent: "move.line",
		});
		return true;
	}
	if (toLine.number === doc.lines) return true;
	const next = doc.line(toLine.number + 1);
	const block = doc.sliceString(fromLine.from, toLine.to);
	const delta = next.text.length + 1;
	view.dispatch({
		changes: { from: fromLine.from, to: next.to, insert: `${next.text}\n${block}` },
		selection: { anchor: sel.anchor + delta, head: sel.head + delta },
		scrollIntoView: true,
		userEvent: "move.line",
	});
	return true;
}

function noteEditorClass(app: App): EmbeddedClass | null {
	if (noteClass !== undefined) return noteClass;
	const Base = baseEditorClass(app);
	if (!Base) return (noteClass = null);
	noteClass = class extends Base {
		declare noteHandlers: NoteHandlers;
		setting = false;
		buildLocalExtensions(): Extension[] {
			const on = () => this.noteHandlers;
			return [
				...super.buildLocalExtensions(),
				Prec.highest(
					keymap.of([
						{ key: "Alt-ArrowUp", run: (view) => moveLines(view, -1) },
						{ key: "Alt-ArrowDown", run: (view) => moveLines(view, 1) },
					]),
				),
				keymap.of([
					{
						key: "Escape",
						run: (view) => {
							view.contentDOM.blur();
							on()?.escape();
							return true;
						},
					},
				]),
				EditorView.domEventHandlers({
					focus: () => {
						this.app.workspace.activeEditor = this.owner as never;
						on()?.focus();
					},
					blur: () => on()?.blur(this.cm.state.doc.toString()),
				}),
				EditorView.updateListener.of((update) => {
					if (!update.docChanged || this.setting) return;
					// Expand `[] ` or `[ ] ` at the start of a typed line into a task.
					if (update.transactions.some((tr) => tr.isUserEvent("input") && !tr.isUserEvent("input.paste"))) {
						const view = update.view;
						const head = view.state.selection.main.head;
						const line = view.state.doc.lineAt(head);
						const m = SHORTCUT.exec(line.text);
						if (m && head === line.from + m[0].length) {
							queueMicrotask(() => {
								if (!view.dom.isConnected) return;
								const cur = view.state.doc.lineAt(Math.min(line.from, view.state.doc.length));
								const again = SHORTCUT.exec(cur.text);
								if (again) view.dispatch({ changes: { from: cur.from, to: cur.from + again[0].length, insert: "- [ ] " } });
							});
							return;
						}
					}
					on()?.change(update.state.doc.toString());
				}),
			];
		}
	} as unknown as EmbeddedClass;
	return noteClass;
}

/** Find Obsidian's editor ahead of the first render, so opening is instant. */
export function prepareEntryEditor(app: App): void {
	baseEditorClass(app);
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

/** A full-card Live Preview Markdown editor in `container` (desktop). */
export function noteEditor(
	app: App,
	parent: Component,
	container: HTMLElement,
	file: TFile | null,
	initial: string,
	handlers: NoteHandlers,
): NoteEditor | null {
	const Note = noteEditorClass(app);
	if (!Note) return null;
	let embedded: Embedded;
	try {
		const owner: Owner = { app, file, onMarkdownScroll() {}, getMode: () => "source" };
		embedded = new Note(app, container, owner);
		embedded.noteHandlers = handlers;
		embedded.owner = owner;
		owner.editMode = embedded;
		owner.editor = embedded.editor;
		parent.addChild(embedded);
		embedded.setting = true;
		embedded.set(initial, true);
		embedded.setting = false;
	} catch (error) {
		console.warn("Paper Planner: could not mount card editor; falling back.", error);
		container.empty();
		return null;
	}
	const { editor, cm } = embedded;
	return {
		editor,
		cm,
		getValue: () => cm.state.doc.toString(),
		setValue(text: string, clearHistory = false) {
			if (cm.state.doc.toString() === text && !clearHistory) return;
			const sel = cm.state.selection.main;
			embedded.setting = true;
			try {
				if (clearHistory) {
					embedded.set(text, true);
				} else {
					cm.dispatch({
						changes: { from: 0, to: cm.state.doc.length, insert: text },
						selection: {
							anchor: Math.min(sel.anchor, text.length),
							head: Math.min(sel.head, text.length),
						},
					});
				}
			} finally {
				embedded.setting = false;
			}
		},
		focusEnd() {
			const end = cm.state.doc.length;
			cm.dispatch({ selection: { anchor: end } });
			cm.focus();
		},
		focusBottom() {
			const doc = cm.state.doc;
			if (doc.length === 0) {
				cm.dispatch({ selection: { anchor: 0 } });
				cm.focus();
				return;
			}
			const last = doc.line(doc.lines);
			if (last.text.trim() === "") {
				cm.dispatch({ selection: { anchor: doc.length } });
				cm.focus();
				return;
			}
			embedded.setting = true;
			try {
				cm.dispatch({
					changes: { from: doc.length, insert: "\n" },
					selection: { anchor: doc.length + 1 },
				});
			} finally {
				embedded.setting = false;
			}
			cm.focus();
		},
		hasFocus: () => cm.hasFocus,
		setFile(next: TFile | null) {
			embedded.owner.file = next;
		},
		destroy() {
			if (app.workspace.activeEditor === (embedded.owner as never)) app.workspace.activeEditor = null;
			parent.removeChild(embedded);
		},
	};
}
