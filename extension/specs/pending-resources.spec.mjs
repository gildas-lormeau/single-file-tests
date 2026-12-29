// Level 2 spec: a save blocked by a resource that never comes can go on without it.
//
// SingleFile waits for the resources of the page as long as it takes, on purpose. When nothing has
// moved for 10 seconds it displays a bar at the top of the page, with a button that drops the
// downloads still pending. Until 1.51.1 there was no bar, and the save waited until it was cancelled.
//
// The page asks for an image the server never sends. It is opened without waiting for its end of
// loading, which never comes either.
//
// The bar is read in the page, where its shadow root is open, and the button is clicked with the
// real pointer: what could go wrong is a mask of SingleFile or of the page lying over it.
//
// In a batch of URLs nobody looks at the tabs, and SingleFile waits for the end of the loading of a
// page before it starts to save it. The page of the pending saves shows these saves as waiting,
// with a button of its own. That test reads SingleFile's own page, which makes it level 3.

import { waitForDownload, clearDownloads, listDownloads, readSavedPage, elementWithId } from "../expect/saved-page.mjs";
import { sleep } from "../expect/autosave.mjs";

const BAR_TAG_NAME = "singlefile-pending-resources-bar";
const BAR_TIMEOUT = 25000;
const PENDINGS_PAGE = "src/ui/pages/pendings.html";
const CONTINUE_BUTTONS_SELECTOR = ".result-status button";
const BATCH_TIMEOUT = 40000;
const POLL_DELAY = 250;
const QUIET_PERIOD = 3000;

export const name = "pending-resources";
export const level = 2;

export async function run({ session, fixtures, test }) {

	await test("the button of the bar saves the page without the resource that never comes", async () => {
		const context = await openBlockedSave();
		try {
			if (!await waitForBar(context)) {
				return "no bar was displayed";
			}
			if (listDownloads(session.downloadDir).length) {
				return "the page was saved before the click: the image did not block the save";
			}
			await clickInBar(context, "button");
			const content = readSavedPage(await waitForDownload(session.downloadDir));
			if (!(elementWithId(content, "photo") || "").includes("data:image/png")) {
				return "the image that was received is not in the saved page";
			}
			if (!elementWithId(content, "pending")) {
				return "the element of the missing image is not in the saved page";
			}
			if (content.includes(BAR_TAG_NAME)) {
				return "the bar is in the saved page";
			}
			return await barDisplayed(context) ? "the bar is still displayed after the save" : undefined;
		} finally {
			await session.closeTab(context);
		}
	});

	await test("closing the bar goes on waiting", async () => {
		const context = await openBlockedSave();
		try {
			if (!await waitForBar(context)) {
				return "no bar was displayed";
			}
			await clickInBar(context, ".close-button");
			await sleep(QUIET_PERIOD);
			if (await barDisplayed(context)) {
				return "the bar is still displayed";
			}
			return listDownloads(session.downloadDir).length ? "the page was saved" : undefined;
		} finally {
			await session.closeTab(context);
		}
	});

	await test("the button of the pending saves ends the wait of the pages of a batch", async () => {
		clearDownloads(session.downloadDir);
		const initialContexts = await getContexts();
		const urls = [fixtures.url("pending-image.html"), fixtures.url("pending.js")];
		const context = await session.openTab(session.singlefileURL(PENDINGS_PAGE));
		try {
			await session.evaluate(context, "browser.runtime.sendMessage({ method: \"downloads.saveUrls\", urls: " + JSON.stringify(urls) + " }).then(() => true)");
			if (!await waitForCount(context, CONTINUE_BUTTONS_SELECTOR, urls.length)) {
				return "the button is not displayed for the " + urls.length + " pages";
			}
			if (listDownloads(session.downloadDir).length) {
				return "a page was saved before the click: nothing blocked the batch";
			}
			await session.evaluate(context, "document.querySelectorAll(\"" + CONTINUE_BUTTONS_SELECTOR + "\").forEach(element => element.click())");
			// the page that never answered has nothing to save, the other one is saved with one click
			// even though SingleFile asks for the image again and has to give it up again
			if (!await waitForCount(context, ".no-result", 1)) {
				return "saves are still pending after the click";
			}
			const names = listDownloads(session.downloadDir);
			if (names.length != 1) {
				return "expected one file, got " + JSON.stringify(names);
			}
			const content = readSavedPage(await waitForDownload(session.downloadDir));
			return (elementWithId(content, "photo") || "").includes("data:image/png") ? undefined : "the image that was received is not in the saved page";
		} finally {
			// the tab of the page that never answered stays open, and its URL is still blank in Firefox
			for (const openedContext of await getContexts()) {
				if (!initialContexts.includes(openedContext)) {
					await session.closeTab(openedContext);
				}
			}
		}
	});

	async function getContexts() {
		const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
		return contexts.map(({ context }) => context);
	}

	async function waitForCount(context, selector, count) {
		const deadline = Date.now() + BATCH_TIMEOUT;
		while (Date.now() < deadline) {
			if (await session.evaluate(context, "document.querySelectorAll(\"" + selector + "\").length") == count) {
				return true;
			}
			await sleep(POLL_DELAY);
		}
		return false;
	}

	async function openBlockedSave() {
		clearDownloads(session.downloadDir);
		const { context } = await session.session.send("browsingContext.create", { type: "tab" });
		await session.navigate(context, fixtures.url("pending-image.html"), { wait: "interactive" });
		await session.dispatch("save-page");
		return context;
	}

	function barDisplayed(context) {
		return session.evaluate(context, "Boolean(document.querySelector(\"" + BAR_TAG_NAME + "\"))");
	}

	async function waitForBar(context) {
		const deadline = Date.now() + BAR_TIMEOUT;
		while (Date.now() < deadline) {
			if (await barDisplayed(context)) {
				return true;
			}
			await sleep(POLL_DELAY);
		}
		return false;
	}

	async function clickInBar(context, selector) {
		const [x, y] = JSON.parse(await session.evaluate(context, "(() => { " +
			"const element = document.querySelector(\"" + BAR_TAG_NAME + "\").shadowRoot.querySelector(\"" + selector + "\"); " +
			"const { x, y, width, height } = element.getBoundingClientRect(); " +
			"return JSON.stringify([Math.round(x + width / 2), Math.round(y + height / 2)]); })()"));
		await session.session.send("input.performActions", {
			context,
			actions: [{
				type: "pointer",
				id: "mouse",
				parameters: { pointerType: "mouse" },
				actions: [{ type: "pointerMove", x, y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]
			}]
		});
	}
}
