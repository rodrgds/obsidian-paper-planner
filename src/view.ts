import {
	Component,
	ItemView,
	Keymap,
	MarkdownRenderer,
	Menu,
	Notice,
	Platform,
	requestUrl,
	type TAbstractFile,
	TFile,
	type ViewStateResult,
	type WorkspaceLeaf,
	debounce,
	setIcon,
} from "obsidian";
import { dailyPath, dailySettings, editDailyNote, editNote } from "./dailyNotes";
import { entryEditor, type NoteEditor, noteEditor, type Point, prepareEntryEditor } from "./editor";
import { type Coast, startsNewSwipe } from "./swipe";
import {
	classify,
	deleteLine,
	displayOrder,
	type Edit,
	type Entry,
	expandShortcuts,
	insertLine,
	joinFrontmatter,
	parseEntries,
	replaceLine,
	splitFrontmatter,
	toggleTask,
} from "./lines";
import type PaperPlannerPlugin from "./main";
import {
	focusTasks,
	goalProgress,
	isFocus,
	nextQuarter,
	plainText,
	type Quarter,
	quarterOf,
	quarterPath,
	quarterRange,
	quarterWeeks,
	weekInQuarter,
} from "./quarter";
import { mergeEntries } from "./recurring";
import {
	collectUnfinishedTasks,
	filterSnoozed,
	parseRadarFeed,
	pruneSnoozes,
	type RadarCache,
	type RadarItem,
	radarFreshness,
	sortRadarItems,
	type UnfinishedTask,
} from "./radar";
import { addDays, isoDate, shortDate, startOfDay, weekDays, weekRangeLabel, weekStartOf, weekdayName } from "./week";

export const VIEW_TYPE = "paper-planner";
const ENTRY_MIME = "application/x-paper-planner-entry";

type NoteEdit = (edit: (text: string) => string) => Promise<string>;

/** A card of entries backed by one note: a day of the week, or a quarter of the year. */
interface Day {
	date: Date;
	/** Identifies the card: an ISO date, or "2026-Q4". */
	iso: string;
	/** Its name in menus: "Monday", "Q2". */
	label: string;
	path: string;
	/** Edit the note, creating it if needed. */
	edit: NoteEdit;
	/** Where "Move to next ..." sends an entry, when that is not on screen. */
	next: { title: string; edit: NoteEdit; done: string } | null;
	/** The page it is on: a week, or a year for a quarter. */
	pane: Pane;
	/** A quarter's score, progress bar and weeks. */
	quarter: { of: Quarter; score: HTMLElement; bar: HTMLElement; weeks: HTMLElement } | null;
	text: string;
	/** Frontmatter prefix (with trailing newline) kept out of the desktop note editor. */
	frontmatter: string;
	/** Whether the card's initial disk read has completed (so Undo never clears initial text). */
	loaded: boolean;
	card: HTMLElement;
	body: HTMLElement;
	list: HTMLElement;
	comp: Component | null;
	/** Whole-card Live Preview editor on desktop (active pane only). */
	note: NoteEditor | null;
	saveTimer: number | null;
	unsaved: boolean;
	editing: boolean;
	dirty: boolean;
	timer: number | null;
	/** Serializes writes so they land on disk in order. */
	queue: Promise<unknown>;
}

/**
 * One page of the strip: the previous, current and next pages sit side by
 * side. A page is a week of days, or a year of quarters.
 */
interface Pane {
	kind: Mode;
	/** The week's first day, or the year's. */
	start: Date;
	el: HTMLElement;
	grid: HTMLElement;
	/** The week's place in its quarter and its focus, atop the days on narrow screens. */
	row: HTMLElement;
	quarter: Quarter;
	/** The quarter note's text. */
	goals: string;
	/** A focus is being typed in: redrawing would close its input. */
	typing: boolean;
	/** Optional Radar / Worry-About strip on today's dashboard pane. */
	radar?: HTMLElement;
	days: Day[];
}

type Mode = "day" | "week" | "year";

/** An entry picked up on a touch screen, following the finger. */
interface Lifted {
	to(x: number, y: number): void;
	/** The day under the finger. */
	over(): Day | null;
	stop(): void;
}

interface DragPayload {
	iso: string;
	/** The entry's note, for when its card has left the strip. */
	path: string;
	line: number;
	raw: string;
}

export class PaperPlannerView extends ItemView {
	private mode: Mode = "week";
	/** The current page's start: a week's first day, or January 1st. */
	private page: Date;
	/** The week to come back to from the year. */
	private start: Date;
	/** The day to show in Day (Dashboard) mode. */
	private day: Date;
	/** The year to come back to from the week. */
	private year = new Date().getFullYear();
	/** An entry dragged to an edge of the strip turns the page there after a moment. */
	private flip = { dir: 0, timer: 0 };
	private edgeEls: HTMLElement[] = [];
	private modeBtns = new Map<Mode, HTMLElement>();
	/** Quiet header status dot when a Radar feed URL is configured. */
	private radarDotEl!: HTMLElement;
	private radarCache: RadarCache | null = null;
	private radarSnoozes: Record<string, string> = {};
	private radarExpanded = false;
	private radarError = "";
	private radarTimer = 0;
	private radarInFlight = false;
	private unfinished: UnfinishedTask[] = [];
	/** The current week's place in its quarter and its focus, in the header when there is room. */
	private infoEl!: HTMLElement;
	private prevEl!: HTMLElement;
	private nextEl!: HTMLElement;
	/** Daily notes changed: the year view's weeks may have a new focus. */
	private refreshWeeks = debounce(() => this.drawAllWeeks(), 500, true);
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
	/** Vertical trackpad swipe to toggle between week and year (quarters) views. */
	private vSwipe = { active: false, done: false, scrolling: false, dy: 0, timer: 0, coast: { dir: 0, at: 0, low: 0 } as Coast };
	/** Touch pull-down from the top on mobile to toggle between week and year views. */
	private pull = { active: false, locked: false, startX: 0, startY: 0, dy: 0 };
	private modeAnimTimer = 0;
	/** The week a slide is gliding to (-1, 0 or 1), until it comes to rest. */
	private heading: number | null = null;
	/** Active horizontal glide animation frame, if any. */
	private slideRaf = 0;
	private headerControls: HTMLElement | null = null;
	/** A finger is on an entry: its long press is ours, not a context menu. */
	private touching = false;
	/** The entry being edited, if any; `finish` saves it. */
	private active: { finish: () => void } | null = null;
	/** Rendered Markdown per entry text, so redrawing a day is synchronous and does not flicker. */
	private rendered = new Map<string, HTMLElement>();
	/** Unobstructed track height and safe-area inset on mobile, kept steady while the keyboard is open. */
	private resting = { width: 0, height: 0, inset: -1 };
	/** Calendar day last rendered as today, so Today refreshes after midnight. */
	private todayIso = "";

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: PaperPlannerPlugin,
	) {
		super(leaf);
		// Let opening a note replace the home planner instead of leaving it behind as a tab.
		this.navigation = true;
		this.mode = plugin.settings.defaultMode === "day" ? "day" : "week";
		this.day = startOfDay(new Date());
		this.start = weekStartOf(this.day, plugin.settings.weekStart);
		this.page = this.start;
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
		const prev = header.createEl("button", { cls: "clickable-icon" });
		setIcon(prev, "chevron-left");
		this.weekTitleEl = header.createDiv({ cls: "pp-title" });
		const next = header.createEl("button", { cls: "clickable-icon" });
		setIcon(next, "chevron-right");
		const today = header.createEl("button", { cls: "pp-today", text: "Today" });
		const modes = header.createDiv({ cls: "pp-modes", attr: { role: "tablist", "aria-label": "Planner view" } });
		this.modeBtns.clear();
		const modeDefs: Array<{ mode: Mode; label: string; icon: string; title: string }> = [
			{ mode: "day", label: "Day", icon: "sun", title: "Today dashboard & quarter goals" },
			{ mode: "week", label: "Week", icon: "calendar-days", title: "Weekly grid" },
			{ mode: "year", label: "Year", icon: "layout-grid", title: "Year's four quarters" },
		];
		for (const def of modeDefs) {
			const btn = modes.createEl("button", {
				cls: "pp-mode-btn",
				attr: { role: "tab", "aria-label": def.title },
			});
			setIcon(btn.createSpan({ cls: "pp-mode-icon" }), def.icon);
			btn.createSpan({ cls: "pp-mode-text", text: def.label });
			this.registerDomEvent(btn, "click", () => {
				if (this.mode !== def.mode) this.setMode(def.mode);
			});
			this.modeBtns.set(def.mode, btn);
		}
		this.radarDotEl = header.createEl("button", { cls: "pp-radar-dot", attr: { type: "button" } });
		this.radarDotEl.hide();
		this.registerDomEvent(this.radarDotEl, "click", () => {
			if (this.mode !== "day") this.setMode("day", { day: new Date() });
			else void this.refreshRadar(true);
		});
		this.infoEl = header.createDiv({ cls: "pp-week-info" });
		this.prevEl = prev;
		this.nextEl = next;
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
		this.registerDomEvent(this.trackEl, "touchstart", (e) => this.onPullStart(e), { passive: true });
		this.registerDomEvent(this.trackEl, "touchmove", (e) => this.onPullMove(e), { passive: false });
		this.registerDomEvent(this.trackEl, "touchend", () => this.onPullEnd());
		this.registerDomEvent(this.trackEl, "touchcancel", () => this.endPull());
		// Keep the current page in view when the pane is resized or first shown.
		// On mobile, keep the year's size steady when the keyboard shrinks the pane
		// and scroll only the vertical container so the editing line stays visible.
		const resize = new ResizeObserver(() => {
			this.syncMetrics();
			this.center();
			this.revealEditing();
		});
		resize.observe(this.trackEl);
		this.register(() => resize.disconnect());
		// Narrow panes have no room in the header for the week's focus: it
		// moves atop the days instead.
		const width = new ResizeObserver(() => {
			this.containerEl.toggleClass("pp-narrow", this.contentEl.clientWidth <= 640);
			this.fitInfo();
		});
		width.observe(this.contentEl);
		this.register(() => width.disconnect());
		// Where a dragged entry turns the page: shown while it rests there.
		this.edgeEls = [-1, 1].map((dir) => {
			const edge = root.createDiv({ cls: `pp-edge ${dir < 0 ? "is-prev" : "is-next"}` });
			setIcon(edge, dir < 0 ? "chevron-left" : "chevron-right");
			return edge;
		});
		this.registerDomEvent(this.trackEl, "dragover", (e) => {
			if (e.dataTransfer?.types.includes(ENTRY_MIME)) this.dragAt(e.clientX);
		});
		this.registerDomEvent(this.trackEl, "dragleave", (e) => {
			if (!this.trackEl.contains(e.relatedTarget as Node | null)) this.dragAt(null);
		});
		this.registerDomEvent(this.trackEl, "drop", () => this.dragAt(null));
		// The dragged entry's card may have left the strip: listen on the document.
		this.registerDomEvent(this.containerEl.ownerDocument, "dragend", () => this.dragAt(null));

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
		const move = (dir: 1 | -1) => this.step(dir);
		this.registerDomEvent(prev, "click", () => move(-1));
		this.registerDomEvent(next, "click", () => move(1));
		this.registerDomEvent(today, "click", () => this.showToday());
		this.registerDomEvent(root, "keydown", (e) => {
			if (
				e.target instanceof HTMLInputElement ||
				(e.target as HTMLElement).closest(".pp-editor, .pp-note-editor") ||
				e.ctrlKey ||
				e.metaKey ||
				e.shiftKey
			)
				return;
			if (e.key === "ArrowLeft") move(-1);
			else if (e.key === "ArrowRight") move(1);
			else return;
			e.preventDefault();
		});

		const onFile = (file: TAbstractFile, oldPath?: string) => {
			for (const day of this.days) {
				if (day.path === file.path || day.path === oldPath) this.scheduleReload(day);
			}
			for (const pane of this.panes) {
				const path = this.quarterNote(pane.quarter);
				if (pane.kind === "week" && (path === file.path || path === oldPath)) void this.loadGoals(pane);
			}
			if (this.mode === "day") void this.loadUnfinished();
		};
		// A focus tagged or ticked in a daily note: the year's and day's quarter week marks read the
		// metadata cache, so they follow it rather than the file.
		const onMeta = (file: TFile) => {
			if ((this.mode === "year" || this.mode === "day") && file.path.startsWith(`${dailySettings(this.app).folder}/`))
				this.refreshWeeks();
		};
		this.registerEvent(this.app.metadataCache.on("changed", onMeta));
		this.registerEvent(this.app.metadataCache.on("deleted", onMeta));
		this.registerEvent(this.app.vault.on("modify", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("create", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("delete", (f) => onFile(f)));
		this.registerEvent(this.app.vault.on("rename", (f, old) => onFile(f, old)));

		this.loadRadarStorage();
		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "visible") void this.refreshRadar(false);
		});
		this.registerDomEvent(window, "focus", () => void this.refreshRadar(false));
		this.applySettings();
		void this.plugin.fillRecurring(false);
		// Get Obsidian's editor ready while idle, so the first click is as quick as the rest.
		const warm = window.setTimeout(() => prepareEntryEditor(this.app), 300);
		this.register(() => window.clearTimeout(warm));
	}

	async onClose(): Promise<void> {
		this.finishActive();
		this.refreshWeeks.cancel();
		if (this.settleTimer !== null) window.clearTimeout(this.settleTimer);
		window.clearTimeout(this.swipe.timer);
		window.clearTimeout(this.vSwipe.timer);
		window.clearTimeout(this.modeAnimTimer);
		window.clearInterval(this.radarTimer);
		this.cancelSlide();
		for (const pane of this.panes) this.dropPane(pane);
		this.panes = [];
		this.days = [];
		this.rendered.clear();
		this.dragAt(null);
		this.contentEl.empty();
		this.headerControls?.remove();
		this.headerControls = null;
	}

	/** Re-apply settings: image height and week start. */
	applySettings(): void {
		this.contentEl.style.setProperty("--pp-image-lines", String(this.plugin.settings.imageLines));
		this.render();
		this.scheduleRadar();
		void this.refreshRadar(false);
	}

	getState(): Record<string, unknown> {
		return { ...super.getState(), mode: this.mode };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const mode = (state as { mode?: unknown } | null)?.mode;
		if ((mode === "day" || mode === "week" || mode === "year") && mode !== this.mode) {
			this.mode = mode;
			if (this.modeBtns.size) this.render();
		}
		await super.setState(state, result);
	}

	/** Switch between Day (dashboard), Week, and Year views. */
	private setMode(mode: Mode, at: { start?: Date; day?: Date; year?: number } = {}): void {
		this.finishActive();
		this.mode = mode;
		if (at.day) {
			this.day = startOfDay(at.day);
			this.start = weekStartOf(this.day, this.plugin.settings.weekStart);
		} else if (at.start) {
			this.start = weekStartOf(startOfDay(at.start), this.plugin.settings.weekStart);
			const today = startOfDay(new Date());
			this.day = weekStartOf(today, this.plugin.settings.weekStart).getTime() === this.start.getTime() ? today : this.start;
		} else if (mode === "day") {
			const today = startOfDay(new Date());
			const todayWeek = weekStartOf(today, this.plugin.settings.weekStart).getTime();
			if (todayWeek === this.start.getTime()) this.day = today;
			else if (weekStartOf(this.day, this.plugin.settings.weekStart).getTime() !== this.start.getTime()) this.day = this.start;
		}
		// The year opens on the one the week counts towards.
		this.year = at.year ?? (mode === "year" ? weekInQuarter(this.start, this.plugin.settings.weekStart).quarter.year : this.year);
		this.render();
		this.app.workspace.requestSaveLayout();
	}

	/** Draw Day (dashboard), Week, or Year, whichever is showing. */
	private render(): void {
		if (!this.plugin.settings.quarters && this.mode === "year") this.mode = "week";
		const year = this.mode === "year";
		const dayMode = this.mode === "day";
		this.containerEl.toggleClass("pp-is-year", year);
		this.containerEl.toggleClass("pp-is-day", dayMode);
		this.modeBtns.get("year")?.toggle(this.plugin.settings.quarters);
		for (const [m, btn] of this.modeBtns) {
			const active = m === this.mode;
			btn.toggleClass("is-active", active);
			btn.setAttr("aria-selected", String(active));
		}
		this.infoEl.toggle(this.plugin.settings.quarters && this.mode === "week");
		this.infoEl.empty();
		this.prevEl.setAttr("aria-label", year ? "Previous year" : dayMode ? "Previous day" : "Previous week");
		this.nextEl.setAttr("aria-label", year ? "Next year" : dayMode ? "Next day" : "Next week");
		this.goTo(year ? new Date(this.year, 0, 1) : dayMode ? this.day : this.start);
	}

	/** The first day of the page holding `date`: that day, its week, or its year. */
	private pageStart(date: Date): Date {
		if (this.mode === "year") return new Date(date.getFullYear(), 0, 1);
		if (this.mode === "day") return startOfDay(date);
		return weekStartOf(startOfDay(date), this.plugin.settings.weekStart);
	}

	/** The page `n` pages after the one starting on `start`. */
	private shift(start: Date, n: number): Date {
		if (this.mode === "year") return new Date(start.getFullYear() + n, 0, 1);
		if (this.mode === "day") return addDays(start, n);
		return addDays(start, 7 * n);
	}

	private buildPage(start: Date): Pane {
		if (this.mode === "year") return this.buildYear(start.getFullYear());
		if (this.mode === "day") return this.buildDashboard(start);
		return this.buildPane(start);
	}

	/** A day's dashboard page: full-height editable daily scratchpad beside Radar + current quarter goals. */
	private buildDashboard(date: Date): Pane {
		const page = createDiv({ cls: "pp-page is-day" });
		const grid = page.createDiv({ cls: "pp-dashboard" });
		const todayIso = isoDate(new Date());
		const q = quarterOf(date);
		const dayCard = this.buildDay(
			// Pane reference attached below.
			null as unknown as Pane,
			grid,
			date,
			todayIso,
			1,
		);
		dayCard.card.addClass("pp-dash-today");
		const side = grid.createDiv({ cls: "pp-dash-side" });
		const radar = side.createDiv({ cls: "pp-radar is-empty" });
		const pane: Pane = {
			kind: "day",
			start: startOfDay(date),
			el: page,
			grid,
			row: createDiv(),
			quarter: q,
			goals: "",
			typing: false,
			radar,
			days: [],
		};
		dayCard.pane = pane;
		const cards: Day[] = [dayCard];
		if (this.plugin.settings.quarters) {
			const qCard = this.buildQuarter(pane, q, quarterOf(new Date()), side);
			void this.drawWeeks(qCard);
			cards.push(qCard);
		}
		pane.days = cards;
		this.drawRadarForPane(pane);
		return pane;
	}

	private loadRadarStorage(): void {
		const appAny = this.app as unknown as {
			loadLocalStorage?: (key: string) => unknown;
		};
		try {
			const rawCache = appAny.loadLocalStorage?.("paper-planner:radar-cache");
			if (rawCache && typeof rawCache === "object") {
				const parsed = parseRadarFeed((rawCache as { feed?: unknown }).feed);
				const fetchedAt = Number((rawCache as { fetchedAt?: unknown }).fetchedAt);
				if (parsed && Number.isFinite(fetchedAt)) this.radarCache = { feed: parsed, fetchedAt };
			}
			const rawSnooze = appAny.loadLocalStorage?.("paper-planner:radar-snooze");
			if (rawSnooze && typeof rawSnooze === "object") {
				this.radarSnoozes = pruneSnoozes(rawSnooze as Record<string, string>, isoDate(new Date()));
			}
		} catch {
			// Ignore malformed per-device cache.
		}
	}

	private saveRadarStorage(): void {
		const appAny = this.app as unknown as {
			saveLocalStorage?: (key: string, value: unknown) => void;
		};
		try {
			appAny.saveLocalStorage?.("paper-planner:radar-cache", this.radarCache);
			appAny.saveLocalStorage?.("paper-planner:radar-snooze", this.radarSnoozes);
		} catch {
			// Ignore quota errors on restricted environments.
		}
	}

	private scheduleRadar(): void {
		window.clearInterval(this.radarTimer);
		this.radarTimer = 0;
		if (!this.plugin.settings.radarUrl) {
			this.drawAllRadar();
			return;
		}
		const minutes = Math.max(1, Math.min(60, this.plugin.settings.radarMinutes || 5));
		this.radarTimer = window.setInterval(() => {
			if (document.visibilityState === "visible") void this.refreshRadar(false);
		}, minutes * 60_000);
	}

	private async refreshRadar(force: boolean): Promise<void> {
		const url = this.plugin.settings.radarUrl;
		if (!url) {
			this.radarError = "";
			this.drawAllRadar();
			return;
		}
		const intervalMs = Math.max(1, Math.min(60, this.plugin.settings.radarMinutes || 5)) * 60_000;
		if (!force && this.radarCache && Date.now() - this.radarCache.fetchedAt < intervalMs - 5_000) {
			this.drawAllRadar();
			return;
		}
		if (this.radarInFlight) return;
		this.radarInFlight = true;
		try {
			const headers: Record<string, string> = { Accept: "application/json" };
			if (this.plugin.settings.radarToken) headers.Authorization = `Bearer ${this.plugin.settings.radarToken}`;
			const res = await requestUrl({ url, method: "GET", headers, throw: false });
			if (res.status < 200 || res.status >= 300) {
				this.radarError = `HTTP ${res.status}`;
			} else {
				const parsed = parseRadarFeed(res.json);
				if (parsed) {
					this.radarCache = { feed: parsed, fetchedAt: Date.now() };
					this.radarError = "";
					this.saveRadarStorage();
				} else {
					this.radarError = "Invalid radar JSON";
				}
			}
		} catch {
			this.radarError = "Unreachable";
		} finally {
			this.radarInFlight = false;
			this.drawAllRadar();
		}
	}

	private async loadUnfinished(): Promise<void> {
		const today = startOfDay(new Date());
		const weekStart = weekStartOf(today, this.plugin.settings.weekStart);
		const earlier: Array<{ date: Date; dayLabel: string; text: string }> = [];
		for (const date of weekDays(weekStart)) {
			if (date.getTime() >= today.getTime()) break;
			const file = this.app.vault.getFileByPath(dailyPath(this.app, date));
			if (!file) continue;
			const text = await this.app.vault.cachedRead(file);
			earlier.push({ date, dayLabel: weekdayName(date).slice(0, 3), text });
		}
		this.unfinished = collectUnfinishedTasks(earlier);
		this.drawAllRadar();
	}

	private async moveUnfinishedToToday(): Promise<void> {
		if (!this.unfinished.length) return;
		const tasks = [...this.unfinished];
		const byIso = new Map<string, UnfinishedTask[]>();
		for (const t of tasks) {
			const k = isoDate(t.date);
			const list = byIso.get(k) ?? [];
			list.push(t);
			byIso.set(k, list);
		}
		await editDailyNote(this.app, new Date(), (text) =>
			mergeEntries(
				text,
				tasks.map((t) => t.raw),
			),
		);
		for (const list of byIso.values()) {
			const sorted = [...list].sort((a, b) => b.line - a.line);
			await editDailyNote(this.app, sorted[0].date, (text) => {
				let next = text;
				for (const item of sorted) next = deleteLine(item.line, item.raw)(next).text;
				return next;
			});
		}
		new Notice(`Moved ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} to today.`);
		await this.loadUnfinished();
	}

	private snoozeRadarItem(id: string): void {
		const todayIso = isoDate(new Date());
		this.radarSnoozes = pruneSnoozes({ ...this.radarSnoozes, [id]: todayIso }, todayIso);
		this.saveRadarStorage();
		this.drawAllRadar();
	}

	private activeRadarItems(): RadarItem[] {
		if (!this.plugin.settings.radarUrl || !this.radarCache) return [];
		const todayIso = isoDate(new Date());
		return sortRadarItems(filterSnoozed(this.radarCache.feed.items, this.radarSnoozes, todayIso));
	}

	private drawAllRadar(): void {
		this.drawRadarDot();
		for (const pane of this.panes) {
			if (pane.kind === "day") this.drawRadarForPane(pane);
		}
	}

	private drawRadarDot(): void {
		if (!this.radarDotEl) return;
		const url = this.plugin.settings.radarUrl;
		if (!url) {
			this.radarDotEl.hide();
			return;
		}
		this.radarDotEl.show();
		const items = this.activeRadarItems();
		const fresh = this.radarCache
			? radarFreshness(this.radarCache.feed.generatedAt, this.radarCache.fetchedAt, Date.now())
			: null;
		const crit = items.filter((i) => i.severity === "critical").length;
		const warn = items.filter((i) => i.severity === "warning").length;
		this.radarDotEl.removeClass("is-critical", "is-warning", "is-quiet");
		let label: string;
		if (crit > 0) {
			this.radarDotEl.addClass("is-critical");
			label = `Radar · ${crit} critical${warn ? `, ${warn} warning` : ""}${fresh ? ` · ${fresh.agoLabel}` : ""}`;
		} else if (warn > 0 || fresh?.stale || this.radarError) {
			this.radarDotEl.addClass("is-warning");
			label =
				warn > 0
					? `Radar · ${warn} ${warn === 1 ? "warning" : "warnings"}${fresh ? ` · ${fresh.agoLabel}` : ""}`
					: fresh?.stale
						? `Radar · stale (last updated ${fresh.clockLabel})`
						: `Radar · ${this.radarError}`;
		} else {
			this.radarDotEl.addClass("is-quiet");
			label = `Radar · all quiet${fresh ? ` · ${fresh.agoLabel}` : ""}`;
		}
		this.radarDotEl.setAttr("aria-label", label);
		this.radarDotEl.setAttr("title", label);
	}

	private drawRadarForPane(pane: Pane): void {
		const el = pane.radar;
		if (!el) return;
		el.empty();
		const todayIso = isoDate(new Date());
		if (isoDate(pane.start) !== todayIso) {
			el.addClass("is-empty");
			return;
		}
		const items = this.activeRadarItems();
		const fresh = this.radarCache
			? radarFreshness(this.radarCache.feed.generatedAt, this.radarCache.fetchedAt, Date.now())
			: null;
		const showUnfinished = this.unfinished.length > 0 && (this.radarSnoozes["local.unfinished"] ?? "") < todayIso;
		const showStale = !!this.plugin.settings.radarUrl && (fresh?.stale || (!!this.radarError && !this.radarCache));

		if (!items.length && !showUnfinished && !showStale) {
			el.addClass("is-empty");
			pane.grid.toggleClass("is-solo", !this.plugin.settings.quarters);
			return;
		}
		el.removeClass("is-empty");
		pane.grid.removeClass("is-solo");

		const limit = this.radarExpanded ? items.length : 5;
		for (const item of items.slice(0, limit)) {
			const row = el.createDiv({ cls: `pp-radar-row is-${item.severity}` });
			row.createSpan({ cls: "pp-radar-sev" });
			const main = row.createEl(item.url ? "a" : "span", {
				cls: "pp-radar-main",
				attr: item.url ? { href: item.url, target: "_blank", rel: "noopener noreferrer" } : undefined,
			});
			main.createSpan({ cls: "pp-radar-title", text: item.title });
			if (item.detail) main.createSpan({ cls: "pp-radar-detail", text: item.detail });
			const dismiss = row.createEl("button", {
				cls: "pp-radar-dismiss",
				attr: { type: "button", "aria-label": "Snooze until tomorrow" },
				text: "×",
			});
			dismiss.addEventListener("click", (e) => {
				e.stopPropagation();
				this.snoozeRadarItem(item.id);
			});
		}

		if (items.length > 5) {
			const toggle = el.createEl("button", {
				cls: "pp-radar-more",
				attr: { type: "button" },
				text: this.radarExpanded ? "Show fewer" : `+${items.length - 5} more`,
			});
			toggle.addEventListener("click", () => {
				this.radarExpanded = !this.radarExpanded;
				this.drawAllRadar();
			});
		}

		if (showUnfinished) {
			const days = [...new Set(this.unfinished.map((t) => t.dayLabel))];
			const n = this.unfinished.length;
			const row = el.createDiv({ cls: "pp-radar-row is-info" });
			row.createSpan({ cls: "pp-radar-sev" });
			const main = row.createSpan({ cls: "pp-radar-main" });
			main.createSpan({ cls: "pp-radar-title", text: `${n} unfinished from ${days.join(", ")}` });
			const moveBtn = row.createEl("button", {
				cls: "pp-radar-action",
				attr: { type: "button" },
				text: "Move to today",
			});
			moveBtn.addEventListener("click", () => void this.moveUnfinishedToToday());
			const dismiss = row.createEl("button", {
				cls: "pp-radar-dismiss",
				attr: { type: "button", "aria-label": "Dismiss until tomorrow" },
				text: "×",
			});
			dismiss.addEventListener("click", () => this.snoozeRadarItem("local.unfinished"));
		}

		if (showStale) {
			const msg = fresh?.stale
				? `Radar last updated ${fresh.clockLabel}`
				: `Radar unreachable (${this.radarError})`;
			const row = el.createDiv({ cls: "pp-radar-row is-stale" });
			row.createSpan({ cls: "pp-radar-sev" });
			row.createSpan({ cls: "pp-radar-detail", text: msg });
		}
	}

	private quarterNote(quarter: Quarter): string {
		return quarterPath(this.plugin.settings.quarterFolder, quarter);
	}

	/** A year's page: its four quarters, each a card of goals backed by its quarter note. */
	private buildYear(year: number): Pane {
		const page = createDiv({ cls: "pp-page is-year" });
		const grid = page.createDiv({ cls: "pp-year" });
		const pane: Pane = {
			kind: "year",
			start: new Date(year, 0, 1),
			el: page,
			grid,
			row: createDiv(),
			quarter: { year, q: 1 },
			goals: "",
			typing: false,
			days: [],
		};
		const now = quarterOf(new Date());
		pane.days = [1, 2, 3, 4].map((q) => this.buildQuarter(pane, { year, q }, now));
		for (const day of pane.days) void this.drawWeeks(day);
		return pane;
	}

	private buildQuarter(pane: Pane, quarter: Quarter, now: Quarter, parent: HTMLElement = pane.grid): Day {
		const { year, q } = quarter;
		const current = year === now.year && q === now.q;
		const { card, head, body, list, filler } = this.buildCard(parent, `Q${q}`, quarterRange(q), current);
		card.addClass("pp-quarter");
		const score = head.createSpan({ cls: "pp-score" });
		const progress = createDiv({ cls: "pp-progress" });
		const bar = progress.createDiv();
		const weeks = createDiv({ cls: "pp-weeks" });
		head.after(progress, weeks);
		const path = this.quarterNote(quarter);
		const after = nextQuarter(quarter);
		const day: Day = {
			date: new Date(year, (q - 1) * 3, 1),
			iso: `${year}-Q${q}`,
			label: `Q${q}`,
			path,
			edit: (edit) => editNote(this.app, path, edit, async () => ""),
			// Q1 to Q3 have the next quarter on screen; Q4's is next year's Q1.
			next:
				q === 4
					? {
							title: `Move to Q1 ${after.year}`,
							edit: (edit) => editNote(this.app, this.quarterNote(after), edit, async () => ""),
							done: `Moved to Q1 ${after.year}`,
						}
					: null,
			pane,
			quarter: { of: quarter, score, bar, weeks },
			text: "",
			frontmatter: "",
			loaded: false,
			card,
			body,
			list,
			comp: null,
			note: null,
			saveTimer: null,
			unsaved: false,
			editing: false,
			dirty: false,
			timer: null,
			queue: Promise.resolve(),
		};
		filler.addEventListener("click", () => {
			this.finishActive();
			this.startNew(day, null);
		});
		this.wireNoteBodyClick(day, body);
		this.wireDrops(day, body);
		return day;
	}

	/** A card: a heading with a name and a detail, over ruled lines. */
	private buildCard(parent: HTMLElement, name: string, detail: string, current: boolean) {
		const card = parent.createDiv({ cls: "pp-day" });
		if (current) card.addClass("is-today");
		const head = card.createDiv({ cls: "pp-day-header" });
		head.createSpan({ cls: "pp-day-name", text: name });
		head.createSpan({ cls: "pp-day-date", text: detail });
		const body = card.createDiv({ cls: "pp-body" });
		const list = body.createDiv({ cls: "pp-list" });
		const filler = body.createDiv({ cls: "pp-filler" });
		return { card, head, body, list, filler };
	}

	/** A quarter's goals done, as a count, a percentage and a bar. */
	private drawScore(day: Day): void {
		if (!day.quarter) return;
		const { done, total } = goalProgress(day.text);
		const pct = total ? Math.round((done / total) * 100) : 0;
		const { score, bar } = day.quarter;
		score.empty();
		if (total) {
			score.createSpan({ cls: "pp-score-count", text: `${done}/${total}` });
			score.createSpan({ cls: "pp-score-pct", text: `${pct}%` });
		}
		score.setAttr("aria-label", total ? `${done} of ${total} goals done` : "");
		bar.style.width = `${pct}%`;
	}

	private drawAllWeeks(): void {
		for (const day of this.days) if (day.quarter) void this.drawWeeks(day);
	}

	/**
	 * One mark per week of the quarter: empty with no focus set, half filled
	 * while its focus is open, filled once every focus task is done. A tap
	 * opens the week.
	 */
	private async drawWeeks(day: Day): Promise<void> {
		const quarter = day.quarter;
		if (!quarter) return;
		const weekStart = this.plugin.settings.weekStart;
		const weeks = quarterWeeks(quarter.of, weekStart);
		const thisWeek = weekStartOf(startOfDay(new Date()), weekStart).getTime();
		const focus = await Promise.all(weeks.map((start) => this.weekFocus(start)));
		if (!day.pane.el.isConnected) return;
		quarter.weeks.empty();
		weeks.forEach((start, i) => {
			const { done, total } = focus[i];
			const mark = quarter.weeks.createEl("button", { cls: "pp-week-mark" });
			if (total) mark.addClass(done === total ? "is-done" : "is-open");
			if (start.getTime() === thisWeek) mark.addClass("is-now");
			else if (start.getTime() < thisWeek) mark.addClass("is-past");
			if (i >= 12) mark.addClass("is-review");
			const state = total ? `${done} of ${total} focus done` : "no focus set";
			mark.setAttr("aria-label", `Week ${i + 1}${i >= 12 ? " (review)" : ""}, ${shortDate(start)}: ${state}`);
			mark.addEventListener("click", () => this.setMode("week", { start }));
		});
	}

	/** The week's tasks tagged #focus, done and in all. Only notes the cache says are tagged are read. */
	private async weekFocus(start: Date): Promise<{ done: number; total: number }> {
		let done = 0;
		let total = 0;
		for (const date of weekDays(start)) {
			const file = this.app.vault.getFileByPath(dailyPath(this.app, date));
			if (!file) continue;
			const tags = this.app.metadataCache.getFileCache(file)?.tags;
			if (!tags?.some((t) => t.tag.toLowerCase() === "#focus")) continue;
			for (const task of focusTasks(await this.app.vault.cachedRead(file))) {
				total++;
				if (task.checked) done++;
			}
		}
		return { done, total };
	}

	/** Render the week holding `date`, with its neighbours on either side. */
	private goTo(date: Date): void {
		this.finishActive();
		this.todayIso = isoDate(new Date());
		this.page = this.pageStart(date);
		for (const pane of this.panes) this.dropPane(pane);
		// Link styles depend on which notes exist; start each page fresh.
		this.rendered.clear();
		this.panes = [-1, 0, 1].map((n) => this.buildPage(this.shift(this.page, n)));
		this.trackEl.append(...this.panes.map((pane) => pane.el));
		this.panesChanged();
		const current = this.panes[1].days;
		void Promise.all(current.map((day) => this.reload(day))).then(() => this.revealToday());
		for (const pane of [this.panes[0], this.panes[2]]) for (const day of pane.days) void this.reload(day);
	}

	/** Show the previous or next week at once: the arrows and keys skip the swipe animation. */
	private step(dir: 1 | -1): void {
		const width = this.trackEl.clientWidth;
		if (!width) return this.goTo(this.shift(this.page, dir));
		this.land();
		// Already built on that side: land on it and recycle, as a finished swipe does.
		this.trackEl.scrollLeft = (1 + dir) * width;
		this.settle();
	}

	/** Back to this week or year, reusing it when it is already on screen or next to it. */
	private showToday(): void {
		const now = new Date();
		const today = this.pageStart(now);
		if (this.todayIso && this.todayIso !== isoDate(now)) return this.goTo(today);
		const pages =
			this.mode === "year"
				? today.getFullYear() - this.page.getFullYear()
				: this.mode === "day"
					? Math.round((today.getTime() - this.page.getTime()) / 86_400_000)
					: Math.round((today.getTime() - this.page.getTime()) / (7 * 86_400_000));
		if (pages === 0) {
			this.center();
			this.revealToday();
		} else if (pages === 1 || pages === -1) {
			this.step(pages);
			this.revealToday();
		} else this.goTo(today);
	}

	private cancelSlide(): void {
		if (!this.slideRaf) return;
		window.cancelAnimationFrame(this.slideRaf);
		this.slideRaf = 0;
		if (!this.swipe.active) this.trackEl.removeClass("is-swiping");
	}

	/** Scroll to the previous or next week (or back to this one, 0) with a crisp 180ms glide. */
	private slide(dir: 1 | 0 | -1): void {
		const width = this.trackEl.clientWidth;
		if (!width) return;
		this.cancelSlide();
		const target = (1 + dir) * width;
		const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		this.heading = dir;
		if (!smooth) {
			this.trackEl.scrollLeft = target;
			this.settle();
			return;
		}
		const from = this.trackEl.scrollLeft;
		if (Math.abs(target - from) <= 1) {
			this.trackEl.scrollLeft = target;
			this.settle();
			return;
		}
		const duration = 180;
		const started = performance.now();
		this.trackEl.addClass("is-swiping");
		const tick = (now: number) => {
			const t = Math.min(1, (now - started) / duration);
			const eased = 1 - (1 - t) ** 3;
			this.trackEl.scrollLeft = from + (target - from) * eased;
			if (t < 1) {
				this.slideRaf = window.requestAnimationFrame(tick);
			} else {
				this.slideRaf = 0;
				this.trackEl.removeClass("is-swiping");
				this.settle();
			}
		};
		this.slideRaf = window.requestAnimationFrame(tick);
	}

	/**
	 * Trackpad swipes move exactly one week sideways, or zoom between Week and
	 * Year (quarters) vertically when not scrolling inside a card. Native scroll
	 * snapping fights a trackpad's momentum, so wheel input drives both axes
	 * with a momentum guard (`startsNewSwipe`).
	 */
	private onWheel(e: WheelEvent): void {
		if (e.ctrlKey || e.metaKey) return;
		const vertical = !this.swipe.active && (this.vSwipe.active || Math.abs(e.deltaY) > Math.abs(e.deltaX));
		if (vertical) {
			this.onVerticalWheel(e);
			return;
		}
		if (this.vSwipe.active || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
		e.preventDefault();
		const width = this.trackEl.clientWidth;
		if (!width) return;
		const swipe = this.swipe;
		// A pause in the events ends the swipe, momentum included.
		window.clearTimeout(swipe.timer);
		swipe.timer = window.setTimeout(() => this.endSwipe(), 150);
		if (swipe.done) {
			const now = performance.now();
			const reversed = Math.sign(e.deltaX) !== swipe.coast.dir && Math.abs(e.deltaX) >= 8;
			const freshSame = now - swipe.coast.at >= 280 && Math.abs(e.deltaX) >= 24 && startsNewSwipe(swipe.coast, e.deltaX, now);
			if (!reversed && !freshSame) {
				if (now - swipe.coast.at >= 120) swipe.coast.low = Math.min(swipe.coast.low, Math.abs(e.deltaX));
				return;
			}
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
		if (Math.abs(swipe.dx) > Math.min(width / 5, 130)) {
			swipe.done = true;
			swipe.coast = { dir: Math.sign(swipe.dx), at: performance.now(), low: Math.abs(e.deltaX) };
			this.slide(swipe.dx > 0 ? 1 : -1);
		}
	}

	private canScrollVertically(target: EventTarget | null, deltaY: number): boolean {
		let el = target instanceof HTMLElement ? target : null;
		while (el && el !== this.trackEl) {
			if (el.scrollHeight > el.clientHeight + 2) {
				const oy = getComputedStyle(el).overflowY;
				if (oy === "auto" || oy === "scroll") {
					if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
					if (deltaY < 0 && el.scrollTop > 1) return true;
				}
			}
			el = el.parentElement;
		}
		return false;
	}

	private isScrolledDown(target: EventTarget | null): boolean {
		let el = target instanceof HTMLElement ? target : null;
		while (el && el !== this.trackEl) {
			if (el.scrollHeight > el.clientHeight + 2 && el.scrollTop > 1) return true;
			el = el.parentElement;
		}
		return false;
	}

	private modeLadder(): Mode[] {
		return this.plugin.settings.quarters ? ["year", "week", "day"] : ["week", "day"];
	}

	private adjacentMode(dir: 1 | -1): Mode | null {
		const ladder = this.modeLadder();
		if (ladder.length < 2) return null;
		const idx = ladder.indexOf(this.mode);
		if (idx < 0) return null;
		return ladder[(idx + dir + ladder.length) % ladder.length];
	}

	private onVerticalWheel(e: WheelEvent): void {
		const vs = this.vSwipe;
		window.clearTimeout(vs.timer);
		vs.timer = window.setTimeout(() => this.endVSwipe(), 150);
		if (vs.scrolling) return;
		if (!vs.active && this.canScrollVertically(e.target, e.deltaY)) {
			vs.scrolling = true;
			return;
		}
		e.preventDefault();
		if (vs.done) {
			const now = performance.now();
			const reversed = Math.sign(e.deltaY) !== vs.coast.dir && Math.abs(e.deltaY) >= 8;
			const freshSame = now - vs.coast.at >= 280 && Math.abs(e.deltaY) >= 24 && startsNewSwipe(vs.coast, e.deltaY, now);
			if (!reversed && !freshSame) {
				if (now - vs.coast.at >= 120) vs.coast.low = Math.min(vs.coast.low, Math.abs(e.deltaY));
				return;
			}
			vs.active = false;
			vs.done = false;
		}
		if (!vs.active) {
			this.land();
			vs.active = true;
			vs.dy = 0;
			this.trackEl.addClass("is-vswiping");
		}
		vs.dy = Math.max(-240, Math.min(240, vs.dy + e.deltaY));
		const dir = Math.sign(vs.dy) as 1 | -1 | 0;
		const target = dir ? this.adjacentMode(dir) : null;
		const scale = target ? 0.2 : 0.08;
		const cap = target ? 28 : 10;
		const offset = Math.max(-cap, Math.min(cap, -vs.dy * scale));
		this.trackEl.style.transform = `translateY(${offset}px)`;
		if (target && Math.abs(vs.dy) > 100) {
			vs.done = true;
			vs.coast = { dir: dir as 1 | -1, at: performance.now(), low: Math.abs(e.deltaY) };
			this.trackEl.removeClass("is-vswiping");
			this.trackEl.style.transform = "";
			this.flipMode(target, dir as 1 | -1);
		}
	}

	private endVSwipe(): void {
		const vs = this.vSwipe;
		vs.active = false;
		vs.done = false;
		vs.scrolling = false;
		vs.dy = 0;
		this.trackEl.removeClass("is-vswiping");
		this.trackEl.style.transform = "";
	}

	private onPullStart(e: TouchEvent): void {
		if (this.touching || e.touches.length !== 1) return;
		if (this.isScrolledDown(e.target)) return;
		const t = e.touches[0];
		this.pull = { active: true, locked: false, startX: t.clientX, startY: t.clientY, dy: 0 };
	}

	private onPullMove(e: TouchEvent): void {
		const p = this.pull;
		if (!p.active || this.touching || e.touches.length !== 1) {
			this.endPull();
			return;
		}
		const t = e.touches[0];
		const dx = t.clientX - p.startX;
		const dy = t.clientY - p.startY;
		if (!p.locked) {
			if (Math.hypot(dx, dy) < 10) return;
			if (dy > 0 && dy > Math.abs(dx) * 1.5) {
				p.locked = true;
				this.trackEl.addClass("is-vswiping");
			} else {
				p.active = false;
				return;
			}
		}
		e.preventDefault();
		p.dy = Math.max(0, dy);
		this.trackEl.style.transform = `translateY(${Math.min(32, p.dy * 0.35)}px)`;
	}

	private onPullEnd(): void {
		const trigger = this.pull.locked && this.pull.dy >= 72;
		this.endPull();
		if (trigger) {
			const ladder = this.modeLadder();
			const idx = ladder.indexOf(this.mode);
			const next = ladder[(idx - 1 + ladder.length) % ladder.length];
			this.flipMode(next, -1);
		}
	}

	private endPull(): void {
		this.pull.active = false;
		this.pull.locked = false;
		this.pull.dy = 0;
		this.trackEl.removeClass("is-vswiping");
		this.trackEl.style.transform = "";
	}

	/** Switch mode with a short directional slide. */
	private flipMode(next: Mode, dir: 1 | -1): void {
		this.setMode(next);
		const cls = dir < 0 ? "is-mode-down" : "is-mode-up";
		this.trackEl.removeClass("is-mode-down", "is-mode-up");
		// Force reflow so rapid consecutive switches replay the animation.
		void this.trackEl.offsetWidth;
		this.trackEl.addClass(cls);
		window.clearTimeout(this.modeAnimTimer);
		this.modeAnimTimer = window.setTimeout(() => this.trackEl.removeClass("is-mode-down", "is-mode-up"), 220);
	}

	private endSwipe(): void {
		const swipe = this.swipe;
		if (swipe.active && !swipe.done) this.slide(0);
		swipe.active = false;
		swipe.done = false;
		swipe.dx = 0;
		if (!this.slideRaf) this.trackEl.removeClass("is-swiping");
	}

	/**
	 * Once a scroll comes to rest on a neighbouring week, make it the current
	 * one: drop the week on the far side and build the next one along, so the
	 * strip never ends and only one week is rendered per step.
	 */
	private settle(): void {
		this.settleTimer = null;
		// Never let intermediate scrollend events settle while rAF is gliding.
		if (this.slideRaf) return;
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
			const pane = this.buildPage(this.shift(this.panes[1].start, 1));
			this.trackEl.append(pane.el);
			this.panes.push(pane);
		} else {
			this.dropPane(this.panes.pop() as Pane);
			const pane = this.buildPage(this.shift(this.panes[0].start, -1));
			this.trackEl.prepend(pane.el);
			this.panes.unshift(pane);
		}
		this.rendered.clear();
		this.panesChanged();
		const fresh = this.panes[index === 2 ? 2 : 0];
		for (const day of fresh.days) void this.reload(day);
	}

	/** End a glide at once on the week it was heading for, making that week the current one. */
	private land(): void {
		const width = this.trackEl.clientWidth;
		if (!width) return;
		this.cancelSlide();
		const x = this.trackEl.scrollLeft;
		if (this.heading === null && Math.abs(x - width) <= 1) return;
		this.trackEl.scrollLeft = (1 + (this.heading ?? Math.round(x / width) - 1)) * width;
		this.settle();
	}

	private panesChanged(): void {
		this.days = this.panes.flatMap((pane) => pane.days);
		this.page = this.panes[1].start;
		this.center();
		this.syncActiveEditors();
		if (this.mode === "year") {
			this.year = this.page.getFullYear();
			this.weekTitleEl.setText(String(this.year));
			return;
		}
		if (this.mode === "day") {
			this.day = startOfDay(this.page);
			this.start = weekStartOf(this.day, this.plugin.settings.weekStart);
			this.weekTitleEl.empty();
			this.weekTitleEl.appendText(`${weekdayName(this.day)}, ${shortDate(this.day)}`);
			this.weekTitleEl.createSpan({ cls: "pp-title-year", text: `, ${this.day.getFullYear()}` });
			void this.loadUnfinished();
			this.drawAllRadar();
			void this.plugin.fillRecurring(false);
			return;
		}
		this.start = this.page;
		this.drawBand(this.panes[1]);
		// Phones leave out the year when the week has only one, to fit the header.
		const label = weekRangeLabel(this.start);
		const single = /^(.*)(, \d{4})$/.exec(label);
		this.weekTitleEl.empty();
		if (single && label.match(/\d{4}/g)?.length === 1) {
			this.weekTitleEl.appendText(single[1]);
			this.weekTitleEl.createSpan({ cls: "pp-title-year", text: single[2] });
		} else this.weekTitleEl.setText(label);
		void this.plugin.fillRecurring(false);
	}

	/** Desktop uses one full Live Preview editor per card; mobile keeps per-line tap + hold-to-drag. */
	private isNoteMode(): boolean {
		return !Platform.isMobile && !this.containerEl.ownerDocument.body.classList.contains("is-mobile");
	}

	/** Mount full-card editors on the visible pane only, keeping offscreen neighbours lightweight. */
	private syncActiveEditors(): void {
		if (!this.isNoteMode()) return;
		for (const pane of [this.panes[0], this.panes[2]]) {
			if (!pane) continue;
			for (const day of pane.days) {
				if (day.note) {
					this.unmountNote(day);
					this.renderDay(day);
				}
			}
		}
		const active = this.panes[1];
		if (!active) return;
		for (const day of active.days) {
			if (!day.note) this.mountNote(day);
		}
	}

	private mountNote(day: Day): void {
		const { frontmatter, body } = splitFrontmatter(day.text);
		day.frontmatter = frontmatter;
		const host = day.body.createDiv({ cls: "pp-note-editor" });
		const ed = noteEditor(this.app, this, host, this.app.vault.getFileByPath(day.path), body, {
			change: (value) => {
				host.toggleClass("is-empty", value.trim() === "");
				day.text = joinFrontmatter(day.frontmatter, value);
				day.unsaved = true;
				if (day.quarter) this.drawScore(day);
				this.drawBand(day.pane);
				if (day.saveTimer !== null) window.clearTimeout(day.saveTimer);
				day.saveTimer = window.setTimeout(() => this.flushNote(day), 400);
			},
			focus: () => {
				host.addClass("is-focused");
				day.card.addClass("is-focused");
			},
			blur: (value) => {
				host.removeClass("is-focused");
				day.card.removeClass("is-focused");
				const trimmed = value.replace(/[ \t]*(?:\n[ \t]*)+$/, "");
				if (trimmed !== value) day.note?.setValue(trimmed);
				host.toggleClass("is-empty", trimmed.trim() === "");
				const next = joinFrontmatter(day.frontmatter, trimmed);
				if (day.unsaved || next !== day.text) {
					day.text = next;
					day.unsaved = true;
					this.flushNote(day);
				}
			},
			escape: () => {
				this.flushNote(day);
			},
		});
		if (!ed) {
			host.remove();
			return;
		}
		day.comp?.unload();
		day.comp = null;
		day.list.empty();
		day.note = ed;
		day.card.addClass("has-note-editor");
		host.toggleClass("is-empty", body.trim() === "");
	}

	private unmountNote(day: Day): void {
		this.flushNote(day);
		if (day.note) {
			day.note.destroy();
			day.note = null;
		}
		day.body.querySelector(".pp-note-editor")?.remove();
		day.card.removeClass("has-note-editor", "is-focused");
	}

	private flushNote(day: Day): void {
		if (day.saveTimer !== null) {
			window.clearTimeout(day.saveTimer);
			day.saveTimer = null;
		}
		if (!day.unsaved) return;
		day.unsaved = false;
		const nextText = day.text;
		const hadFile = this.app.vault.getFileByPath(day.path) !== null;
		if (!nextText.trim() && !hadFile) return;
		day.queue = day.queue
			.then(() =>
				day.edit(() => nextText).then(() => {
					if (!hadFile) day.note?.setFile(this.app.vault.getFileByPath(day.path));
					if (day.dirty) {
						day.dirty = false;
						void this.reload(day);
					}
				}),
			)
			.catch((e) => {
				console.error("Paper Planner: write failed", e);
				new Notice("Paper Planner: could not save the change.");
			});
	}

	/** Show the current week, the middle of the strip. */
	private center(): void {
		this.trackEl.scrollLeft = this.trackEl.clientWidth;
	}

	/**
	 * Keep the year's height and bottom safe-area inset steady when a phone's
	 * keyboard shrinks the view: quarters stay the same size and the page
	 * scrolls instead of squeezing them. Resets on rotation or desktop.
	 */
	private syncMetrics(): void {
		const body = this.containerEl.ownerDocument.body;
		const mobile = Platform.isMobile || body.classList.contains("is-mobile");
		if (!mobile) {
			this.resting = { width: 0, height: 0, inset: -1 };
			this.contentEl.style.removeProperty("--pp-year-height");
			this.contentEl.style.removeProperty("--pp-bottom-inset");
			return;
		}
		const w = this.trackEl.clientWidth;
		const h = this.trackEl.clientHeight;
		if (!w || !h) return;
		if (w !== this.resting.width) {
			this.resting.width = w;
			this.resting.height = h;
		} else if (h > this.resting.height) {
			this.resting.height = h;
		}
		this.contentEl.style.setProperty("--pp-year-height", `${this.resting.height}px`);
		// Obsidian on Android points --safe-area-inset-bottom at the keyboard (~300px)
		// while it is open; a real screen inset is never over 64px.
		const rawInset = parseFloat(getComputedStyle(this.contentEl).scrollMarginBottom) || 0;
		if (rawInset <= 64 && !body.classList.contains("keyboard-animating")) {
			this.resting.inset = rawInset;
		}
		if (this.resting.inset >= 0) {
			this.contentEl.style.setProperty("--pp-bottom-inset", `${this.resting.inset}px`);
		}
	}

	/** Keep the editing line comfortably visible vertically, without touching horizontal scroll. */
	private revealEditing(): void {
		const row = this.trackEl.querySelector<HTMLElement>(".pp-entry.is-editing");
		if (!row) return;
		const pad = 24;
		const body = row.closest<HTMLElement>(".pp-body");
		if (body && body.scrollHeight > body.clientHeight + 1) scrollChildIntoView(body, row, pad);
		const page = row.closest<HTMLElement>(".pp-page.is-year, .pp-grid");
		if (!page || page.scrollHeight <= page.clientHeight + 1) return;
		const card = row.closest<HTMLElement>(".pp-quarter");
		if (card && page.classList.contains("is-year") && card.offsetHeight + 16 <= page.clientHeight) {
			const padTop = card.parentElement ? parseFloat(getComputedStyle(card.parentElement).paddingTop) || 0 : 0;
			const cRect = card.getBoundingClientRect();
			const pRect = page.getBoundingClientRect();
			if (cRect.top < pRect.top + padTop - 1 || cRect.bottom > pRect.bottom) {
				page.scrollTop = Math.max(0, page.scrollTop + (cRect.top - pRect.top) - padTop);
			}
			return;
		}
		scrollChildIntoView(page, row, pad);
	}

	/** Save the entry or note card being edited, if any. */
	private finishActive(): void {
		this.active?.finish();
		for (const day of this.days) {
			if (day.unsaved) this.flushNote(day);
		}
	}

	/**
	 * Save the open entry, then run `action` on `entry` as it is now: saving
	 * redraws its day and can shift line numbers, so the entry is found again
	 * by its text, nearest its old line.
	 */
	private afterSave(day: Day, entry: Entry, action: (entry: Entry, row: HTMLElement) => void): void {
		if (!this.active) {
			if (day.unsaved) this.flushNote(day);
			const row = day.list.querySelector<HTMLElement>(`[data-line="${entry.line}"]`);
			if (row || day.note) action(entry, row ?? day.list);
			return;
		}
		this.finishActive();
		let found: Entry | null = null;
		for (const e of parseEntries(day.text)) {
			if (e.raw === entry.raw && (!found || Math.abs(e.line - entry.line) < Math.abs(found.line - entry.line))) found = e;
		}
		const row = found && day.list.querySelector<HTMLElement>(`[data-line="${found.line}"]`);
		if (found && (row || day.note)) action(found, row ?? day.list);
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
		const grid = this.panes[1]?.grid;
		const card = grid?.querySelector<HTMLElement>(".pp-day.is-today");
		if (!grid || !card || getComputedStyle(grid).gridTemplateColumns.split(" ").length > 1) return;
		grid.scrollTop = card.offsetTop - parseFloat(getComputedStyle(grid).paddingTop);
	}

	private dropPane(pane: Pane): void {
		for (const day of pane.days) {
			this.unmountNote(day);
			day.comp?.unload();
			if (day.timer !== null) window.clearTimeout(day.timer);
		}
		pane.el.remove();
	}

	private buildDay(pane: Pane, parent: HTMLElement, date: Date, todayIso: string, nextDays: number): Day {
		const iso = isoDate(date);
		const { card, body, list, filler } = this.buildCard(parent, weekdayName(date), shortDate(date), iso === todayIso);
		const later = addDays(date, nextDays);
		const day: Day = {
			date,
			iso,
			label: weekdayName(date),
			path: dailyPath(this.app, date),
			edit: (edit) => editDailyNote(this.app, date, edit),
			next: {
				title: nextDays === 1 ? "Move to tomorrow" : "Move to next week",
				edit: (edit) => editDailyNote(this.app, later, edit),
				done: `Moved to ${weekdayName(later)}, ${shortDate(later)}`,
			},
			pane,
			quarter: null,
			text: "",
			frontmatter: "",
			loaded: false,
			card,
			body,
			list,
			comp: null,
			note: null,
			saveTimer: null,
			unsaved: false,
			editing: false,
			dirty: false,
			timer: null,
			queue: Promise.resolve(),
		};
		filler.addEventListener("click", () => {
			this.finishActive();
			this.startNew(day, null);
		});
		this.wireNoteBodyClick(day, body);
		this.wireDrops(day, body);
		return day;
	}

	/** Build a week's cards; their entries arrive with `reload`. */
	private buildPane(start: Date): Pane {
		const page = createDiv({ cls: "pp-page" });
		const grid = page.createDiv({ cls: "pp-grid" });
		const row = grid.createDiv({ cls: "pp-weekrow" });
		row.toggle(this.plugin.settings.quarters);
		const todayIso = isoDate(new Date());
		const pane: Pane = {
			kind: "week",
			start,
			el: page,
			grid,
			row,
			quarter: weekInQuarter(start, this.plugin.settings.weekStart).quarter,
			goals: "",
			typing: false,
			days: [],
		};
		let stack: HTMLElement | null = null;
		pane.days = weekDays(start).map((date, i) => {
			let parent: HTMLElement = grid;
			if (i >= 5) {
				stack ??= grid.createDiv({ cls: "pp-stack" });
				parent = stack;
			}
			return this.buildDay(pane, parent, date, todayIso, 7);
		});
		void this.loadGoals(pane);
		return pane;
	}

	/** Read the week's quarter note, for its goals. */
	private async loadGoals(pane: Pane): Promise<void> {
		const file = this.app.vault.getFileByPath(this.quarterNote(pane.quarter));
		const text = file ? await this.app.vault.cachedRead(file) : "";
		if (!this.panes.includes(pane)) return;
		pane.goals = text;
		this.drawBand(pane);
	}

	/**
	 * The week's place in its quarter and its focus: in the header for the
	 * week on screen, and atop each week's days, shown on narrow screens.
	 */
	private drawBand(pane: Pane): void {
		if (pane.kind !== "week" || pane.typing || !this.plugin.settings.quarters) return;
		this.fillWeek(pane.row, pane);
		if (pane === this.panes[1]) this.fillWeek(this.infoEl, pane);
	}

	/**
	 * "Q4 Week 12 of 14 2/5", which opens the quarter's goals, and the week's
	 * focus: its tasks tagged #focus, which can be ticked and added to here.
	 */
	private fillWeek(el: HTMLElement, pane: Pane): void {
		el.empty();
		const { quarter, week, weeks } = weekInQuarter(pane.start, this.plugin.settings.weekStart);
		const chip = el.createEl("button", { cls: "pp-week-chip", attr: { "aria-label": `Q${quarter.q} goals` } });
		chip.createSpan({ cls: "pp-week-q", text: `Q${quarter.q}` });
		chip.createSpan({ cls: "pp-week-n", text: week > 12 ? `Week ${week} of ${weeks}, review` : `Week ${week} of ${weeks}` });
		const { done, total } = goalProgress(pane.goals);
		if (total) chip.createSpan({ cls: "pp-week-goals", text: `${done}/${total}` });
		// When the focus does not fit beside it, the chip counts it instead.
		const focused = pane.days.flatMap((day) => focusTasks(day.text));
		if (focused.length) {
			const count = chip.createSpan({ cls: "pp-focus-count" });
			setIcon(count.createSpan({ cls: "pp-focus-mark" }), "crosshair");
			count.createSpan({ text: `${focused.filter((t) => t.checked).length}/${focused.length}` });
		}
		setIcon(chip.createSpan({ cls: "pp-week-chevron" }), "chevron-down");
		chip.addEventListener("click", (e) => this.goalsMenu(pane, e));

		const focus = el.createDiv({ cls: "pp-focus" });
		const mark = focus.createSpan({ cls: "pp-focus-mark", attr: { "aria-label": "This week's focus" } });
		setIcon(mark, "crosshair");
		let count = 0;
		for (const day of pane.days) {
			for (const task of focusTasks(day.text)) {
				count++;
				const item = focus.createEl("label", { cls: "pp-focus-item" });
				const box = item.createEl("input", { cls: "task-list-item-checkbox", type: "checkbox" });
				box.checked = task.checked;
				if (task.checked) item.addClass("is-done");
				box.addEventListener("click", (e) => {
					e.preventDefault();
					this.afterSave(day, { line: task.line, raw: task.raw }, (found) => {
						this.write(day, toggleTask(found.line, found.raw));
						this.renderDay(day);
					});
				});
				const kind = classify(task.raw);
				item.createSpan({ cls: "pp-focus-text", text: plainText(kind.kind === "task" ? kind.text : task.raw) });
			}
		}
		const add = focus.createEl("button", {
			cls: "pp-focus-add",
			attr: { "aria-label": "Add this week's focus: a task on its first day, tagged #focus" },
		});
		// The mark leads the focus; with none yet, the button says what it is for.
		mark.toggle(count > 0);
		setIcon(add.createSpan({ cls: "pp-focus-add-icon" }), count ? "plus" : "crosshair");
		if (!count) add.createSpan({ text: "Set this week's focus" });
		add.addEventListener("click", () => this.typeFocus(pane, el));
		if (el === this.infoEl) this.fitInfo();
	}

	/** In the header, a focus cut short becomes a count on the chip; its menu lists it. */
	private fitInfo(): void {
		const el = this.infoEl;
		el.removeClass("is-tight");
		const cut = Array.from(el.querySelectorAll<HTMLElement>(".pp-focus-text")).some((t) => t.scrollWidth > t.clientWidth + 1);
		const add = el.querySelector<HTMLElement>(".pp-focus-add");
		const hidden = add !== null && add.getBoundingClientRect().right > el.getBoundingClientRect().right + 1;
		el.toggleClass("is-tight", cut || hidden);
	}

	/** The quarter's goals, to tick off, and the way to the year. A sheet on phones. */
	private goalsMenu(pane: Pane, e: MouseEvent): void {
		this.finishActive();
		const quarter = pane.quarter;
		const showYear = () => this.setMode("year", { year: quarter.year });
		const menu = new Menu();
		let any = false;
		for (const entry of displayOrder(parseEntries(pane.goals), true)) {
			const kind = classify(entry.raw);
			if (kind.kind === "image") continue;
			any = true;
			menu.addItem((item) => {
				item.setTitle(plainText(kind.text));
				if (kind.kind !== "task") return item.onClick(showYear);
				item.setIcon(kind.checked ? "circle-check" : "circle").onClick(() => void this.toggleGoal(pane, entry));
			});
		}
		if (!any) menu.addItem((item) => item.setTitle(`Set goals for Q${quarter.q}`).setIcon("target").onClick(showYear));
		menu.addSeparator();
		// The week's focus too, for when the header has no room to show it.
		for (const day of pane.days) {
			for (const task of focusTasks(day.text)) {
				const kind = classify(task.raw);
				menu.addItem((item) =>
					item
						.setTitle(plainText(kind.kind === "task" ? kind.text : task.raw))
						.setIcon(task.checked ? "square-check" : "square")
						.onClick(() => {
							this.afterSave(day, { line: task.line, raw: task.raw }, (found) => {
								this.write(day, toggleTask(found.line, found.raw));
								this.renderDay(day);
							});
						}),
				);
			}
		}
		menu.addItem((item) =>
			item
				.setTitle("Add this week's focus")
				.setIcon("crosshair")
				.onClick(() => {
					const narrow = this.containerEl.hasClass("pp-narrow");
					const host = narrow || pane !== this.panes[1] ? pane.row : this.infoEl;
					this.typeFocus(pane, host);
				}),
		);
		menu.addSeparator();
		menu.addItem((item) => item.setTitle("Show the year").setIcon("layout-grid").onClick(showYear));
		menu.showAtMouseEvent(e);
	}

	private async toggleGoal(pane: Pane, entry: Entry): Promise<void> {
		try {
			const text = await editNote(this.app, this.quarterNote(pane.quarter), (t) => toggleTask(entry.line, entry.raw)(t).text, async () => "");
			if (this.panes.includes(pane)) {
				pane.goals = text;
				this.drawBand(pane);
			}
		} catch (err) {
			console.error("Paper Planner: goal toggle failed", err);
			new Notice("Paper Planner: could not save the change.");
		}
	}

	/** Type a focus task in place of `host`'s add button; it goes to the week's first day, tagged #focus. */
	private typeFocus(pane: Pane, host: HTMLElement): void {
		this.finishActive();
		host.removeClass("is-tight");
		const button = host.querySelector<HTMLElement>(".pp-focus-add");
		if (!button) return;
		pane.typing = true;
		host.addClass("is-typing");
		const input = createEl("input", {
			cls: "pp-focus-input",
			type: "text",
			attr: { placeholder: "What moves a goal forward this week?", enterkeyhint: "done" },
		});
		button.replaceWith(input);
		input.focus();
		let done = false;
		const finish = (save: boolean) => {
			if (done) return;
			done = true;
			pane.typing = false;
			host.removeClass("is-typing");
			const value = input.value.replace(/\s+/g, " ").trim();
			const day = pane.days[0];
			if (save && value && !day.editing && this.panes.includes(pane)) {
				const raw = `- [ ] ${value}`;
				this.write(day, insertLine(null, null, isFocus(raw) ? raw : `${raw} #focus`));
				this.renderDay(day);
			} else this.drawBand(pane);
		};
		input.addEventListener("keydown", (e) => {
			if (e.isComposing) return;
			e.stopPropagation();
			if (e.key === "Enter") finish(true);
			else if (e.key === "Escape") finish(false);
		});
		input.addEventListener("blur", () => finish(true));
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
		if (day.editing || day.unsaved) {
			day.dirty = true;
			return;
		}
		await day.queue;
		const file = this.app.vault.getFileByPath(day.path);
		const text = file ? await this.app.vault.cachedRead(file) : "";
		if (!this.days.includes(day) || day.editing || day.unsaved) return;
		const firstLoad = !day.loaded;
		day.loaded = true;
		day.note?.setFile(file);
		if (text === day.text && (day.comp || day.note) && !firstLoad) return;
		day.text = text;
		this.renderDay(day, firstLoad);
	}

	private renderDay(day: Day, clearHistory = false): void {
		if (day.note) {
			const { frontmatter, body } = splitFrontmatter(day.text);
			day.frontmatter = frontmatter;
			day.note.setValue(body, clearHistory);
			day.body.querySelector(".pp-note-editor")?.toggleClass("is-empty", body.trim() === "");
			if (day.quarter) this.drawScore(day);
			this.drawBand(day.pane);
			return;
		}
		day.comp?.unload();
		const comp = new Component();
		comp.load();
		day.comp = comp;
		day.list.empty();
		for (const entry of displayOrder(parseEntries(day.text), this.plugin.settings.doneLast))
			this.renderEntry(day, entry, day.list.createDiv(), comp);
		if (day.quarter) this.drawScore(day);
		this.drawBand(day.pane);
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
			const payload: DragPayload = { iso: day.iso, path: day.path, line: entry.line, raw: entry.raw };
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
		return this.writeTracked(day, edit).line;
	}

	private writeTracked(day: Day, edit: Edit): { line: number; saved: Promise<boolean> } {
		const local = edit(day.text);
		day.text = local.text;
		const saved = day.queue
			.then(() => day.edit((text) => edit(text).text).then(() => true))
			.catch((e) => {
				console.error("Paper Planner: write failed", e);
				new Notice("Paper Planner: could not save the change.");
				return false;
			});
		day.queue = saved;
		return { line: local.line, saved };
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
			// A quarter's lines are goals: each a task, so it can be ticked off.
			if (day.quarter && classify(value).kind === "text") value = `- [ ] ${value.trim()}`;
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
			const prevRow = row.previousElementSibling as HTMLElement | null;
			const prevLine = prevRow?.dataset.line;
			const prevRaw = prevLine !== undefined ? parseEntries(day.text).find((e) => e.line === Number(prevLine))?.raw : undefined;
			const line = commit(value, reason);
			day.editing = false;
			this.renderDay(day);
			if (reason === "enter" && line >= 0) {
				const entry = parseEntries(day.text).find((e) => e.line === line) ?? null;
				this.startNew(day, entry);
			} else if (reason === "backspace" && prevLine !== undefined && prevRaw !== undefined) {
				const targetLine = Number(prevLine);
				let found: Entry | null = null;
				for (const e of parseEntries(day.text)) {
					if (e.raw === prevRaw && (!found || Math.abs(e.line - targetLine) < Math.abs(found.line - targetLine))) found = e;
				}
				const target = found && day.list.querySelector<HTMLElement>(`[data-line="${found.line}"]`);
				if (found && target) this.startEdit(day, found, target);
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
			this.revealEditing();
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
		this.revealEditing();
	}

	/** Clicking empty paper below the last line starts a new line at the bottom of the card. */
	private wireNoteBodyClick(day: Day, body: HTMLElement): void {
		let downX = 0;
		let downY = 0;
		body.addEventListener("mousedown", (e) => {
			downX = e.clientX;
			downY = e.clientY;
		});
		body.addEventListener("click", (e) => {
			if (!day.note || e.button !== 0) return;
			if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return;
			if ((e.target as HTMLElement | null)?.closest("a, input, button, img")) return;
			if (!day.note.cm.state.selection.main.empty) return;
			const lines = day.note.cm.contentDOM.querySelectorAll<HTMLElement>(".cm-line");
			const last = lines[lines.length - 1];
			if (!last || e.clientY > last.getBoundingClientRect().bottom) {
				day.note.focusBottom();
				return;
			}
			if (!(e.target as HTMLElement | null)?.closest(".cm-editor")) day.note.focusEnd();
		});
	}

	private wireDrops(day: Day, body: HTMLElement): void {
		body.addEventListener("paste", (e) => {
			if (day.note && (e.target as HTMLElement | null)?.closest(".pp-note-editor")) return;
			const files = imageFiles(e.clipboardData);
			if (files.length === 0) return;
			e.preventDefault();
			void this.addImages(day, files);
		});
		body.addEventListener("dragover", (e) => {
			const types = e.dataTransfer?.types ?? [];
			if (types.includes(ENTRY_MIME) || (!day.note && types.includes("Files"))) {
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
			if (day.note && (e.target as HTMLElement | null)?.closest(".cm-editor")) return;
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
				if (e.touches.length !== 1 || day.editing || (e.target as HTMLElement).closest("input, a, .pp-editor")) return;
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
				if (!t) return;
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
			else if (target && target !== day) this.moveEntry({ iso: day.iso, path: day.path, line: entry.line, raw: entry.raw }, target);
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
		const scroller = row.closest<HTMLElement>(".pp-grid, .pp-page.is-year");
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
			this.dragAt(x);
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
				this.dragAt(null);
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
		for (const target of day.pane.days) {
			if (target === day) continue;
			menu.addItem((i) =>
				i
					.setTitle(`Move to ${target.label}`)
					.setIcon("arrow-right")
					.onClick(() => this.moveEntry({ iso: day.iso, path: day.path, line: entry.line, raw: entry.raw }, target)),
			);
		}
		const next = day.next;
		if (next) menu.addItem((i) => i.setTitle(next.title).setIcon("calendar-plus").onClick(() => void this.moveToNext(day, entry)));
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

	/** Move an entry to the same weekday next week, or to next year's Q1: a card outside the view. */
	private async moveToNext(day: Day, entry: Entry): Promise<void> {
		const next = day.next;
		if (day.editing || !next) return;
		try {
			await next.edit((text) => mergeEntries(text, [entry.raw]));
		} catch (e) {
			console.error("Paper Planner: move failed", e);
			new Notice("Paper Planner: could not move the entry.");
			return;
		}
		this.write(day, deleteLine(entry.line, entry.raw));
		this.renderDay(day);
		new Notice(next.done);
	}

	/**
	 * Move an entry to `to`. Its own card may have left the strip while it was
	 * carried pages away: its note is then edited directly. The entry is added
	 * before it is taken away, so a failure leaves a copy rather than nothing.
	 */
	private moveEntry(from: DragPayload, to: Day): void {
		if (from.iso === to.iso || to.editing) return;
		const source = this.days.find((d) => d.iso === from.iso);
		if (source?.editing) return;
		// A day that already has the entry (say, from a recurring rule) keeps just one.
		const { saved } = this.writeTracked(to, (text) => ({ text: mergeEntries(text, [from.raw]), line: -1 }));
		this.renderDay(to);
		if (source) {
			this.write(source, deleteLine(from.line, from.raw));
			this.renderDay(source);
			return;
		}
		const note = this.app.vault.getFileByPath(from.path);
		if (!note) return;
		void saved.then((ok) => {
			if (!ok) return;
			return this.app.vault
				.process(note, (text) => deleteLine(from.line, from.raw)(text).text)
				.catch((e) => {
					console.error("Paper Planner: move failed", e);
					new Notice("Paper Planner: the entry was copied but could not be removed from its old place.");
				});
		});
	}

	/**
	 * A dragged entry at `x` (null once dropped): resting it at the strip's
	 * left or right edge turns to the previous or next page, and on again while
	 * it stays there, so it can be carried to any week or year.
	 */
	private dragAt(x: number | null): void {
		const box = this.trackEl?.getBoundingClientRect();
		const edge = box ? Math.min(48, box.width * 0.08) : 0;
		const dir = x === null || !box ? 0 : x < box.left + edge ? -1 : x > box.right - edge ? 1 : 0;
		if (dir === this.flip.dir) return;
		window.clearTimeout(this.flip.timer);
		this.flip.dir = dir;
		this.edgeEls[0]?.toggleClass("is-active", dir === -1);
		this.edgeEls[1]?.toggleClass("is-active", dir === 1);
		if (!dir) return;
		this.flip.timer = window.setTimeout(() => {
			// Turn, then wait to be asked again: still at the edge, it turns on.
			this.flip.dir = 0;
			for (const el of this.edgeEls) el.removeClass("is-active");
			this.land();
			this.slide(dir as 1 | -1);
		}, 600);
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

function scrollChildIntoView(scroller: HTMLElement, child: HTMLElement, pad: number): void {
	const s = scroller.getBoundingClientRect();
	const c = child.getBoundingClientRect();
	const top = c.top - s.top;
	const bottom = c.bottom - s.top;
	if (top < pad) scroller.scrollTop += top - pad;
	else if (bottom > s.height - pad) scroller.scrollTop += bottom - (s.height - pad);
}

function imageFiles(data: DataTransfer | null): File[] {
	return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}
