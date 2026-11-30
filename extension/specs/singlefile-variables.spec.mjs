// Level 1 spec: the template variables that say what saved a page (#1504).
//
// {singlefile-url} is a constant of single-file-core. {singlefile-name} and {singlefile-version}
// are not: core is a library and does not know who calls it, so the extension says it in two
// options at each place where it calls core. The unit tests of core give these options by hand and
// would pass with an extension that never sets them, hence this spec. A page saved from the menu is
// captured in the page and an auto-saved page in the background (in the offscreen document in
// Chromium): two calls, two tests.
//
// The values are read in the header comment of the saved page, where the infobar content is written
// after "info:" whether the infobar is displayed or not.

import { join } from "node:path";
import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";
import { autoSaveHelpers, MODES } from "../expect/autosave.mjs";

const TEMPLATE = "[{singlefile-name}] [{singlefile-version}] [{singlefile-url}]";
// the version is the one of the manifest, whatever it is: the spec only asks for a version number
const EXPECTED_INFO = /info: \[SingleFile\] \[\d+\.\d+\.\d+\] \[https:\/\/www\.getsinglefile\.com\]/;

export const name = "singlefile-variables";
export const level = 1;

export async function run({ session, fixtures, test }) {
	const { configure, openAutoSavedPage, savedFiles } = autoSaveHelpers({ session, fixtures });
	try {
		await test("a saved page can name SingleFile, its version and its website", async () => {
			await configure(MODES.none, { infobarTemplate: TEMPLATE });
			const context = await session.openTab(fixtures.url("simple.html"));
			try {
				clearDownloads(session.downloadDir);
				await session.dispatch("save-page");
				return infoProblem(readSavedPage(await waitForDownload(session.downloadDir)));
			} finally {
				await session.closeTab(context);
			}
		});

		await test("and so can an auto-saved page", async () => {
			await configure(MODES.load, { infobarTemplate: TEMPLATE });
			const page = await openAutoSavedPage("variables");
			try {
				const { names, problem } = await savedFiles({ [page.title]: 1 });
				if (problem) {
					return problem;
				}
				return infoProblem(readSavedPage(join(session.downloadDir, names.find(fileName => fileName.includes(page.title)))));
			} finally {
				await session.closeTab(page.context);
			}
		});
	} finally {
		await configure(MODES.none, { infobarTemplate: "" });
	}
}

function infoProblem(content) {
	if (EXPECTED_INFO.test(content)) {
		return undefined;
	}
	const start = content.indexOf("info:");
	return "the header comment holds " + JSON.stringify(start == -1 ? null : content.slice(start, content.indexOf("-->", start)));
}
