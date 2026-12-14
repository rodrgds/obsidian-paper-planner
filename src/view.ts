import {
	Component,
	ItemView,
	Keymap,
	MarkdownRenderer,
	Notice,
	type TAbstractFile,
	TFile,
	type WorkspaceLeaf,
	setIcon,
} from "obsidian";
import { dailyPath, editDailyNote } from "./dailyNotes";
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
import type WeeklyPlannerPlugin from "./main";
import { addDays, isoDate, shortDate, startOfDay, weekDays, weekRangeLabel, weekStartOf, weekdayName } from "./week";

export const VIEW_TYPE = "weekly-planner";
const ENTRY_MIME = "application/x-weekly-planner-entry";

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

interface DragPayload {
	iso: string;
	line: number;
	raw: string;
}

export class WeeklyPlannerView extends ItemView {
	private start: Date;
	private days: Day[] = [];
	private weekTitleEl!: HTMLElement;
	private gridEl!: HTMLElement;
	private headerControls: HTMLElement | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: WeeklyPlannerPlugin,
	) {
		super(leaf);
		this.start = weekStartOf(new Date(), plugin.settings.weekStart);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Weekly planner";
	}

	getIcon(): string {
		return "calendar-days";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("weekly-planner");
		root.tabIndex = -1;

		// Week controls sit in the view's own header row, in place of its
		// title, so the grid gets the vertical space.
		this.containerEl.addClass("wp-view");
		this.headerControls?.remove();
		const header = (this.containerEl.querySelector<HTMLElement>(".view-header-title-container") ?? root).createDiv({ cls: "wp-header" });
		this.headerControls = header;
		const prev = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Previous week" } });
		setIcon(prev, "chevron-left");
		this.weekTitleEl = header.createDiv({ cls: "wp-title" });
		const next = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Next week" } });
		setIcon(next, "chevron-right");
		const today = header.createEl("button", { cls: "wp-today", text: "Today" });
		this.gridEl = root.createDiv({ cls: "wp-grid" });

		this.registerDomEvent(prev, "click", () => this.shift(-7));
		this.registerDomEvent(next, "click", () => this.shift(7));
		this.registerDomEvent(today, "click", () => this.goTo(new Date()));
		this.registerDomEvent(root, "keydown", (e) => {
			if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.shiftKey) return;
			if (e.key === "ArrowLeft") this.shift(-7);
			else if (e.key === "ArrowRight") this.shift(7);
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
	}

	async onClose(): Promise<void> {
		this.clearDays();
		this.contentEl.empty();
		this.headerControls?.remove();
		this.headerControls = null;
	}

	/** Re-apply settings: image height and week start. */
	applySettings(): void {
		this.contentEl.style.setProperty("--wp-image-lines", String(this.plugin.settings.imageLines));
		this.goTo(this.start);
	}

	private shift(days: number): void {
		this.goTo(addDays(this.start, days));
	}

	private goTo(date: Date): void {
		this.start = weekStartOf(startOfDay(date), this.plugin.settings.weekStart);
		void this.renderWeek();
		void this.plugin.fillRecurring(false);
	}

	private clearDays(): void {
		for (const day of this.days) {
			day.comp?.unload();
			if (day.timer !== null) window.clearTimeout(day.timer);
		}
		this.days = [];
	}

	private async renderWeek(): Promise<void> {
		this.clearDays();
		this.gridEl.empty();
		this.weekTitleEl.setText(weekRangeLabel(this.start));
		const todayIso = isoDate(new Date());
		const dates = weekDays(this.start);
		let stack: HTMLElement | null = null;
		this.days = dates.map((date, i) => {
			let parent = this.gridEl;
			if (i >= 5) {
				stack ??= this.gridEl.createDiv({ cls: "wp-stack" });
				parent = stack;
			}
			const iso = isoDate(date);
			const card = parent.createDiv({ cls: "wp-day" });
			if (iso === todayIso) card.addClass("is-today");
			const head = card.createDiv({ cls: "wp-day-header" });
			head.createSpan({ cls: "wp-day-name", text: weekdayName(date) });
			head.createSpan({ cls: "wp-day-date", text: shortDate(date) });
			const body = card.createDiv({ cls: "wp-body" });
			const list = body.createDiv({ cls: "wp-list" });
			const filler = body.createDiv({ cls: "wp-filler" });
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
			filler.addEventListener("click", () => this.startNew(day, null));
			this.wireDrops(day, body);
			return day;
		});
		const days = this.days;
		await Promise.all(days.map((day) => this.reload(day)));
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
		row.className = "wp-entry";
		row.dataset.line = String(entry.line);
		row.draggable = true;
		row.ondragstart = (e) => {
			const payload: DragPayload = { iso: day.iso, line: entry.line, raw: entry.raw };
			e.dataTransfer?.setData(ENTRY_MIME, JSON.stringify(payload));
			e.dataTransfer?.setData("text/plain", entry.raw);
		};
		const kind = classify(entry.raw);
		row.onclick = (e) => {
			const target = e.target as HTMLElement;
			if (target.closest("a, input, img, .wp-editor")) return;
			this.startEdit(day, entry, row);
		};

		if (kind.kind === "image") {
			row.addClass("wp-image");
			let src = kind.target;
			let file: TFile | null = null;
			if (kind.embed) {
				file = this.app.metadataCache.getFirstLinkpathDest(kind.target, day.path);
				if (!file) {
					row.createSpan({ cls: "wp-missing", text: entry.raw });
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
			row.addClass("wp-task");
			if (kind.checked) row.addClass("is-checked");
			const box = row.createEl("input", { cls: "task-list-item-checkbox", type: "checkbox" });
			box.checked = kind.checked;
			box.onclick = (e) => {
				e.stopPropagation();
				this.write(day, toggleTask(entry.line, entry.raw));
				this.renderDay(day);
			};
		} else if (kind.kind === "list") {
			row.createSpan({ cls: "wp-bullet", text: "•" });
		}
		const textEl = row.createDiv({ cls: "wp-text" });
		void MarkdownRenderer.render(this.app, kind.text, textEl, day.path, comp);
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
				console.error("Weekly Planner: write failed", e);
				new Notice("Weekly Planner: could not save the change.");
			});
		return local.line;
	}

	private startEdit(day: Day, entry: Entry, row: HTMLElement): void {
		row.empty();
		row.draggable = false;
		this.openEditor(day, row, entry.raw, (value, reason) => {
			if (reason === "cancel" || value === entry.raw) return entry.line;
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
		this.openEditor(day, row, "", (value) => {
			if (value.trim() === "") return -1;
			return this.write(day, insertLine(after?.line ?? null, after?.raw ?? null, value));
		});
	}

	private openEditor(
		day: Day,
		row: HTMLElement,
		initial: string,
		commit: (value: string, reason: "save" | "enter" | "cancel" | "backspace") => number,
	): void {
		day.editing = true;
		row.className = "wp-entry is-editing";
		const input = row.createEl("input", { cls: "wp-editor", type: "text", value: initial });
		let done = false;

		const finish = (reason: "save" | "enter" | "cancel" | "backspace") => {
			if (done) return;
			done = true;
			const value = expandShortcuts(input.value.trimEnd());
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

		input.addEventListener("input", () => {
			const expanded = expandShortcuts(input.value);
			if (expanded !== input.value) {
				input.value = expanded;
				input.setSelectionRange(expanded.length, expanded.length);
			}
		});
		input.addEventListener("keydown", (e) => {
			if (e.isComposing) return;
			if (e.key === "Enter") {
				e.preventDefault();
				finish("enter");
			} else if (e.key === "Escape") {
				e.preventDefault();
				finish("cancel");
			} else if (e.key === "Backspace" && input.value === "") {
				e.preventDefault();
				finish("backspace");
			}
			e.stopPropagation();
		});
		input.addEventListener("blur", () => finish("save"));
		input.focus();
		input.setSelectionRange(initial.length, initial.length);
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

	private moveEntry(from: DragPayload, to: Day): void {
		if (from.iso === to.iso) return;
		const source = this.days.find((d) => d.iso === from.iso);
		if (!source || source.editing || to.editing) return;
		this.write(to, insertLine(null, null, from.raw));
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
				console.error("Weekly Planner: image save failed", e);
				new Notice("Weekly Planner: could not save the image.");
			}
		}
		if (!day.editing) this.renderDay(day);
	}
}

function imageFiles(data: DataTransfer | null): File[] {
	return Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
}
