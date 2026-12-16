import { debounce, type Events, Notice, Platform, Plugin, setIcon, type TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { dailyPath, editDailyNote } from "./dailyNotes";
import { recurringHighlight } from "./highlight";
import { mergeEntries, parseRecurring, planFill, removeEntries } from "./recurring";
import { DEFAULT_SETTINGS, type PlannerSettings, PlannerSettingTab } from "./settings";
import { VIEW_TYPE, PaperPlannerView } from "./view";
import { isoDate, parseIsoDate, startOfDay } from "./week";

interface PluginData {
	settings: PlannerSettings;
	/** ISO date of the last recurring fill. */
	lastRun: string;
	/** Last ISO date filled, per recurring rule line. */
	filled: Record<string, string>;
}

export default class PaperPlannerPlugin extends Plugin {
	settings: PlannerSettings = { ...DEFAULT_SETTINGS };
	private lastRun = "";
	private filled: Record<string, string> = {};
	private running = false;
	/** Guard while replacing an empty workspace with the default planner view. */
	private fillingEmpty = false;
	/** Guard while collapsing a duplicate planner tab back into the existing one. */
	private deduping = false;
	/** Set during plugin unload so workspace teardown detaches normally. */
	private unloading = false;
	/** The single open Paper Planner leaf, so opening it again focuses this one. */
	private primaryLeaf: WorkspaceLeaf | null = null;
	/** When the recurring note was last typed in on this device. */
	private editedAt = 0;

	async onload(): Promise<void> {
		await this.readData();
		document.body.classList.toggle("pp-default-home", this.settings.defaultWhenEmpty);
		this.patchLastLeafDetach();

		this.registerView(VIEW_TYPE, (leaf) => new PaperPlannerView(leaf, this));
		// Opening a .planner file shows the planner, so it can be pinned like a
		// note: a shortcut in Notebook Navigator, a bookmark, a link.
		this.registerExtensions(["planner"], VIEW_TYPE);
		this.addRibbonIcon("calendar-days", "Open Paper Planner", () => void this.activateView());
		this.addCommand({
			id: "open",
			name: "Open planner",
			hotkeys: [{ modifiers: ["Mod"], key: "j" }],
			callback: () => void this.activateView(),
		});
		this.addSettingTab(new PlannerSettingTab(this.app, this));
		this.registerEditorExtension(recurringHighlight((path) => path === this.settings.recurringPath));

		// Fill again once typing in the recurring note has paused: Obsidian saves a
		// note as it is typed, and a half-written rule is not worth filling the
		// weeks with. Only on the device it is typed on: every synced device also
		// sees the note change, and if each filled in, they would each add the
		// entries before seeing the others' copies.
		const recurringChanged = debounce(() => void this.fillRecurring(true), 4000, true);
		const isRecurring = (path: string | undefined) => path === this.settings.recurringPath;
		this.app.workspace.onLayoutReady(() => {
			void this.fillRecurring(false);
			this.keepStylesCurrent();
			this.syncHomeState();
			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					queueMicrotask(() => this.syncHomeState());
				}),
			);
			this.registerEvent(
				this.app.workspace.on("active-leaf-change", () => {
					queueMicrotask(() => this.syncHomeState());
				}),
			);
			this.registerEvent(
				this.app.workspace.on("file-open", () => {
					queueMicrotask(() => this.syncHomeState());
				}),
			);
			this.registerEvent(
				this.app.workspace.on("editor-change", (_editor, info) => {
					if (!isRecurring(info.file?.path)) return;
					this.editedAt = Date.now();
					recurringChanged();
				}),
			);
			this.registerEvent(
				this.app.vault.on("modify", (file: TAbstractFile) => {
					if (isRecurring(file.path) && Date.now() - this.editedAt < 10_000) recurringChanged();
				}),
			);
		});
	}

	/**
	 * A sync (Self-hosted LiveSync among them) may reload the plugin when its
	 * code arrives and before its stylesheet does, leaving the old styles
	 * loaded. Load styles.css again whenever it differs from what is in use:
	 * for a while after loading, when it changes on disk, and when the planner
	 * is shown.
	 */
	private keepStylesCurrent(): void {
		const path = `${this.manifest.dir}/styles.css`;
		const refresh = debounce(() => void this.refreshStyles(path), 500, true);
		const until = Date.now() + 3 * 60_000;
		const timer = window.setInterval(() => {
			if (Date.now() > until) window.clearInterval(timer);
			else refresh();
		}, 15_000);
		this.registerInterval(timer);
		// "raw" reports any file the vault sees change, its config folder included.
		const vault: Events = this.app.vault;
		this.registerEvent(vault.on("raw", (changed) => changed === path && refresh()));
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf: WorkspaceLeaf | null) => {
				if (leaf?.view instanceof PaperPlannerView) refresh();
			}),
		);
		refresh();
	}

	private async refreshStyles(path: string): Promise<void> {
		const { adapter } = this.app.vault;
		if (!(await adapter.exists(path))) return;
		const text = await adapter.read(path);
		// Obsidian's own <style> for this plugin, which it removes on unload.
		const ours = [...document.head.querySelectorAll("style")].filter((el) =>
			el.textContent?.includes(".paper-planner .pp-track"),
		);
		if (ours.some((el) => el.textContent === text)) return;
		if (ours[0]) {
			ours[0].textContent = text;
			return;
		}
		const el = document.head.createEl("style", { text });
		this.register(() => el.detach());
	}

	onunload(): void {
		this.unloading = true;
		document.body.classList.remove("pp-default-home");
		for (const el of document.querySelectorAll(".workspace-tabs.pp-home-tabs")) {
			el.classList.remove("pp-home-tabs");
		}
		for (const el of document.querySelectorAll(".pp-empty-action")) {
			el.remove();
		}
	}

	/**
	 * Intercept closing the final root tab (Cmd/Ctrl+W, tab close button, or
	 * Close all tabs) so it transitions straight to Paper Planner without ever
	 * flashing Obsidian's empty view.
	 */
	private patchLastLeafDetach(): void {
		const proto = WorkspaceLeaf.prototype as unknown as { detach: (this: WorkspaceLeaf) => void };
		const original = proto.detach;
		const plugin = this;
		const wrapped = function (this: WorkspaceLeaf): void {
			if (plugin.interceptLastDetach(this)) return;
			return original.call(this);
		};
		proto.detach = wrapped;
		this.register(() => {
			if (proto.detach === wrapped) proto.detach = original;
		});
	}

	private interceptLastDetach(leaf: WorkspaceLeaf): boolean {
		if (this.unloading || !this.settings.defaultWhenEmpty || !this.app.workspace.layoutReady) return false;
		const rootLeaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((item) => {
			rootLeaves.push(item);
		});
		if (rootLeaves.length !== 1 || rootLeaves[0] !== leaf) return false;
		if (this.leafType(leaf) === VIEW_TYPE) {
			this.primaryLeaf = leaf;
			this.syncSoleTabClasses();
			return true;
		}
		if (this.fillingEmpty) return true;
		this.fillingEmpty = true;
		if (this.settings.hideSoleTab && !Platform.isMobile && !document.body.classList.contains("is-mobile")) {
			(leaf as unknown as { containerEl?: HTMLElement }).containerEl
				?.closest<HTMLElement>(".workspace-tabs")
				?.classList.add("pp-home-tabs");
		}
		void leaf
			.setViewState({ type: VIEW_TYPE, active: true })
			.finally(() => {
				this.fillingEmpty = false;
				this.primaryLeaf = leaf;
				this.syncSoleTabClasses();
			});
		return true;
	}

	/**
	 * When all root tabs are closed (leaving only Obsidian's empty page), open
	 * Paper Planner in place. Also hide the tab bar whenever Paper Planner is
	 * the sole leaf in a desktop root tab group so it feels like a home screen.
	 */
	private leafType(leaf: WorkspaceLeaf): string {
		return leaf.getViewState().type || leaf.view.getViewType();
	}

	private plannerLeaves(): WorkspaceLeaf[] {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (this.leafType(leaf) === VIEW_TYPE) leaves.push(leaf);
		});
		return leaves;
	}

	private async dedupePlannerLeaves(): Promise<boolean> {
		const leaves = this.plannerLeaves();
		if (leaves.length <= 1) {
			this.primaryLeaf = leaves[0] ?? null;
			return false;
		}
		if (this.deduping) return true;
		this.deduping = true;
		try {
			const existing = this.primaryLeaf && leaves.includes(this.primaryLeaf) ? this.primaryLeaf : leaves[0];
			this.primaryLeaf = existing;
			for (const dup of leaves) {
				if (dup === existing) continue;
				const history = (
					dup as unknown as {
						history?: {
							backHistory?: Array<{ state?: { type?: string } }>;
							forwardHistory?: unknown[];
							back?: () => Promise<void>;
						};
					}
				).history;
				const prev = history?.backHistory?.[history.backHistory.length - 1];
				if (prev && prev.state?.type !== VIEW_TYPE && typeof history?.back === "function") {
					await history.back();
					history.forwardHistory?.pop();
				} else {
					dup.detach();
				}
			}
			await this.app.workspace.revealLeaf(existing);
			this.app.workspace.setActiveLeaf(existing, { focus: true });
		} finally {
			this.deduping = false;
			this.syncSoleTabClasses();
		}
		return true;
	}

	private syncHomeState(): void {
		document.body.classList.toggle("pp-default-home", this.settings.defaultWhenEmpty);
		const plannerLeaves = this.plannerLeaves();
		if (plannerLeaves.length > 1) {
			void this.dedupePlannerLeaves();
			return;
		}
		this.primaryLeaf = plannerLeaves[0] ?? null;
		const rootLeaves: WorkspaceLeaf[] = [];
		// Block body: iterateRootLeaves stops early if the callback returns truthy.
		this.app.workspace.iterateRootLeaves((leaf) => {
			rootLeaves.push(leaf);
		});
		if (
			this.settings.defaultWhenEmpty &&
			!this.fillingEmpty &&
			rootLeaves.length > 0 &&
			rootLeaves.every((leaf) => this.leafType(leaf) === "empty")
		) {
			this.fillingEmpty = true;
			void rootLeaves[0]
				.setViewState({ type: VIEW_TYPE, active: true })
				.finally(() => {
					this.fillingEmpty = false;
					this.primaryLeaf = rootLeaves[0];
					this.syncSoleTabClasses();
				});
			return;
		}
		this.syncSoleTabClasses();
		this.syncEmptyActions();
	}

	private openHotkeyText(): string {
		const hm = (
			this.app as unknown as {
				hotkeyManager?: {
					printHotkeyForCommand?: (id: string) => string;
					getHotkeys?: (id: string) => Array<{ modifiers: string[]; key: string }> | undefined;
					getDefaultHotkeys?: (id: string) => Array<{ modifiers: string[]; key: string }> | undefined;
				};
			}
		).hotkeyManager;
		const printed = hm?.printHotkeyForCommand?.("paper-planner:open");
		if (printed) return ` ${printed}`;
		const hk = (hm?.getHotkeys?.("paper-planner:open") ?? hm?.getDefaultHotkeys?.("paper-planner:open"))?.[0];
		if (!hk) return "";
		const map: Record<string, string> = {
			Mod: Platform.isMacOS ? "⌘" : "Ctrl",
			Ctrl: Platform.isMacOS ? "⌃" : "Ctrl",
			Alt: Platform.isMacOS ? "⌥" : "Alt",
			Shift: Platform.isMacOS ? "⇧" : "Shift",
			Meta: Platform.isMacOS ? "⌘" : "Meta",
		};
		return ` ${[...hk.modifiers.map((m) => map[m] ?? m), hk.key.toUpperCase()].join(" ")}`;
	}

	/** Add an "Open Paper Planner" pill to Obsidian's new-tab action list. */
	private syncEmptyActions(): void {
		this.app.workspace.iterateRootLeaves((leaf) => {
			if (this.leafType(leaf) !== "empty") return;
			const container = (leaf as unknown as { containerEl?: HTMLElement }).containerEl;
			const list = container?.querySelector<HTMLElement>(".empty-state-action-list");
			if (!list || list.querySelector(".pp-empty-action")) return;
			const btn = list.createDiv({
				cls: "text-icon-button tappable mod-pill empty-state-action pp-empty-action",
				attr: { tabindex: "0", role: "button", "aria-label": "Open Paper Planner" },
			});
			const icon = btn.createSpan({ cls: "text-button-icon" });
			setIcon(icon, "calendar-days");
			btn.createSpan({ cls: "text-button-label", text: "Open Paper Planner" });
			const hotkey = this.openHotkeyText();
			if (hotkey) btn.createSpan({ cls: "empty-state-hotkey", text: hotkey });
			const run = () => void this.activateView();
			btn.addEventListener("click", run);
			btn.addEventListener("keydown", (e: KeyboardEvent) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					run();
				}
			});
		});
	}

	private syncSoleTabClasses(): void {
		const rootLeaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((leaf) => {
			rootLeaves.push(leaf);
		});
		const hide = this.settings.hideSoleTab && !Platform.isMobile && !document.body.classList.contains("is-mobile");
		let soleTabs: HTMLElement | null = null;
		if (hide && rootLeaves.length === 1 && this.leafType(rootLeaves[0]) === VIEW_TYPE) {
			soleTabs =
				(rootLeaves[0] as unknown as { containerEl?: HTMLElement }).containerEl?.closest<HTMLElement>(".workspace-tabs") ??
				null;
			soleTabs?.classList.add("pp-home-tabs");
		}
		for (const el of document.querySelectorAll<HTMLElement>(".workspace-tabs.pp-home-tabs")) {
			if (el !== soleTabs) el.classList.remove("pp-home-tabs");
		}
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		const current = workspace.getLeaf(false);
		let leaf = this.plannerLeaves()[0];
		if (leaf) {
			// If invoked from a spare empty new tab, close that empty tab cleanly.
			if (current !== leaf && this.leafType(current) === "empty") current.detach();
		} else {
			leaf = this.leafType(current) === "empty" ? current : workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		this.primaryLeaf = leaf;
		await workspace.revealLeaf(leaf);
		workspace.setActiveLeaf(leaf, { focus: true });
	}

	async saveSettings(): Promise<void> {
		await this.persist();
		this.syncHomeState();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof PaperPlannerView) leaf.view.applySettings();
		}
	}

	private async readData(): Promise<void> {
		const data = ((await this.loadData()) ?? {}) as Partial<PluginData>;
		this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
		this.lastRun = data.lastRun ?? "";
		this.filled = data.filled ?? {};
	}

	/** Another device (through sync) changed the settings, or what has been filled. */
	async onExternalSettingsChange(): Promise<void> {
		const before = JSON.stringify(this.settings);
		await this.readData();
		// Redrawing would close an entry being typed in: only for real changes.
		if (JSON.stringify(this.settings) === before) return;
		this.syncHomeState();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof PaperPlannerView) leaf.view.applySettings();
		}
	}

	private persist(): Promise<void> {
		const data: PluginData = { settings: this.settings, lastRun: this.lastRun, filled: this.filled };
		return this.saveData(data);
	}

	/** Add recurring entries to upcoming daily notes. Without `force`, runs at most once a day. */
	async fillRecurring(force: boolean): Promise<void> {
		const today = startOfDay(new Date());
		const todayIso = isoDate(today);
		if (this.running || (!force && this.lastRun === todayIso)) return;
		this.running = true;
		try {
			const file = this.app.vault.getFileByPath(this.settings.recurringPath);
			// No note (moved, or not synced yet): keep the rules as they are rather
			// than take every recurring entry back.
			if (!(file instanceof TFile)) return;
			const items = parseRecurring(await this.app.vault.cachedRead(file));
			const plan = planFill(items, this.filled, today, this.settings.daysAhead);
			for (const [iso, entries] of plan.remove) {
				const note = this.app.vault.getFileByPath(dailyPath(this.app, parseIsoDate(iso)));
				if (note) await this.app.vault.process(note, (text) => removeEntries(text, entries));
			}
			for (const [iso, entries] of plan.byDate) {
				await editDailyNote(this.app, parseIsoDate(iso), (text) => mergeEntries(text, entries));
			}
			this.filled = plan.filled;
			this.lastRun = todayIso;
			await this.persist();
		} catch (e) {
			console.error("Paper Planner: recurring fill failed", e);
			new Notice("Paper Planner: could not add recurring entries. See the console for details.");
		} finally {
			this.running = false;
		}
	}
}
