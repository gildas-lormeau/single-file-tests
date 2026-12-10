// Level 2 spec: "Save selection" inside a flex container that spaces its items with a gap.
//
// The elements written before a selection are hidden, not removed, so that the selection keeps its
// place for selectors and counters. A hidden element is still an item of its flex container, and
// the gap is counted between two items whatever their size: each element before the selection left
// one gap of blank above it. The content script now marks such a container, which only it can do
// since it takes the computed style, and the hidden items are taken out of the flow. In a grid the
// hidden items are left in the flow on purpose: they keep the selection in its cell.
//
// The mark is written by the code running in the page and read when the page is processed, so
// only a save made by the extension shows both ends.

import { waitForDownload, clearDownloads, readSavedPage, elementWithId } from "../expect/saved-page.mjs";

const RESPONSE_TIMEOUT = 30000;
const OUT_OF_FLOW_DECLARATION = /position:\s*absolute\s*!important/;
const CASES = [
	["flex", "a flex container with a gap", true],
	["grid", "a grid", false]
];

export const name = "selection-flex-gap";
export const level = 2;

export async function run({ session, fixtures, test }) {
	const context = await session.openTab(fixtures.url("flex-gap-selection.html"));
	try {
		for (const [caseName, label, outOfFlow] of CASES) {
			let content;

			await test("a selection in " + label + " is saved", async () => {
				clearDownloads(session.downloadDir);
				const selectedText = await session.evaluate(context, "window.selectFixtureText(" + JSON.stringify(caseName + "-target") + ")");
				const expectedText = caseName.toUpperCase() + "_SELECTED";
				if (selectedText != expectedText) {
					return "the fixture selected " + JSON.stringify(selectedText);
				}
				await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
				content = readSavedPage(await waitForDownload(session.downloadDir));
				return content.includes(expectedText) ? undefined : "the selected text is not in the saved page";
			});

			await test("the element before it is hidden and " + (outOfFlow ? "taken out of the flow" : "left in the flow") + " (" + caseName + ")", async () => {
				if (!content) {
					return "nothing was saved to inspect";
				}
				const startTag = elementWithId(content, caseName + "-before");
				if (!startTag) {
					return "the element before the selection is not in the saved page";
				}
				if (!/sf-unselected/.test(startTag)) {
					return "the element before the selection is not hidden: " + startTag;
				}
				if (OUT_OF_FLOW_DECLARATION.test(startTag) != outOfFlow) {
					return (outOfFlow ? "it still counts for a gap: " : "it left its cell: ") + startTag;
				}
			});

			await test("no mark is left in the saved page nor in the page (" + caseName + ")", async () => {
				if (!content) {
					return "nothing was saved to inspect";
				}
				if (/data-single-file-(flex-gap|selected-content|selected-text)/.test(content)) {
					return "a mark of the selection reached the saved page";
				}
				const marksCount = await session.evaluate(context, "window.countSelectionMarks()");
				return marksCount ? marksCount + " elements still carry a mark of the selection" : undefined;
			});
		}
	} finally {
		await session.closeTab(context);
	}
}
