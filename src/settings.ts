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
	/** Show the planner instead of Obsidian's empty screen when all tabs are closed. */
	defaultWhenEmpty: boolean;
	/** Hide the tab bar when the planner is the only tab in its pane. */
	hideSoleTab: boolean;
	/** Which mode new planner views open on. */
	defaultMode: "day" | "week";
	/** Optional JSON feed URL for the Day dashboard's Radar strip. */
	radarUrl: string;
	/** Optional Bearer token for the Radar feed. */
	radarToken: string;
	/** How often (in minutes) to refresh the Radar feed while visible. */
	radarMinutes: number;
}

export const DEFAULT_SETTINGS: PlannerSettings = {
	weekStart: "monday",
	recurringPath: "daily/Recurring.md",
	daysAhead: 30,
	imageLines: 3,
	doneLast: true,
	quarters: true,
	quarterFolder: "quarters",
	defaultWhenEmpty: true,
	hideSoleTab: true,
	defaultMode: "week",
	radarUrl: "",
	radarToken: "",
	radarMinutes: 5,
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
			.setName("Open on")
			.setDesc("Which view a new Paper Planner opens on.")
			.addDropdown((d) =>
				d
					.addOption("day", "Day (Dashboard)")
					.addOption("week", "Week")
					.setValue(s.defaultMode)
					.onChange(async (v) => {
						s.defaultMode = v === "day" ? "day" : "week";
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Default empty page")
			.setDesc("Show the planner instead of Obsidian's empty page whenever all tabs are closed.")
			.addToggle((t) =>
				t.setValue(s.defaultWhenEmpty).onChange(async (v) => {
					s.defaultWhenEmpty = v;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Hide tab bar when alone")
			.setDesc("Hide the tab bar when the planner is the only page in its pane, so it behaves like a home screen rather than a tab.")
			.addToggle((t) =>
				t.setValue(s.hideSoleTab).onChange(async (v) => {
					s.hideSoleTab = v;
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

		new Setting(containerEl).setName("Radar (Day dashboard)").setHeading();

		new Setting(containerEl)
			.setName("Radar feed URL")
			.setDesc("Optional JSON endpoint returning { version, generatedAt, items } for the Day dashboard. Leave empty to hide.")
			.addText((t) =>
				t
					.setPlaceholder("https://radar.example.com/radar.json")
					.setValue(s.radarUrl)
					.onChange(async (v) => {
						s.radarUrl = v.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Radar bearer token")
			.setDesc("Optional Authorization: Bearer token sent when fetching the Radar feed.")
			.addText((t) => {
				t.inputEl.type = "password";
				t.setPlaceholder("Optional token")
					.setValue(s.radarToken)
					.onChange(async (v) => {
						s.radarToken = v.trim();
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("Refresh interval (minutes)")
			.setDesc("How often to poll the Radar feed while Paper Planner is visible.")
			.addText((t) =>
				t.setValue(String(s.radarMinutes)).onChange(async (v) => {
					const n = Number.parseInt(v, 10);
					if (Number.isFinite(n) && n >= 1 && n <= 60) {
						s.radarMinutes = n;
						await this.plugin.saveSettings();
					}
				}),
			);
	}
}
