// Level 3 spec: a save that ends without a file must not stay in the list of the pending saves.
//
// A save is a task of the background page, removed when the download ends. A save that never
// reaches the download (no area selected, a capture that throws) used to keep its task: one row
// "processing" in the page of the pending saves and one slot of the parallel saves taken, until
// the tab was reloaded or closed.
//
// A batch of URLs opens a tab for each page. When SingleFile cannot run in one of them, here because
// nothing answers at the address, the tab stays open and its button has to say that the page cannot
// be saved, as it does for a save started from the button. It used to show the save as starting
// until the tab was closed (seen in 1.51.1, there since 2020).
//
// A page left or reloaded during its save takes the content script with it. The save is given up,
// without an error: reloading the tab is also a way to stop SingleFile. When the page was already
// handed over to the background script, which is uploading it, the save goes on to its end instead.
// Closing the tab does the same: it used to stop the upload without a message until 1.51.1.
//
// Two ways of cancelling did not work until 1.51.1. A page of a batch cancelled while its tab was
// loading was saved all the same. A save cancelled with Escape while a download was stuck never
// ended, and nothing happened when the tab was saved again.
//
// Level 3 because the result is read in SingleFile's own page, the list of the pending saves, and
// because the batch is started and the button is read from a page of the extension.
//
// A page cannot make the capture throw. The tests of that case need builds whose `processPage`
// throws on a URL holding `sf-probe-throw`, given with SF_EXTENSION_FIREFOX and
// SF_EXTENSION_CHROMIUM, and run only when SF_FAILED_SAVE_PROBE is set.

import { createServer } from "node:http";
import { waitForDownload, clearDownloads, listDownloads } from "../expect/saved-page.mjs";
import { autoSaveHelpers, sleep } from "../expect/autosave.mjs";
import { freePort } from "../driver/free-port.mjs";

const SETTLE_DELAY = 3000;
const AREA_SELECTION_DELAY = 1500;
const BATCH_PAGE = "src/ui/pages/batch-save-urls.html";
const ERROR_BAR_TAG_NAME = "singlefile-error-bar";
const UPLOAD_DELAY = 6000;
const UPLOAD_TIMEOUT = 15000;
const BADGE_TIMEOUT = 15000;
const BADGE_POLL_DELAY = 250;
const ESCAPE = String.fromCharCode(0xE00C);
const LOADING_DELAY = 1000;
const LATE_SAVE_DELAY = 13000;
const PRESS_ESCAPE = "[\"keydown\", \"keyup\"].forEach(type => dispatchEvent(new KeyboardEvent(type, { key: \"Escape\", bubbles: true, cancelable: true })))";

export const name = "failed-save";
export const level = 3;

export async function run({ session, fixtures, test }) {
	const { pendingSavesProblem } = autoSaveHelpers({ session, fixtures });

	await test("control: a save that works leaves nothing pending", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url("simple.html"));
		await session.dispatch("save-page");
		await waitForDownload(session.downloadDir);
		await sleep(SETTLE_DELAY);
		const problem = await pendingSavesProblem();
		await session.closeTab(context);
		return problem;
	});

	await test("giving up the selection of an area leaves nothing pending", async () => {
		// with nothing selected, SingleFile asks for an area of the page and waits; Escape gives
		// up, and the save ends without a file
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url("simple.html"));
		await session.dispatch("save-selected-content");
		await sleep(AREA_SELECTION_DELAY);
		await session.evaluate(context, PRESS_ESCAPE);
		await sleep(SETTLE_DELAY);
		const saved = listDownloads(session.downloadDir).length;
		const problem = await pendingSavesProblem();
		await session.closeTab(context);
		return saved ? "a page was saved with nothing selected" : problem;
	});

	await test("a batch shows a page that cannot be saved as blocked and saves the next one", async () => {
		clearDownloads(session.downloadDir);
		const unreachableURL = "http://localhost:" + await freePort() + "/";
		const context = await session.openTab(session.singlefileURL(BATCH_PAGE));
		try {
			const urls = [unreachableURL, fixtures.url("simple.html")];
			await session.evaluate(context, "browser.runtime.sendMessage({ method: \"downloads.saveUrls\", urls: " + JSON.stringify(urls) + " }).then(() => true)");
			await waitForDownload(session.downloadDir);
			const expectedBadge = await session.evaluate(context, "browser.i18n.getMessage(\"buttonBlockedBadge\")");
			const deadline = Date.now() + BADGE_TIMEOUT;
			let badge;
			do {
				await sleep(BADGE_POLL_DELAY);
				badge = await readBadge(context, unreachableURL);
			} while (badge != expectedBadge && Date.now() < deadline);
			if (badge != expectedBadge) {
				return "the button of the tab shows " + JSON.stringify(badge) + ", expected " + JSON.stringify(expectedBadge);
			}
			return await pendingSavesProblem();
		} finally {
			await session.closeTabsShowing(unreachableURL);
			await session.closeTab(context);
		}
	});

	await test("reloading a page gives up its save and it can be saved again", async () => {
		clearDownloads(session.downloadDir);
		const { context } = await session.session.send("browsingContext.create", { type: "tab" });
		try {
			await session.navigate(context, fixtures.url("pending-image.html"), { wait: "interactive" });
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			if (!await pendingSavesProblem()) {
				return "the page was not being saved when it was reloaded";
			}
			await session.session.send("browsingContext.reload", { context, wait: "interactive" });
			await sleep(SETTLE_DELAY);
			const problem = await pendingSavesProblem();
			if (problem) {
				return problem;
			}
			if (await session.evaluate(context, "Boolean(document.querySelector(\"" + ERROR_BAR_TAG_NAME + "\"))")) {
				return "an error is displayed in the reloaded page";
			}
			await session.navigate(context, fixtures.url("simple.html"));
			await session.activate(context);
			await session.dispatch("save-page");
			await waitForDownload(session.downloadDir);
		} finally {
			await session.closeTab(context);
		}
	});

	await test("a page of a batch cancelled while it is loading is not saved", async () => {
		const context = await session.openTab(session.singlefileURL(BATCH_PAGE));
		try {
			// the control comes first: the same page is saved within the delay when nobody cancels it
			for (const cancelled of [false, true]) {
				clearDownloads(session.downloadDir);
				const url = fixtures.lateTitledURL(cancelled ? "cancelled while loading" : "saved after loading");
				await session.evaluate(context, "browser.runtime.sendMessage({ method: \"downloads.saveUrls\", urls: " + JSON.stringify([url]) + " }).then(() => true)");
				await sleep(LOADING_DELAY);
				if (cancelled) {
					await session.evaluate(context, "browser.runtime.sendMessage({ method: \"downloads.cancelAll\" }).then(() => true)");
				}
				await sleep(LATE_SAVE_DELAY);
				const saved = listDownloads(session.downloadDir).length;
				if (saved == cancelled) {
					return cancelled ? "the cancelled page was saved" : "the page was not saved in time without cancelling it";
				}
			}
			return await pendingSavesProblem();
		} finally {
			await session.closeTabsShowing("late&title");
			await session.closeTab(context);
		}
	});

	await test("a page is saved again after Escape ended a save with a stuck download", async () => {
		clearDownloads(session.downloadDir);
		const { context } = await session.session.send("browsingContext.create", { type: "tab" });
		try {
			await session.navigate(context, fixtures.url("pending-image.html"), { wait: "interactive" });
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			if (!await pendingSavesProblem()) {
				return "the page was not being saved when Escape was pressed";
			}
			await session.activate(context);
			await session.pressKey(context, ESCAPE);
			await sleep(LOADING_DELAY);
			if (await pendingSavesProblem()) {
				return "Escape did not cancel the save";
			}
			// without the image that blocks it, the same tab has to be saved
			await session.evaluate(context, "document.querySelector(\"#pending\").remove()");
			await session.activate(context);
			await session.dispatch("save-page");
			await waitForDownload(session.downloadDir);
		} finally {
			await session.closeTab(context);
		}
	});

	for (const [testName, closed, leavePage] of [
		["a page left during its upload is uploaded to the end", false, context => session.navigate(context, fixtures.url("rich.html"))],
		["a page is uploaded to the end when its tab is closed", true, context => session.closeTab(context)]
	]) {
		await test(testName, async () => {
			let uploading, uploaded, contextClosed;
			const server = createServer((request, response) => {
				response.setHeader("access-control-allow-origin", "*");
				response.setHeader("access-control-allow-headers", "*");
				response.setHeader("access-control-allow-methods", "*");
				request.resume();
				if (request.method == "PUT") {
					uploading = true;
					setTimeout(() => {
						uploaded = !response.destroyed;
						response.writeHead(201).end();
					}, UPLOAD_DELAY);
				} else {
					response.writeHead(request.method == "OPTIONS" ? 200 : 404).end();
				}
			});
			await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
			await session.closeTab(await session.importSettings({
				saveWithWebDAV: true,
				webDAVURL: "http://127.0.0.1:" + server.address().port + "/",
				webDAVUser: "user",
				webDAVPassword: "password"
			}));
			const context = await session.openTab(fixtures.url("simple.html"));
			try {
				await session.dispatch("save-page");
				if (!await waitUntil(() => uploading)) {
					return "the page was not uploaded";
				}
				await leavePage(context);
				contextClosed = closed;
				if (uploaded !== undefined) {
					return "the upload ended before the page was left";
				}
				if (!await waitUntil(() => uploaded !== undefined) || !uploaded) {
					return "the upload was interrupted";
				}
				await sleep(SETTLE_DELAY);
				return await pendingSavesProblem();
			} finally {
				if (!contextClosed) {
					await session.closeTab(context);
				}
				await session.closeTab(await session.importSettings({}));
				server.closeAllConnections();
				server.close();
			}
		});
	}

	if (process.env.SF_FAILED_SAVE_PROBE) {
		let failedContext;
		await test("a save whose capture throws leaves nothing pending", async () => {
			clearDownloads(session.downloadDir);
			failedContext = await session.openTab(fixtures.url("simple.html?sf-probe-throw"));
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			if (listDownloads(session.downloadDir).length) {
				return "the page was saved: this build does not throw on the marked URL";
			}
			return pendingSavesProblem();
		});

		await test("a second failed save of the same tab leaves nothing pending", async () => {
			await session.session.send("browsingContext.activate", { context: failedContext });
			await session.dispatch("save-page");
			await sleep(SETTLE_DELAY);
			return pendingSavesProblem();
		});

		await test("the same tab is saved once its capture works again", async () => {
			// the fragment is not a navigation: the content script and its state are kept
			clearDownloads(session.downloadDir);
			await session.session.send("browsingContext.activate", { context: failedContext });
			await session.evaluate(failedContext, "history.replaceState(null, \"\", \"simple.html\")");
			await session.dispatch("save-page");
			const savedPath = await waitForDownload(session.downloadDir).catch(() => undefined);
			await session.closeTab(failedContext);
			return savedPath ? undefined : "the page was not saved after the failed saves";
		});
	}

	async function waitUntil(condition) {
		const deadline = Date.now() + UPLOAD_TIMEOUT;
		while (!condition() && Date.now() < deadline) {
			await sleep(BADGE_POLL_DELAY);
		}
		return condition();
	}

	// the polyfill of the Chromium build has no getBadgeText, hence the native API there
	function readBadge(context, url) {
		return session.evaluate(context, "(async () => { " +
			"const action = globalThis.chrome && chrome.action ? chrome.action : browser.browserAction; " +
			"const tabs = await browser.tabs.query({}); " +
			"const tab = tabs.find(tab => (tab.url || tab.pendingUrl || \"\").startsWith(" + JSON.stringify(url) + ")); " +
			"return tab ? action.getBadgeText({ tabId: tab.id }) : \"no tab\"; })()");
	}
}
