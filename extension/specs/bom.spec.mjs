// Level 2 spec: the option "include the UTF-8 BOM" writes the three bytes EF BB BF at the start of
// a page saved as HTML, on every path that writes the file.
//
// The BOM was added in one place, on the way of a save asked by the user. Auto-save builds its file
// in the background and never went that way: with the option on, its pages had no BOM.
//
// A self-extracting ZIP file is an HTML page too, and gets the BOM when its data is not read from
// the text of the page ("extractDataFromPage" off). There it was the other way round: auto-save
// wrote the BOM, and a save asked by the user did not, because the option was not handed to the
// code that builds the file. The same held for several tabs saved in one archive.
//
// Only the first bytes of the files are read. The option is set through the Import feature of the
// options page (see autosave.mjs), and auto-save is switched on through the external API.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";
import { autoSaveHelpers, MODES, AUTO_SAVE_DELAY, SAVE_TIMEOUT } from "../expect/autosave.mjs";

const RESPONSE_TIMEOUT = 30000;
const HTML_FORMAT = { compressContent: false };
const SELF_EXTRACTING_FORMAT = { compressContent: true, selfExtractingArchive: true, extractDataFromPage: false, password: "" };
const SAVED_PAGE_SCHEMES = ["http:", "https:", "file:"];
const BOM = [0xEF, 0xBB, 0xBF];

export const name = "bom";
export const level = 2;

export async function run({ session, fixtures, test }) {
	const { configure, title, openAutoSavedPage, savedFiles } = autoSaveHelpers({ session, fixtures });

	await test("by default a saved page has no BOM", async () => {
		await session.closeTab(await session.importSettings(HTML_FORMAT));
		return startsWithBOM(await savePage()) ? "the saved page starts with a BOM" : undefined;
	});

	await test("with the option a saved page starts with the BOM", async () => {
		await session.closeTab(await session.importSettings({ ...HTML_FORMAT, includeBOM: true }));
		return startsWithBOM(await savePage()) ? undefined : "the saved page does not start with a BOM";
	});

	await test("with the option an auto-saved page starts with the BOM too", async () => {
		await configure(MODES.load, { ...HTML_FORMAT, includeBOM: true });
		const page = await openAutoSavedPage("bom");
		const saved = await savedFiles({ [page.title]: 1 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
		await session.closeTab(page.context);
		if (saved.problem) {
			return saved.problem;
		}
		return startsWithBOM(join(session.downloadDir, saved.names[0])) ? undefined : "the auto-saved page does not start with a BOM";
	});

	await test("with the option a self-extracting ZIP file starts with the BOM", async () => {
		await session.closeTab(await session.importSettings({ ...SELF_EXTRACTING_FORMAT, includeBOM: true }));
		return startsWithBOM(await savePage()) ? undefined : "the saved file does not start with a BOM";
	});

	await test("with the option an auto-saved self-extracting ZIP file starts with the BOM too", async () => {
		await configure(MODES.load, { ...SELF_EXTRACTING_FORMAT, includeBOM: true });
		const page = await openAutoSavedPage("bom-zip");
		const saved = await savedFiles({ [page.title]: 1 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
		await session.closeTab(page.context);
		if (saved.problem) {
			return saved.problem;
		}
		return startsWithBOM(join(session.downloadDir, saved.names[0])) ? undefined : "the auto-saved file does not start with a BOM";
	});

	await test("with the option several tabs saved in one archive start with the BOM", async () => {
		await session.closeTab(await session.importSettings({ ...SELF_EXTRACTING_FORMAT, includeBOM: true }));
		const tabs = [await session.openTab(fixtures.titledURL(title("bom-first")))];
		await closeOtherPages(tabs);
		tabs.push(await session.openTab(fixtures.titledURL(title("bom-second"))));
		clearDownloads(session.downloadDir);
		await session.dispatch("save-all-tabs-in-archive");
		const filePath = await waitForDownload(session.downloadDir);
		for (const context of tabs) {
			await session.closeTab(context);
		}
		return startsWithBOM(filePath) ? undefined : "the archive does not start with a BOM";
	});

	// the defaults again, auto-save options included
	await session.closeTab(await session.importSettings({}));

	// "all tabs" means the tabs of the spec only
	async function closeOtherPages(keptContexts) {
		const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
		for (const { context, url } of contexts) {
			if (!keptContexts.includes(context) && SAVED_PAGE_SCHEMES.some(scheme => url.startsWith(scheme))) {
				await session.closeTab(context);
			}
		}
	}

	async function savePage() {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.titledURL(title("bom-save")));
		await session.dispatch("save-page", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
		const filePath = await waitForDownload(session.downloadDir);
		await session.closeTab(context);
		return filePath;
	}
}

function startsWithBOM(filePath) {
	const bytes = readFileSync(filePath);
	return BOM.every((byte, index) => bytes[index] == byte);
}
