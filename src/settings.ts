import { type App, PluginSettingTab, Setting } from "obsidian";
import type PaperPlannerPlugin from "./main";
import type { WeekStart } from "./week";

export interface PlannerSettings {
	weekStart: WeekStart;
	recurringPath: string;
	daysAhead: number;
	imageLines: number;
	/** Show finished tasks after the rest of the day. */
	doneLast: boolean;
	/** The year view of quarterly goals, and each week's band. */
	quarters: boolean;
	quarterFolder: string;
}

export const DEFAULT_SETTINGS: PlannerSettings = {
	weekStart: "monday",
	recurringPath: "daily/Recurring.md",
	daysAhead: 30,
	imageLines: 3,
	doneLast: true,
	quarters: true,
	quarterFolder: "quarters",
};

export class PlannerSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: PaperPlannerPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Week starts on")
			.addDropdown((d) =>
				d
					.addOption("monday", "Monday")
					.addOption("sunday", "Sunday")
					.setValue(s.weekStart)
					.onChange(async (v) => {
						s.weekStart = v as WeekStart;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Finished tasks last")
			.setDesc("Show checked tasks at the bottom of each day. The note keeps its order.")
			.addToggle((t) =>
				t.setValue(s.doneLast).onChange(async (v) => {
					s.doneLast = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Quarterly goals")
			.setDesc("A year view of each quarter's goals, and the goals and #focus tasks above every week.")
			.addToggle((t) =>
				t.setValue(s.quarters).onChange(async (v) => {
					s.quarters = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Quarter notes folder")
			.setDesc("Each quarter's goals are a note here, such as 2026-Q4.md: one goal per line.")
			.addText((t) =>
				t
					.setPlaceholder(DEFAULT_SETTINGS.quarterFolder)
					.setValue(s.quarterFolder)
					.onChange(async (v) => {
						s.quarterFolder = v.trim().replace(/^\/+|\/+$/g, "") || DEFAULT_SETTINGS.quarterFolder;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Recurring note")
			.setDesc("Each line is an entry followed by @ and a rule, for example: - [ ] Gym @ mon, wed, fri")
			.addText((t) =>
				t
					.setPlaceholder(DEFAULT_SETTINGS.recurringPath)
					.setValue(s.recurringPath)
					.onChange(async (v) => {
						s.recurringPath = v.trim() || DEFAULT_SETTINGS.recurringPath;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Days ahead")
			.setDesc("How many days ahead recurring entries are added to daily notes.")
			.addText((t) =>
				t.setValue(String(s.daysAhead)).onChange(async (v) => {
					const n = Number.parseInt(v, 10);
					if (Number.isFinite(n) && n >= 0 && n <= 366) {
						s.daysAhead = n;
						await this.plugin.saveSettings();
					}
				}),
			);

		new Setting(containerEl)
			.setName("Image height")
			.setDesc("Maximum height of image thumbnails, in ruled lines.")
			.addSlider((sl) =>
				sl
					.setLimits(1, 10, 1)
					.setValue(s.imageLines)
					.setDynamicTooltip()
					.onChange(async (v) => {
						s.imageLines = v;
						await this.plugin.saveSettings();
					}),
			);
	}
}
