// Level 2 spec: an archive with a PNG face whose root element lost its "data-sfz" attribute.
//
// Until core 1.33.2 a "<" in the first bytes of such a file, in the checksum of the image or in the
// length that follows it, could open a tag that swallowed "<html data-sfz>", once in about 160 files.
// The page still opened, but the extension did not recognize it: the editor did not open by itself
// when asked to, and "annotate and save" captured the displayed page again instead of opening the
// archive. Newer files are written without the defect, the fixture is one of the older ones.
//
// The spec goes through the option opening the editor by itself, because the external action
// "edit-and-save-page" captures the page whatever it is. The profile saves HTML files, so an
// archive at the end proves that the archive was opened and not the page it displays.
//
// The script of the fixture throws at once, so the archive never displays its page. Displaying it
// while the editor opens makes Firefox drop the navigation to the editor now and then, whatever the
// archive, and this spec is only about recognizing it.

import { readFileSync } from "node:fs";
import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";

const AUTO_OPEN_PROFILE = { compressContent: false, autoOpenEditor: true };
const DEFAULT_PROFILE = { compressContent: false, autoOpenEditor: false };
const FIXTURE_PAGE = "archive-stray-tag.html";
const EDITOR_PAGE = "editor.html";
const EDITOR_READY = "document.title.startsWith(\"[SingleFile] \")";
// the button listens to "mouseup", which a synthetic click does not send
const PRESS_SAVE_BUTTON = "document.querySelector(\".save-page-button\").dispatchEvent(new MouseEvent(\"mouseup\", { bubbles: true }))";
const LOCAL_FILE_HEADER = "PK\x03\x04";
const STRAY_TAG = "<tEXtPNG\0<html data-sfz>";
const READY_TIMEOUT = 20000;
const POLL_DELAY = 200;

export const name = "archive-stray-tag";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await session.closeTab(await session.importSettings(AUTO_OPEN_PROFILE));
	const openedTabs = [];
	try {
		await test("the editor opens an archive whose root element lost its marker", async () => {
			const fixture = readFileSync(new URL("../fixtures/pages/" + FIXTURE_PAGE, import.meta.url)).toString("latin1");
			// without this tag the fixture no longer exercises the case
			if (!fixture.includes(STRAY_TAG)) {
				return "the fixture holds no stray tag";
			}
			openedTabs.push(await session.openTab(fixtures.url(FIXTURE_PAGE)));
			const editorTab = await waitFor(async () => {
				const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
				const tab = contexts.find(({ url }) => url.includes(EDITOR_PAGE));
				if (tab && !openedTabs.includes(tab.context)) {
					openedTabs.push(tab.context);
				}
				return tab && await session.evaluate(tab.context, EDITOR_READY) ? tab.context : undefined;
			});
			if (!editorTab) {
				return "the annotation editor did not open";
			}
			clearDownloads(session.downloadDir);
			await session.evaluate(editorTab, PRESS_SAVE_BUTTON);
			const content = readFileSync(await waitForDownload(session.downloadDir)).toString("latin1");
			return content.includes(LOCAL_FILE_HEADER) ? undefined : "the editor saved the page as HTML, it did not open the archive";
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
		for (const context of openedTabs.reverse()) {
			await session.closeTab(context);
		}
	}
}

// a tab whose page is loading may have no document to evaluate a script in, which is one more way
// of not being ready
async function waitFor(getValue) {
	const deadline = Date.now() + READY_TIMEOUT;
	while (Date.now() < deadline) {
		try {
			const value = await getValue();
			if (value) {
				return value;
			}
		} catch {
			// ignored
		}
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
	}
}
