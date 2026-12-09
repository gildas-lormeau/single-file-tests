// Level 2 spec: a save of the selection that is cancelled leaves no trace in the page.
//
// "Save selection" marks the selected elements with an attribute before the capture starts, and
// the capture keeps what is marked. The marks were removed at the end of a save that completed
// only: after a save cancelled with Escape they stayed on the page, and the next save of a
// selection kept the content selected for the cancelled one as well.
//
// The profile delays the start of the capture, so that the cancellation arrives while the page is
// marked. The selection is made by a script, which both browsers hand back as written in the
// light DOM (selection-in-shadow-root covers the pointer and the shadow roots).

import { waitForDownload, clearDownloads, readSavedPage, listDownloads } from "../expect/saved-page.mjs";
import { sleep } from "../expect/autosave.mjs";

const FIXTURE = "simple.html";
const DELAY_PROFILE = { delayBeforeProcessing: 3 };
const DEFAULT_PROFILE = { delayBeforeProcessing: 0 };
const RESPONSE_TIMEOUT = 30000;
const POLL_DELAY = 100;
const POLL_TIMEOUT = 10000;
const SETTLE_DELAY = 4000;
const CANCELLED_TEXT = "styled by an external stylesheet";
const SAVED_TEXT = "FUNCTIONAL_FIXTURE_MARKER";
const COUNT_MARKS = "document.querySelectorAll('[data-single-file-selected-content]').length";
const PRESS_ESCAPE = "[\"keydown\", \"keyup\"].forEach(type => dispatchEvent(new KeyboardEvent(type, { key: \"Escape\", bubbles: true, cancelable: true })))";

export const name = "selection-cancel";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let context;

	await session.closeTab(await session.importSettings(DELAY_PROFILE));
	try {
		await test("a cancelled save of the selection leaves no mark in the page", async () => {
			clearDownloads(session.downloadDir);
			context = await session.openTab(fixtures.url(FIXTURE));
			await select("p.styled");
			await session.dispatch("save-selected-content");
			// the control: the page is marked while the capture waits, or a zero below would prove nothing
			if (!await waitForMarks(count => count > 0)) {
				return "the selection was never marked";
			}
			await session.evaluate(context, PRESS_ESCAPE);
			if (!await waitForMarks(count => count == 0)) {
				return await session.evaluate(context, COUNT_MARKS) + " elements still carry the mark of the cancelled selection";
			}
			await sleep(SETTLE_DELAY);
			const downloads = listDownloads(session.downloadDir);
			return downloads.length ? "the cancelled save wrote a file: " + downloads.join(", ") : undefined;
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
	}

	await test("the next save of a selection holds that selection only", async () => {
		if (!context) {
			return "no page was opened";
		}
		clearDownloads(session.downloadDir);
		await select("#marker");
		await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		return (content.includes(SAVED_TEXT) ? undefined : "the selected title is not in the saved page")
			|| (content.includes(CANCELLED_TEXT) ? "the paragraph selected for the cancelled save was saved too" : undefined);
	});

	if (context) {
		await session.closeTab(context);
	}

	function select(selector) {
		return session.evaluate(context, "getSelection().selectAllChildren(document.querySelector(" + JSON.stringify(selector) + "))");
	}

	async function waitForMarks(test) {
		for (let elapsed = 0; elapsed < POLL_TIMEOUT; elapsed += POLL_DELAY) {
			if (test(await session.evaluate(context, COUNT_MARKS))) {
				return true;
			}
			await sleep(POLL_DELAY);
		}
		return false;
	}
}
