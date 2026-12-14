import {
	Component,
	ItemView,
	Keymap,
	MarkdownRenderer,
	Menu,
	Notice,
	Platform,
	type TAbstractFile,
	TFile,
	type WorkspaceLeaf,
	setIcon,
} from "obsidian";
import { dailyPath, editDailyNote } from "./dailyNotes";
import { entryEditor, type Point, prepareEntryEditor } from "./editor";
import { type Coast, startsNewSwipe } from "./swipe";
import {
	classify,
	deleteLine,
	displayOrder,
	type Edit,
	type Entry,
	expandShortcuts,
	insertLine,
	parseEntries,
	replaceLine,
	toggleTask,
} from "./lines";
import type PaperPlannerPlugin from "./main";
import { mergeEntries } from "./recurring";
import { addDays, isoDate, shortDate, startOfDay, weekDays, weekRangeLabel, weekStartOf, weekdayName } from "./week";

export const VIEW_TYPE = "paper-planner";
const ENTRY_MIME = "application/x-paper-planner-entry";

interface Day {
	date: Date;
	iso: string;
	path: string;
	text: string;
	card: HTMLElement;
	list: HTMLElement;
	comp: Component | null;
	editing: boolean;
	dirty: boolean;
	timer: number | null;
	/** Serializes writes so they land on disk in order. */
	queue: Promise<unknown>;
}

/** One week of the strip: the previous, current and next weeks sit side by side. */
interface Pane {
	start: Date;
	el: HTMLElement;
	days: Day[];
}

/** An entry picked up on a touch screen, following the finger. */
interface Lifted {
	to(x: number, y: number): void;
	/** The day under the finger. */
	over(): Day | null;
	stop(): void;
}

interface DragPayload {
	iso: string;
	line: number;
	raw: string;
}

export class PaperPlannerView extends ItemView {
	private start: Date;
	/** Previous, current and next week, left to right. */
	private panes: Pane[] = [];
	/** Every rendered day, in all three panes. */
	private days: Day[] = [];
	private weekTitleEl!: HTMLElement;
	private trackEl!: HTMLElement;
	private settleTimer: number | null = null;
	/**
	 * A trackpad swipe in progress: how far it has dragged the strip, and
	 * whether it has already moved a week (its momentum is then ignored, up to
	 * the next swipe).
	 */
	private swipe = { active: false, done: false, dx: 0, timer: 0, coast: { dir: 0, at: 0, low: 0 } as Coast };
	/** The week a slide is gliding to (-1, 0 or 1), until it comes to rest. */
	private heading: number | null = null;
	private headerControls: HTMLElement | null = null;
	/** A finger is on an entry: its long press is ours, not a context menu. */
	private touching = false;
	/** The entry being edited, if any; `finish` saves it. */
	private active: { finish: () => void } | null = null;
	/** Rendered Markdown per entry text, so redrawing a day is synchronous and does not flicker. */
	private rendered = new Map<string, HTMLElement>();

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: PaperPlannerPlugin,
	) {
		super(leaf);
		this.start = weekStartOf(new Date(), plugin.settings.weekStart);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Paper Planner";
	}

	getIcon(): string {
		return "calendar-days";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("paper-planner");
		root.tabIndex = -1;

		// Week controls sit in the view's own header row, in place of its
		// title, so the grid gets the vertical space.
		this.containerEl.addClass("pp-view");
		this.headerControls?.remove();
		const header = (this.containerEl.querySelector<HTMLElement>(".view-header-title-container") ?? root).createDiv({ cls: "pp-header" });
		this.headerControls = header;
		const prev = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Previous week" } });
		setIcon(prev, "chevron-left");
		this.weekTitleEl = header.createDiv({ cls: "pp-title" });
		const next = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Next week" } });
		setIcon(next, "chevron-right");
		const today = header.createEl("button", { cls: "pp-today", text: "Today" });
		// The weeks scroll sideways and snap. Obsidian mobile opens its sidebars
		// on a sideways swipe; data-ignore-swipe leaves the gesture to the strip.
		this.trackEl = root.createDiv({ cls: "pp-track", attr: { "data-ignore-swipe": "true" } });
		// Where scrollend is missing (WebKit), a pause in scroll events stands in for it.
		if ("onscrollend" in window) this.registerDomEvent(this.trackEl, "scrollend", () => this.settle());
		else
			this.registerDomEvent(this.trackEl, "scroll", () => {
				if (this.settleTimer !== null) window.clearTimeout(this.settleTimer);
				this.settleTimer = window.setTimeout(() => this.settle(), 150);
			});
		this.registerDomEvent(this.trackEl, "wheel", (e) => this.onWheel(e), { passive: false });
		// Keep the current week in view when the pane is resized or first shown.
		const resize = new ResizeObserver(() => this.center());
		resize.observe(this.trackEl);
		this.register(() => resize.disconnect());

		// While an entry is open, a press elsewhere in the planner must not blur it:
		// blurring saves and redraws the day, which would swallow the click. The
		// click handlers save it first instead (finishActive), so one click is enough.
		this.registerDomEvent(this.containerEl, "mousedown", (e) => {
			if (this.active && !(e.target as HTMLElement).closest(".pp-editor")) e.preventDefault();
		});
		// A click on nothing in particular (a day's heading, the space between
		// days) finishes the entry, as clicking outside a text box would. Seen
		// on the way down, before a click on an entry replaces what was clicked.
		this.registerDomEvent(
			this.containerEl,
			"click",
			(e) => {
				if (!this.active) return;
				if ((e.target as HTMLElement).closest(".pp-editor, .pp-entry, .pp-filler, button, a, input, .clickable-icon")) return;
				this.finishActive();
			},
			{ capture: true },
		);
		this.registerDomEvent(prev, "click", () => this.step(-1));
		this.registerDomEvent(next, "click", () => this.step(1));
		this.registerDomEvent(today, "click", () => this.showToday());
		this.registerDomEvent(root, "keydown", (e) => {
			if (e.target instanceof HTMLInputElement || (e.target as HTMLElement).closest(".pp-editor") || e.ctrlKey || e.metaKey || e.shiftKey) return;
			if (e.key === "ArrowLeft") this.step(-1);
			else if (e.key === "ArrowRight") this.step(1);
			else return;
			e.preventDefault();
		});

		const onFile = (file: TAbstractFile, oldPath?: string) => {
			for (const day of this.days) {
				if (day.path === file.path || day.path === oldPath) this.scheduleReload(day);
			}
		};
		this.registerEvent(this.app.vault.on("modify", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("create", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("delete", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("rename", (f, old) => onFile(f, old)));

		this.applySettings();
		void this.plugin.fillRecurring(false);
		// Get Obsidian's editor ready while idle, so the first click is as quick as the rest.
		const warm = window.setTimeout(() => prepareEntryEditor(this.app), 300);
		this.register(() => window.clearTimeout(warm));
	}

	async onClose(): Promise<void> {
		if (this.settleTimer !== null) window.clearTimeout(this.settleTimer);
		window.clearTimeout(this.swipe.timer);
		for (const pane of this.panes) this.dropPane(pane);
		this.panes = [];
		this.contentEl.empty();
		this.headerControls?.remove();
		this.headerControls = null;
	}

	/** Re-apply settings: image height and week start. */
	applySettings(): void {
		this.contentEl.style.setProperty("--pp-image-lines", String(this.plugin.settings.imageLines));
		this.goTo(this.start);
	}

	/** Render the week holding `date`, with its neighbours on either side. */
	private goTo(date: Date): void {
		this.finishActive();
		this.start = weekStartOf(startOfDay(date), this.plugin.settings.weekStart);
		for (const pane of this.panes) this.dropPane(pane);
		// Link styles depend on which notes exist; start each week fresh.
		this.rendered.clear();
		this.panes = [-7, 0, 7].map((offset) => this.buildPane(addDays(this.start, offset)));
		this.trackEl.append(...this.panes.map((pane) => pane.el));
		this.panesChanged();
		const current = this.panes[1].days;
		void Promise.all(current.map((day) => this.reload(day))).then(() => this.revealToday());
		for (const pane of [this.panes[0], this.panes[2]]) for (const day of pane.days) void this.reload(day);
	}

	/** Show the previous or next week at once: the arrows and keys skip the swipe animation. */
	private step(dir: 1 | -1): void {
		const width = this.trackEl.clientWidth;
		if (!width) return this.goTo(addDays(this.start, 7 * dir));
		this.land();
		// Already built on that side: land on it and recycle, as a finished swipe does.
		this.trackEl.scrollLeft = (1 + dir) * width;
		this.settle();
	}

	/** Back to this week, reusing it when it is already on screen or next to it. */
	private showToday(): void {
		const week = weekStartOf(startOfDay(new Date()), this.plugin.settings.weekStart);
		const weeks = Math.round((week.getTime() - this.start.getTime()) / (7 * 86_400_000));
		if (weeks === 0) {
			this.center();
			this.revealToday();
		} else if (weeks === 1 || weeks === -1) {
			this.step(weeks);
			this.revealToday();
		} else this.goTo(week);
	}

	/** Scroll to the previous or next week (or back to this one, 0), as a swipe would. */
	private slide(dir: 1 | 0 | -1): void {
		const width = this.trackEl.clientWidth;
		if (!width) return;
		const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		this.heading = dir;
		this.trackEl.scrollTo({ left: (1 + dir) * width, behavior: smooth ? "smooth" : "instant" });
	}

	/**
	 * Trackpad swipes move exactly one week. Native scroll snapping fights a
	 * trackpad's momentum (it springs back, or the momentum carries on into
	 * the week after), so sideways wheel input drags the strip here instead:
	 * past a fifth of a week it glides on to the next one and the rest of the
	 * swipe is ignored; a shorter swipe glides back. Touch scrolls natively.
	 */
	private onWheel(e: WheelEvent): void {
		if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
		e.preventDefault();
		const width = this.trackEl.clientWidth;
		if (!width) return;
		const swipe = this.swipe;
		// A pause in the events ends the swipe, momentum included.
		window.clearTimeout(swipe.timer);
		swipe.timer = window.setTimeout(() => this.endSwipe(), 150);
		if (swipe.done) {
			// Its momentum, or the next swipe already.
			if (!startsNewSwipe(swipe.coast, e.deltaX, performance.now())) return;
			swipe.active = false;
			swipe.done = false;
		}
		if (!swipe.active) {
			// Start from a week at rest, not from part way through the last glide.
			this.land();
			swipe.active = true;
			swipe.dx = 0;
			this.trackEl.addClass("is-swiping");
		}
		swipe.dx = Math.max(-width, Math.min(width, swipe.dx + e.deltaX));
		this.trackEl.scrollLeft = width + swipe.dx;
		if (Math.abs(swipe.dx) > Math.min(width / 5, 140)) {
			swipe.done = true;
			swipe.coast = { dir: Math.sign(swipe.dx), at: performance.now(), low: Math.abs(e.deltaX) };
			this.slide(swipe.dx > 0 ? 1 : -1);
		}
	}

	private endSwipe(): void {
		const swipe = this.swipe;
		if (swipe.active && !swipe.done) this.slide(0);
		swipe.active = false;
		swipe.done = false;
		swipe.dx = 0;
		this.trackEl.removeClass("is-swiping");
	}

	/**
	 * Once a scroll comes to rest on a neighbouring week, make it the current
	 * one: drop the week on the far side and build the next one along, so the
	 * strip never ends and only one week is rendered per step.
	 */
	private settle(): void {
		this.settleTimer = null;
		const width = this.trackEl.clientWidth;
		const x = this.trackEl.scrollLeft;
		const index = width ? Math.round(x / width) : 1;
		// Only at rest on a week: a finger held between two weeks is still swiping.
		if (Math.abs(x - index * width) > 1) return;
		this.heading = null;
		if (index === 1) return;
		this.finishActive();
		if (index === 2) {
			this.dropPane(this.panes.shift() as Pane);
			const pane = this.buildPane(addDays(this.panes[1].start, 7));
			this.trackEl.append(pane.el);
			this.panes.push(pane);
		} else {
			this.dropPane(this.panes.pop() as Pane);
			const pane = this.buildPane(addDays(this.panes[0].start, -7));
			this.trackEl.prepend(pane.el);
			this.panes.unshift(pane);
		}
		this.start = this.panes[1].start;
		this.rendered.clear();
		this.panesChanged();
		const fresh = this.panes[index === 2 ? 2 : 0];
		for (const day of fresh.days) void this.reload(day);
	}

	/** End a glide at once on the week it was heading for, making that week the current one. */
	private land(): void {
		const width = this.trackEl.clientWidth;
		if (!width) return;
		const x = this.trackEl.scrollLeft;
		if (this.heading === null && Math.abs(x - width) <= 1) return;
		this.trackEl.scrollLeft = (1 + (this.heading ?? Math.round(x / width) - 1)) * width;
		this.settle();
	}

	private panesChanged(): void {
		this.days = this.panes.flatMap((pane) => pane.days);
		this.weekTitleEl.setText(weekRangeLabel(this.start));
		this.center();
		void this.plugin.fillRecurring(false);
	}

	/** Show the current week, the middle of the strip. */
	private center(): void {
		this.trackEl.scrollLeft = this.trackEl.clientWidth;
	}

	/** Save the entry being edited, if any. */
	private finishActive(): void {
		this.active?.finish();
	}

	/**
	 * Save the open entry, then run `action` on `entry` as it is now: saving
	 * redraws its day and can shift line numbers, so the entry is found again
	 * by its text, nearest its old line.
	 */
	private afterSave(day: Day, entry: Entry, action: (entry: Entry, row: HTMLElement) => void): void {
		if (!this.active) {
			const row = day.list.querySelector<HTMLElement>(`[data-line="${entry.line}"]`);
			if (row) action(entry, row);
			return;
		}
		this.finishActive();
		let found: Entry | null = null;
		for (const e of parseEntries(day.text)) {
			if (e.raw === entry.raw && (!found || Math.abs(e.line - entry.line) < Math.abs(found.line - entry.line))) found = e;
		}
		const row = found && day.list.querySelector<HTMLElement>(`[data-line="${found.line}"]`);
		if (found && row) action(found, row);
	}

	/**
	 * Draw an entry's text. Plain text is set directly; Markdown is rendered
	 * once per distinct text and reused, so redrawing a day is synchronous.
	 */
	private renderText(text: string, el: HTMLElement, day: Day, comp: Component): void {
		if (!/[\\`*_~[\]<>#!$=|^&%]|:\/\/|www\./.test(text)) {
			el.setText(text);
			return;
		}
		const cached = this.rendered.get(text);
		if (cached) {
			el.append(...Array.from(cached.cloneNode(true).childNodes));
			return;
		}
		void MarkdownRenderer.render(this.app, text, el, day.path, comp).then(() => {
			if (this.rendered.size > 300) this.rendered.clear();
			this.rendered.set(text, el.cloneNode(true) as HTMLElement);
		});
	}

	/** In the one-column layout (phones, narrow panes), scroll today's card into view. */
	private revealToday(): void {
		const grid = this.panes[1]?.el;
		const card = grid?.querySelector<HTMLElement>(".pp-day.is-today");
		if (!grid || !card || getComputedStyle(grid).gridTemplateColumns.split(" ").length > 1) return;
		grid.scrollTop = card.offsetTop - parseFloat(getComputedStyle(grid).paddingTop);
	}

	private dropPane(pane: Pane): void {
		for (const day of pane.days) {
			day.comp?.unload();
			if (day.timer !== null) window.clearTimeout(day.timer);
		}
		pane.el.remove();
	}

	/** Build a week's cards; their entries arrive with `reload`. */
	private buildPane(start: Date): Pane {
		const grid = createDiv({ cls: "pp-grid" });
		const todayIso = isoDate(new Date());
		let stack: HTMLElement | null = null;
		const days = weekDays(start).map((date, i) => {
			let parent: HTMLElement = grid;
			if (i >= 5) {
				stack ??= grid.createDiv({ cls: "pp-stack" });
				parent = stack;
			}
			const iso = isoDate(date);
			const card = parent.createDiv({ cls: "pp-day" });
			if (iso === todayIso) card.addClass("is-today");
			const head = card.createDiv({ cls: "pp-day-header" });
			head.createSpan({ cls: "pp-day-name", text: weekdayName(date) });
			head.createSpan({ cls: "pp-day-date", text: shortDate(date) });
			const body = card.createDiv({ cls: "pp-body" });
			const list = body.createDiv({ cls: "pp-list" });
			const filler = body.createDiv({ cls: "pp-filler" });
			const day: Day = {
				date,
				iso,
				path: dailyPath(this.app, date),
				text: "",
				card,
				list,
				comp: null,
				editing: false,
				dirty: false,
				timer: null,
				queue: Promise.resolve(),
			};
			filler.addEventListener("click", () => {
				this.finishActive();
				this.startNew(day, null);
			});
			this.wireDrops(day, body);
			return day;
		});
		return { start, el: grid, days };
	}

	private scheduleReload(day: Day): void {
		if (day.timer !== null) window.clearTimeout(day.timer);
		day.timer = window.setTimeout(() => {
			day.timer = null;
			void this.reload(day);
		}, 150);
	}

	/** Read the day's note from disk and re-render it, unless it is being edited. */
	private async reload(day: Day): Promise<void> {
		if (day.editing) {
			day.dirty = true;
			return;
		}
		await day.queue;
		const file = this.app.vault.getFileByPath(day.path);
		const text = file ? await this.app.vault.cachedRead(file) : "";
		if (!this.days.includes(day) || day.editing) return;
		if (text === day.text && day.comp) return;
		day.text = text;
		this.renderDay(day);
	}

	private renderDay(day: Day): void {
		day.comp?.unload();
		const comp = new Component();
		comp.load();
		day.comp = comp;
		day.list.empty();
		for (const entry of displayOrder(parseEntries(day.text), this.plugin.settings.doneLast))
			this.renderEntry(day, entry, day.list.createDiv(), comp);
	}

	private renderEntry(day: Day, entry: Entry, row: HTMLElement, comp: Component): void {
		row.empty();
		row.className = "pp-entry";
		row.dataset.line = String(entry.line);
		// Touch screens have no drag and drop: holding an entry picks it up instead.
		row.draggable = !Platform.isMobile;
		row.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			if (!this.touching) this.entryMenu(day, entry, row, e.clientX, e.clientY);
		});
		if (Platform.isMobile) this.holdToMove(day, entry, row);
		row.ondragstart = (e) => {
			const payload: DragPayload = { iso: day.iso, line: entry.line, raw: entry.raw };
			e.dataTransfer?.setData(ENTRY_MIME, JSON.stringify(payload));
			e.dataTransfer?.setData("text/plain", entry.raw);
		};
		const kind = classify(entry.raw);
		row.onclick = (e) => {
			const target = e.target as HTMLElement;
			if (target.closest("a, input, img, .pp-editor")) return;
			// Where in the entry the click was, so the cursor opens on that character.
			const box = row.getBoundingClientRect();
			const point = { x: e.clientX - box.left, y: e.clientY - box.top };
			this.afterSave(day, entry, (found, at) => this.startEdit(day, found, at, point));
		};

		if (kind.kind === "image") {
			row.addClass("pp-image");
			let src = kind.target;
			let file: TFile | null = null;
			if (kind.embed) {
				file = this.app.metadataCache.getFirstLinkpathDest(kind.target, day.path);
				if (!file) {
					row.createSpan({ cls: "pp-missing", text: entry.raw });
					return;
				}
				src = this.app.vault.getResourcePath(file);
			}
			const img = row.createEl("img", { attr: { src, alt: kind.target, loading: "lazy" } });
			img.onclick = () => {
				if (file) void this.app.workspace.getLeaf("tab").openFile(file);
				else window.open(kind.target);
			};
			return;
		}

		if (kind.kind === "task") {
			row.addClass("pp-task");
			if (kind.checked) row.addClass("is-checked");
			const box = row.createEl("input", { cls: "task-list-item-checkbox", type: "checkbox" });
			box.checked = kind.checked;
			box.onclick = (e) => {
				e.stopPropagation();
				this.afterSave(day, entry, (found) => {
					this.write(day, toggleTask(found.line, found.raw));
					this.renderDay(day);
				});
			};
		} else if (kind.kind === "list") {
			row.createSpan({ cls: "pp-bullet", text: "•" });
		}
		const textEl = row.createDiv({ cls: "pp-text" });
		this.renderText(kind.text, textEl, day, comp);
		textEl.onclick = (e) => {
			const link = (e.target as HTMLElement).closest("a.internal-link");
			if (!link) return;
			e.preventDefault();
			const href = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
			void this.app.workspace.openLinkText(href, day.path, Keymap.isModEvent(e));
		};
	}

	/** Apply an edit to the in-memory note now and to the file in order. Returns the edited line. */
	private write(day: Day, edit: Edit): number {
		const local = edit(day.text);
		day.text = local.text;
		day.queue = day.queue
			.then(() => editDailyNote(this.app, day.date, (text) => edit(text).text))
			.catch((e) => {
				console.error("Paper Planner: write failed", e);
				new Notice("Paper Planner: could not save the change.");
			});
		return local.line;
	}

	/** Edit an entry in place, with the cursor at `point` (relative to the row) or at the end. */
	private startEdit(day: Day, entry: Entry, row: HTMLElement, point?: Point): void {
		row.empty();
		row.draggable = false;
		this.openEditor(day, row, entry.raw, point, (value, reason) => {
			if (value === entry.raw) return entry.line;
			if (value.trim() === "") {
				this.write(day, deleteLine(entry.line, entry.raw));
				return -1;
			}
			return this.write(day, replaceLine(entry.line, entry.raw, value));
		});
	}

	/** Start a new entry after `after` (a row's line), or at the end when null. */
	private startNew(day: Day, after: Entry | null): void {
		const row = createDiv();
		const anchor = after ? day.list.querySelector<HTMLElement>(`[data-line="${after.line}"]`) : null;
		if (anchor) anchor.after(row);
		else day.list.appendChild(row);
		this.openEditor(day, row, "", undefined, (value) => {
			if (value.trim() === "") return -1;
			return this.write(day, insertLine(after?.line ?? null, after?.raw ?? null, value));
		});
	}

	private openEditor(
		day: Day,
		row: HTMLElement,
		initial: string,
		point: Point | undefined,
		commit: (value: string, reason: "save" | "enter" | "backspace") => number,
	): void {
		day.editing = true;
		row.className = "pp-entry is-editing";
		// An entry is one line of the note: Enter saves it, and line breaks
		// (from a paste) become spaces.
		let read: () => string = () => initial;
		let teardown = () => {};
		let done = false;

		const finish = (reason: "save" | "enter" | "backspace") => {
			if (done) return;
			done = true;
			this.active = null;
			const value = expandShortcuts(read().replace(/\r?\n/g, " ").trimEnd());
			teardown();
			const line = commit(value, reason);
			day.editing = false;
			const prevRow = row.previousElementSibling as HTMLElement | null;
			const prevLine = prevRow?.dataset.line;
			this.renderDay(day);
			if (reason === "enter") {
				const entry = parseEntries(day.text).find((e) => e.line === line) ?? null;
				this.startNew(day, line < 0 ? null : entry);
			} else if (reason === "backspace" && prevLine !== undefined) {
				const lineNo = Number(prevLine);
				const entry = parseEntries(day.text).find((e) => e.line === lineNo);
				const target = day.list.querySelector<HTMLElement>(`[data-line="${lineNo}"]`);
				if (entry && target) this.startEdit(day, entry, target);
			} else if (day.dirty) {
				day.dirty = false;
				void this.reload(day);
			}
		};

		// Obsidian's own editor where it is available: link and tag suggestions,
		// hotkeys, Live Preview. A plain textarea otherwise.
		const host = row.createDiv({ cls: "pp-editor pp-markdown" });
		const handlers = {
			enter: () => finish("enter"),
			// Escape leaves the entry, keeping what was typed, as in a note.
			escape: () => finish("save"),
			backspaceEmpty: () => finish("backspace"),
			blur: () => finish("save"),
			change: () => {},
		};
		const markdown = entryEditor(this.app, this, host, this.app.vault.getFileByPath(day.path), initial, handlers);
		if (markdown) {
			const { editor } = markdown;
			read = () => editor.getValue();
			teardown = () => markdown.destroy();
			// After the editor's update: it cannot be changed from inside one.
			handlers.change = () =>
				queueMicrotask(() => {
					if (done) return;
					const value = editor.getValue();
					const expanded = expandShortcuts(value.replace(/\r?\n/g, " "));
					if (expanded === value) return;
					const fromEnd = value.length - editor.posToOffset(editor.getCursor());
					editor.setValue(expanded);
					editor.setCursor(editor.offsetToPos(Math.max(0, expanded.length - fromEnd)));
				});
			this.active = { finish: () => finish("save") };
			const box = row.getBoundingClientRect();
			markdown.focus(point && { x: box.left + point.x, y: box.top + point.y });
			return;
		}
		host.remove();

		// A textarea so a long entry wraps onto the next ruled line as it is typed.
		const input = row.createEl("textarea", { cls: "pp-editor", attr: { rows: "1", spellcheck: "true" } });
		input.value = initial;
		read = () => input.value;
		const fit = () => {
			input.style.height = "";
			input.style.height = `${input.scrollHeight}px`;
		};
		input.addEventListener("input", () => {
			const expanded = expandShortcuts(input.value.replace(/\r?\n/g, " "));
			if (expanded !== input.value) {
				const end = expanded.length - (input.value.length - input.selectionEnd);
				input.value = expanded;
				input.setSelectionRange(end, end);
			}
			fit();
		});
		input.addEventListener("keydown", (e) => {
			if (e.isComposing) return;
			if (e.key === "Enter") {
				e.preventDefault();
				finish("enter");
			} else if (e.key === "Escape") {
				e.preventDefault();
				finish("save");
			} else if (e.key === "Backspace" && input.value === "") {
				e.preventDefault();
				finish("backspace");
			}
			e.stopPropagation();
		});
		input.addEventListener("blur", () => finish("save"));
		this.active = { finish: () => finish("save") };
		input.focus();
		input.setSelectionRange(initial.length, initial.length);
		fit();
	}

	private wireDrops(day: Day, body: HTMLElement): void {
		body.addEventListener("paste", (e) => {
			const files = imageFiles(e.clipboardData);
			if (files.length === 0) return;
			e.preventDefault();
			void this.addImages(day, files);
		});
		body.addEventListener("dragover", (e) => {
			const types = e.dataTransfer?.types ?? [];
			if (types.includes(ENTRY_MIME) || types.includes("Files")) {
				e.preventDefault();
				day.card.addClass("is-drop-target");
			}
		});
		body.addEventListener("dragleave", () => day.card.removeClass("is-drop-target"));
		body.addEventListener("drop", (e) => {
			day.card.removeClass("is-drop-target");
			const payload = e.dataTransfer?.getData(ENTRY_MIME);
			if (payload) {
				e.preventDefault();
				this.moveEntry(JSON.parse(payload) as DragPayload, day);
				return;
			}
			const files = imageFiles(e.dataTransfer);
			if (files.length === 0) return;
			e.preventDefault();
			void this.addImages(day, files);
		});
	}

	/**
	 * Touch screens have no drag and drop. Holding an entry picks it up: drag
	 * it to another day to move it there, or let go to open its menu.
	 */
	private holdToMove(day: Day, entry: Entry, row: HTMLElement): void {
		let timer = 0;
		let held = false;
		let x0 = 0;
		let y0 = 0;
		let drag: Lifted | null = null;
		const reset = () => {
			window.clearTimeout(timer);
			held = false;
			this.touching = false;
			row.removeClass("is-held", "is-lifted");
			drag?.stop();
			drag = null;
		};
		row.addEventListener(
			"touchstart",
			(e) => {
				reset();
				if (e.touches.length !== 1 || day.editing) return;
				this.touching = true;
				x0 = e.touches[0].clientX;
				y0 = e.touches[0].clientY;
				timer = window.setTimeout(() => {
					held = true;
					row.addClass("is-held");
					navigator.vibrate?.(10);
				}, 450);
			},
			{ passive: true },
		);
		row.addEventListener(
			"touchmove",
			(e) => {
				const t = e.touches[0];
				if (!held) {
					if (Math.abs(t.clientX - x0) > 10 || Math.abs(t.clientY - y0) > 10) window.clearTimeout(timer);
					return;
				}
				// Picked up: the finger moves the entry, not the page.
				e.preventDefault();
				if (!drag && Math.hypot(t.clientX - x0, t.clientY - y0) > 8) drag = this.lift(day, row, x0, y0);
				drag?.to(t.clientX, t.clientY);
			},
			{ passive: false },
		);
		row.addEventListener("touchend", (e) => {
			if (!held) return reset();
			// A hold is not a tap: it must not also start editing.
			e.preventDefault();
			const moved = drag !== null;
			const target = drag?.over() ?? null;
			reset();
			if (!moved) this.entryMenu(day, entry, row, x0, y0);
			else if (target && target !== day) this.moveEntry({ iso: day.iso, line: entry.line, raw: entry.raw }, target);
		});
		row.addEventListener("touchcancel", reset);
	}

	/** A copy of `row` that follows the finger, scrolling the days when it nears an edge. */
	private lift(day: Day, row: HTMLElement, x0: number, y0: number): Lifted {
		const root = this.contentEl.getBoundingClientRect();
		const box = row.getBoundingClientRect();
		const ghost = row.cloneNode(true) as HTMLElement;
		const boxes = row.querySelectorAll("input");
		ghost.querySelectorAll("input").forEach((b, i) => (b.checked = boxes[i]?.checked ?? false));
		ghost.addClass("pp-ghost");
		ghost.style.width = `${box.width}px`;
		ghost.style.left = `${box.left - root.left}px`;
		ghost.style.top = `${box.top - root.top}px`;
		this.contentEl.appendChild(ghost);
		row.addClass("is-lifted");
		const scroller = row.closest<HTMLElement>(".pp-grid");
		let x = x0;
		let y = y0;
		let over: Day | null = null;
		let frame = 0;
		const tick = () => {
			ghost.style.transform = `translate(${x - x0}px, ${y - y0}px)`;
			if (scroller) {
				// The phone's toolbar covers the bottom of the view.
				const s = scroller.getBoundingClientRect();
				const top = s.top + 48;
				const bottom = Math.min(s.bottom, window.innerHeight) - 96;
				if (y < top) scroller.scrollTop -= Math.min(16, (top - y) / 3);
				else if (y > bottom) scroller.scrollTop += Math.min(16, (y - bottom) / 3);
			}
			const card = document.elementFromPoint(x, y)?.closest(".pp-day");
			const next = this.days.find((d) => d.card === card) ?? null;
			if (next !== over) {
				over?.card.removeClass("is-drop-target");
				if (next && next !== day) next.card.addClass("is-drop-target");
				over = next;
			}
			frame = requestAnimationFrame(tick);
		};
		tick();
		return {
			to: (nx, ny) => {
				x = nx;
				y = ny;
			},
			over: () => over,
			stop: () => {
				cancelAnimationFrame(frame);
				ghost.remove();
				over?.card.removeClass("is-drop-target");
			},
		};
	}

	/** Edit, move or delete an entry: right click, or holding it on touch screens. */
	private entryMenu(day: Day, entry: Entry, row: HTMLElement, x: number, y: number): void {
		if (day.editing) return;
		const menu = new Menu();
		menu.addItem((i) => i.setTitle("Edit").setIcon("pencil").onClick(() => this.startEdit(day, entry, row)));
		menu.addSeparator();
		const week = this.panes.find((pane) => pane.days.includes(day))?.days ?? [];
		for (const target of week) {
			if (target === day) continue;
			menu.addItem((i) =>
				i
					.setTitle(`Move to ${weekdayName(target.date)}`)
					.setIcon("arrow-right")
					.onClick(() => this.moveEntry({ iso: day.iso, line: entry.line, raw: entry.raw }, target)),
			);
		}
		menu.addItem((i) =>
			i
				.setTitle("Move to next week")
				.setIcon("calendar-plus")
				.onClick(() => void this.moveToNextWeek(day, entry)),
		);
		menu.addSeparator();
		menu.addItem((i) =>
			i
				.setTitle("Delete")
				.setIcon("trash-2")
				.setWarning(true)
				.onClick(() => {
					this.write(day, deleteLine(entry.line, entry.raw));
					this.renderDay(day);
				}),
		);
		menu.showAtPosition({ x, y });
	}

	/** Move an entry to the same weekday next week, a day outside the view. */
	private async moveToNextWeek(day: Day, entry: Entry): Promise<void> {
		if (day.editing) return;
		const date = addDays(day.date, 7);
		try {
			await editDailyNote(this.app, date, (text) => mergeEntries(text, [entry.raw]));
		} catch (e) {
			console.error("Paper Planner: move failed", e);
			new Notice("Paper Planner: could not move the entry.");
			return;
		}
		this.write(day, deleteLine(entry.line, entry.raw));
		this.renderDay(day);
		new Notice(`Moved to ${weekdayName(date)}, ${shortDate(date)}`);
	}

	private moveEntry(from: DragPayload, to: Day): void {
		if (from.iso === to.iso) return;
		const source = this.days.find((d) => d.iso === from.iso);
		if (!source || source.editing || to.editing) return;
		// A day that already has the entry (say, from a recurring rule) keeps just one.
		this.write(to, (text) => ({ text: mergeEntries(text, [from.raw]), line: -1 }));
		this.write(source, deleteLine(from.line, from.raw));
		this.renderDay(to);
		this.renderDay(source);
	}

	private async addImages(day: Day, files: File[]): Promise<void> {
		for (const file of files) {
			const ext = file.name.includes(".") ? file.name.split(".").pop() : file.type.split("/")[1] || "png";
			const stamp = window.moment().format("YYYYMMDDHHmmss");
			const name = file.name && file.name !== "image.png" ? file.name : `Pasted image ${stamp}.${ext}`;
			try {
				const path = await this.app.fileManager.getAvailablePathForAttachment(name, day.path);
				const created = await this.app.vault.createBinary(path, await file.arrayBuffer());
				const link = this.app.fileManager.generateMarkdownLink(created, day.path);
				this.write(day, insertLine(null, null, link.startsWith("!") ? link : `!${link}`));
			} catch (e) {
				console.error("Paper Planner: image save failed", e);
				new Notice("Paper Planner: could not save the image.");
			}
		}
		if (!day.editing) this.renderDay(day);
	}
}

function imageFiles(data: DataTransfer | null): File[] {
	return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}
