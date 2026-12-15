import { type App, normalizePath, TFile } from "obsidian";

interface DailyNoteOptions {
	folder?: string;
	format?: string;
	template?: string;
}

interface InternalPlugins {
	getPluginById(id: string): { instance?: { options?: DailyNoteOptions } } | null;
}

export interface DailySettings {
	folder: string;
	format: string;
	template: string;
}

export function dailySettings(app: App): DailySettings {
	const internal = (app as unknown as { internalPlugins?: InternalPlugins }).internalPlugins;
	const options = internal?.getPluginById("daily-notes")?.instance?.options ?? {};
	return {
		folder: (options.folder ?? "daily").trim().replace(/^\/+|\/+$/g, "") || "daily",
		format: options.format?.trim() || "YYYY-MM-DD",
		template: options.template?.trim() ?? "",
	};
}

export function dailyPath(app: App, date: Date): string {
	const { folder, format } = dailySettings(app);
	return normalizePath(`${folder}/${window.moment(date).format(format)}.md`);
}

async function templateText(app: App, date: Date): Promise<string> {
	const { template, format } = dailySettings(app);
	if (!template) return "";
	const file =
		app.metadataCache.getFirstLinkpathDest(template, "") ??
		app.vault.getFileByPath(normalizePath(template.endsWith(".md") ? template : `${template}.md`));
	if (!(file instanceof TFile)) return "";
	const text = await app.vault.cachedRead(file);
	const m = window.moment(date);
	const now = window.moment();
	return text
		.replace(/{{\s*date\s*(?::\s*([^}]+?))?\s*}}/gi, (_, f?: string) => m.format(f || format))
		.replace(/{{\s*time\s*(?::\s*([^}]+?))?\s*}}/gi, (_, f?: string) => now.format(f || "HH:mm"))
		.replace(/{{\s*title\s*}}/gi, m.format(format));
}

async function ensureFolder(app: App, path: string): Promise<void> {
	const dir = path.split("/").slice(0, -1).join("/");
	if (!dir || app.vault.getFolderByPath(dir)) return;
	try {
		await app.vault.createFolder(dir);
	} catch {
		// Created concurrently.
	}
}

/**
 * Apply `edit` to the note at `path`, creating it from `initial` when it does
 * not exist yet. Returns the resulting note text.
 */
export async function editNote(app: App, path: string, edit: (text: string) => string, initial: () => Promise<string>): Promise<string> {
	const file = app.vault.getFileByPath(path);
	if (file) return app.vault.process(file, edit);
	const content = edit(await initial());
	await ensureFolder(app, path);
	const existing = app.vault.getFileByPath(path);
	if (existing) return app.vault.process(existing, edit);
	await app.vault.create(path, content);
	return content;
}

/**
 * Apply `edit` to the daily note for `date`, creating it from the template when it
 * does not exist yet. Returns the resulting note text.
 */
export function editDailyNote(app: App, date: Date, edit: (text: string) => string): Promise<string> {
	return editNote(app, dailyPath(app, date), edit, () => templateText(app, date));
}
