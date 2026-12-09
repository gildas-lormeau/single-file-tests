// Level 2 spec: the annotation editor names the file of a page whose title holds a "<".
//
// A page captured for the editor carries the data its file name is computed from (title, address,
// dates, template) in a JSON script element, and the editor reads it back when its save button is
// pressed. single-file-core writes the "<" characters of that data escaped, so that no text of the
// page can end the element. The reader must give the same title back: the file saved from the
// editor is named like the one a plain save writes, which is the control.
//
// The template is set through the Import feature of the options page and holds no date, so the two
// names can be compared as they are.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { waitForDownload, clearDownloads, listDownloads } from "../expect/saved-page.mjs";

const PROFILE = { compressContent: false, filenameTemplate: "{page-title} - {url-hostname}.html" };
const DEFAULT_PROFILE = { compressContent: false };
const FIXTURE_PAGE = "editor-title.html";
const PAGE_TITLE = "a < b </script> c";
const PAGE_TEXT = "EDITOR_TITLE_TEXT";
const TITLE_WORDS = /^a.+b.+script.+c - /;
const SAVED_TITLE = /<title>a (?:&lt;|<) b (?:&lt;|<)\/script(?:&gt;|>) c<\/title>/;
// the title as the file name data holds it; without it the spec no longer tests the reader
const ESCAPED_TITLE = "\"title\":\"a \\u003c b \\u003c/script> c\"";
const EDITOR_PAGE = "editor.html";
// see editor-archive.spec.mjs for the title prefix and the save button
const EDITOR_TITLE = "[SingleFile] " + PAGE_TITLE;
const PRESS_SAVE_BUTTON = "document.querySelector(\".save-page-button\").dispatchEvent(new MouseEvent(\"mouseup\", { bubbles: true }))";
const RESPONSE_TIMEOUT = 30000;
const READY_TIMEOUT = 20000;
const POLL_DELAY = 200;
const SAVE_TIMEOUT = 20000;

export const name = "editor-filename";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await session.closeTab(await session.importSettings(PROFILE));
	const pageTab = await session.openTab(fixtures.url(FIXTURE_PAGE));
	const openedTabs = [pageTab];
	// only set once the step before succeeded, so the next tests cannot pass vacuously
	let savedName, editorTab;
	try {
		await test("control: a plain save names the file after the title", async () => {
			clearDownloads(session.downloadDir);
			await session.dispatch("save-page", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
			const fileName = basename(await waitForDownload(session.downloadDir, { timeout: SAVE_TIMEOUT }));
			if (!TITLE_WORDS.test(fileName)) {
				return "the file name does not hold the words of the title: " + JSON.stringify(fileName);
			}
			savedName = fileName;
		});

		await test("the editor displays the page under its title", async () => {
			clearDownloads(session.downloadDir);
			await session.dispatch("edit-and-save-page");
			let lastTitle;
			const tab = await waitFor(async () => {
				const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
				const found = contexts.find(({ url }) => url.includes(EDITOR_PAGE));
				if (found && !openedTabs.includes(found.context)) {
					openedTabs.push(found.context);
				}
				try {
					lastTitle = found && await session.evaluate(found.context, "document.title");
					return lastTitle == EDITOR_TITLE ? found : undefined;
					// eslint-disable-next-line no-unused-vars
				} catch (error) {
					return undefined;
				}
			});
			if (!tab) {
				return "the editor did not show the title of the page, last title: " + JSON.stringify(lastTitle);
			}
			editorTab = tab;
		});

		for (const label of ["the editor names the saved file like the plain save", "a second save from the editor gives the same name"]) {
			await test(label, async () => {
				if (!savedName || !editorTab) {
					return "nothing to compare, an earlier step failed";
				}
				clearDownloads(session.downloadDir);
				await session.evaluate(editorTab.context, PRESS_SAVE_BUTTON);
				const savedPath = await waitForDownload(session.downloadDir, { timeout: SAVE_TIMEOUT });
				const downloads = listDownloads(session.downloadDir);
				if (downloads.length != 1) {
					return "expected one file, found " + JSON.stringify(downloads);
				}
				if (basename(savedPath) != savedName) {
					return "the editor named the file " + JSON.stringify(basename(savedPath)) + ", the plain save " + JSON.stringify(savedName);
				}
				const content = readFileSync(savedPath, "utf8");
				if (!content.includes(PAGE_TEXT)) {
					return "the text of the page is not in the saved file";
				}
				if (!SAVED_TITLE.test(content)) {
					return "the title of the saved page is not the title of the page";
				}
				return content.includes(ESCAPED_TITLE) ? undefined : "the file name data of the saved page does not hold the title with its < escaped";
			});
		}
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
		for (const context of openedTabs) {
			await session.closeTab(context);
		}
	}
}

async function waitFor(getValue) {
	const deadline = Date.now() + READY_TIMEOUT;
	let value = await getValue();
	while (!value && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
		value = await getValue();
	}
	return value;
}
