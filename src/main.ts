import { debounce, Notice, Plugin, type TAbstractFile, TFile } from "obsidian";
import { editDailyNote } from "./dailyNotes";
import { recurringHighlight } from "./highlight";
import { mergeEntries, parseRecurring, planFill } from "./recurring";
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

	async onload(): Promise<void> {
		const data = ((await this.loadData()) ?? {}) as Partial<PluginData>;
		this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
		this.lastRun = data.lastRun ?? "";
		this.filled = data.filled ?? {};

		this.registerView(VIEW_TYPE, (leaf) => new PaperPlannerView(leaf, this));
		// Opening a .planner file shows the planner, so it can be pinned like a
		// note: a shortcut in Notebook Navigator, a bookmark, a link.
		this.registerExtensions(["planner"], VIEW_TYPE);
		this.addRibbonIcon("calendar-days", "Open Paper Planner", () => void this.activateView());
		this.addCommand({
			id: "open",
			name: "Open planner",
			callback: () => void this.activateView(),
		});
		this.addSettingTab(new PlannerSettingTab(this.app, this));
		this.registerEditorExtension(recurringHighlight((path) => path === this.settings.recurringPath));

		const recurringChanged = debounce(() => void this.fillRecurring(true), 1000, true);
		const onChange = (file: TAbstractFile) => {
			if (file.path === this.settings.recurringPath) recurringChanged();
		};
		this.app.workspace.onLayoutReady(() => {
			void this.fillRecurring(false);
			this.registerEvent(this.app.vault.on("modify", onChange));
			this.registerEvent(this.app.vault.on("create", onChange));
		});
	}

	async activateView(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
	}

	async saveSettings(): Promise<void> {
		await this.persist();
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
			const items = file instanceof TFile ? parseRecurring(await this.app.vault.cachedRead(file)) : [];
			const plan = planFill(items, this.filled, today, this.settings.daysAhead);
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
