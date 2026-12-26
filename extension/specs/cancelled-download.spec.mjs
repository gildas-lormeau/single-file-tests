// Level 3 spec: a download the user cancels in the "Save as" dialog is not treated as a saved page.
//
// With a ZIP format, the background went on after the dialog was cancelled: with "open saved
// pages in a new tab" it opened the page in the viewer although no file was written, and with
// "add proof" it sent the hash of that page to the proof service. The other formats stopped
// there already.
//
// Chromium only: its headless mode cancels the "Save as" dialog by itself and reports the
// download as cancelled by the user, which is the event the extension must react to. Headless
// Firefox leaves the download pending, so nothing can be told there (measured with both
// extensions as they were before the fix: Chromium opened the viewer, Firefox opened nothing).
//
// The tab is another matter: with "auto-close the tab after the page is saved", a cancelled dialog
// closed the tab although nothing was saved (SingleFile issue 1490). The task of the save is now
// cancelled with the download, in the Chrome extension as it was in the Firefox one, and the tab
// of a cancelled task is left open.
//
// The proof is not exercised: it would call the service. It sits behind the same condition as the
// viewer.

import { waitForDownload, clearDownloads, listDownloads } from "../expect/saved-page.mjs";
import { sleep } from "../expect/autosave.mjs";

const FIXTURE = "simple.html";
const VIEWER_PAGE = "src/ui/pages/viewer.html";
const PAGE_MARKER = "FUNCTIONAL_FIXTURE_MARKER";
const CANCEL_PROFILE = { compressContent: true, confirmFilename: true, openSavedPage: true };
const CONTROL_PROFILE = { compressContent: true, confirmFilename: false, openSavedPage: true };
const CLOSE_PROFILE = { compressContent: false, confirmFilename: false, openSavedPage: false, autoClose: true };
const CANCEL_CLOSE_PROFILE = { compressContent: false, confirmFilename: true, openSavedPage: false, autoClose: true };
const DEFAULT_PROFILE = { compressContent: false, confirmFilename: false, openSavedPage: false, autoClose: false };
const SETTLE_DELAY = 8000;
const VIEWER_TIMEOUT = 15000;
const POLL_DELAY = 200;

export const name = "cancelled-download";
export const level = 3;

export async function run({ session, fixtures, test }) {
	if (session.browserName != "chromium") {
		return;
	}
	try {
		// The control: without the dialog the same profile does open the viewer, so its absence
		// below is the effect of the cancellation.
		// What the tab shows is checked too: from 1.23.3 to 1.49.0 the Chrome extension opened a
		// blank viewer in the versions of Chromium that do not define `browser` themselves.
		await test("control: a saved page opens in the viewer", async () => {
			await session.closeTab(await session.importSettings(CONTROL_PROFILE));
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url(FIXTURE));
			await session.dispatch("save-page");
			await waitForDownload(session.downloadDir);
			const viewer = await waitForViewer(VIEWER_TIMEOUT);
			const displayed = viewer && await isPageDisplayed(viewer);
			await session.closeTabsShowing(VIEWER_PAGE);
			await session.closeTab(context);
			if (!viewer) {
				return "no viewer tab opened after the save";
			}
			return displayed ? undefined : "the viewer does not display the saved page";
		});

		await test("a download cancelled in the dialog opens no viewer", async () => {
			await session.closeTab(await session.importSettings(CANCEL_PROFILE));
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url(FIXTURE));
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			const downloads = listDownloads(session.downloadDir);
			const viewerFound = Boolean(await waitForViewer(0));
			await session.closeTabsShowing(VIEWER_PAGE);
			await session.closeTab(context);
			if (downloads.length) {
				return "the dialog was not cancelled, a file was written: " + downloads.join(", ");
			}
			return viewerFound ? "the viewer opened for a page that was not saved" : undefined;
		});

		await test("control: with auto-close, the tab of a saved page is closed", async () => {
			await session.closeTab(await session.importSettings(CLOSE_PROFILE));
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url(FIXTURE));
			await session.dispatch("save-page");
			await waitForDownload(session.downloadDir);
			await sleep(SETTLE_DELAY);
			if (await isOpen(context)) {
				await session.closeTab(context);
				return "the tab is still open after the save";
			}
		});

		await test("with auto-close, the tab of a download cancelled in the dialog stays open", async () => {
			await session.closeTab(await session.importSettings(CANCEL_CLOSE_PROFILE));
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url(FIXTURE));
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			const downloads = listDownloads(session.downloadDir);
			const tabOpen = await isOpen(context);
			if (tabOpen) {
				await session.closeTab(context);
			}
			if (downloads.length) {
				return "the dialog was not cancelled, a file was written: " + downloads.join(", ");
			}
			return tabOpen ? undefined : "the tab was closed although nothing was saved";
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
	}

	async function isOpen(context) {
		const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
		return contexts.some(entry => entry.context == context);
	}

	async function waitForViewer(timeout) {
		for (let elapsed = 0; elapsed <= timeout; elapsed += POLL_DELAY) {
			const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
			const viewer = contexts.find(({ url }) => url.includes(VIEWER_PAGE));
			if (viewer) {
				return viewer.context;
			}
			if (timeout) {
				await sleep(POLL_DELAY);
			}
		}
	}

	async function isPageDisplayed(context) {
		for (let elapsed = 0; elapsed <= VIEWER_TIMEOUT; elapsed += POLL_DELAY) {
			if (await session.evaluate(context, "Boolean(document.body && document.body.innerText.includes(" + JSON.stringify(PAGE_MARKER) + "))")) {
				return true;
			}
			await sleep(POLL_DELAY);
		}
		return false;
	}
}
