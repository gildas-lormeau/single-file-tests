// Level 2 spec: the dates of an auto-saved page. The visit date of the page is taken when the page
// loads and travels with the capture to where the page is processed. In the Chromium extension
// this is the offscreen document, reached by a message, and a date arrives there as text: every
// use of it as a date failed, and the page was not saved at all. Two options use the visit date,
// the data of the file name written into the page and the {visit-...} variables of the template.
//
// Level 2 because the options are set through the Import feature of the options page and the
// saved file is read.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listDownloads } from "../expect/saved-page.mjs";
import { autoSaveHelpers, MODES, AUTO_SAVE_DELAY, SAVE_TIMEOUT } from "../expect/autosave.mjs";

const DEFAULT_TEMPLATE = "%if-empty<{page-title}|No title> ({date-locale} {time-locale}).{filename-extension}";
const VISIT_DATE_TEMPLATE = "{page-title} [{visit-date-iso}].{filename-extension}";
const DEFAULT_OPTIONS = { saveFilenameTemplateData: false, filenameTemplate: DEFAULT_TEMPLATE };
const FILENAME_DATA = /<script[^>]*data-single-file-options[^>]*>(.*?)<\/script>/s;
const ISO_DATE = /\[\d{4}-\d{2}-\d{2}\]\.html$/;
// a visit date older than this is not the date of this run
const VISIT_DATE_MAX_AGE = 5 * 60 * 1000;

export const name = "autosave-dates";
export const level = 2;

export async function run({ session, fixtures, test }) {
	const { configure, openAutoSavedPage, savedFiles, pendingSavesProblem } = autoSaveHelpers({ session, fixtures });
	try {
		await test("a page is auto-saved with the data of its file name, visit date included", async () => {
			await configure(MODES.load, { ...DEFAULT_OPTIONS, saveFilenameTemplateData: true });
			const saved = await autoSave("filename-data");
			if (saved.problem) {
				return saved.problem;
			}
			const match = readFileSync(join(session.downloadDir, saved.names[0])).toString("utf8").match(FILENAME_DATA);
			if (!match) {
				return "the saved page holds no file name data";
			}
			const { visitDate } = JSON.parse(match[1]);
			const age = Date.now() - visitDate;
			return typeof visitDate == "number" && age >= 0 && age < VISIT_DATE_MAX_AGE ? undefined : "the visit date of the file name data is " + JSON.stringify(visitDate);
		});

		await test("a page is auto-saved under a name holding its visit date", async () => {
			await configure(MODES.load, { ...DEFAULT_OPTIONS, filenameTemplate: VISIT_DATE_TEMPLATE });
			const saved = await autoSave("visit-date");
			if (saved.problem) {
				return saved.problem;
			}
			return ISO_DATE.test(saved.names[0]) ? undefined : "saved as " + JSON.stringify(saved.names);
		});
	} finally {
		await configure(MODES.none, DEFAULT_OPTIONS);
	}

	async function autoSave(label) {
		const page = await openAutoSavedPage(label);
		const { problem } = await savedFiles({ [page.title]: 1 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
		await session.closeTab(page.context);
		const names = listDownloads(session.downloadDir).filter(value => value.startsWith(page.title));
		return { names, problem: problem || await pendingSavesProblem() };
	}
}
