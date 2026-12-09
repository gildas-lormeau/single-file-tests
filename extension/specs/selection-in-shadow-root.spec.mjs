// Level 2 spec: a selection made with the mouse inside a shadow root, saved with "Save selection".
//
// It needs the real pointer because the two browsers disagree on what a script may then read.
// Firefox hands the range as it is, inside the shadow root. Chromium hides it: the classic selection
// API answers with a collapsed range on the parent of the host, and only getComposedRanges(), given
// the shadow root, tells where the selection is. A range written by a script would be handed back
// as written in both, and would test neither.
//
// Before the fix the two failed differently. In Firefox the selected paragraph was marked and none
// of its ancestors above the shadow root were, so everything was pruned and the saved page was
// empty. In Chromium no selection was found at all, and the area picker opened instead of the save.

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const RESPONSE_TIMEOUT = 30000;
const VIEWPORT = { width: 1000, height: 700 };
const DRAG_STEP_DURATION = 100;
const SELECTED_TEXT = "SHADOW_SELECTED";
const PAGE_SELECTED_TEXT = "LIGHT_BEFORE";
const PAGE_UNSELECTED_TEXT = "LIGHT_AFTER";
const UNSELECTED_TEXTS = ["LIGHT_BEFORE", "LIGHT_AFTER", "SHADOW_FIRST", "SHADOW_LAST", "SLOTTED", "OUTER_FIRST", "OUTER_LAST"];
const SHADOW_DECLARATION = /color:\s*rgb\(0,\s*128,\s*0\)/;
const MODES = [
	["open", "an open shadow root"],
	["closed", "a closed shadow root"],
	["nested", "a shadow root inside another one"]
];

// what follows the paragraph, see the fixture
const POSITIONS = [
	["", "before a slotted element"],
	["inner", "before a paragraph of the shadow root"],
	["last", "at the end of the shadow root"]
];

export const name = "selection-in-shadow-root";
export const level = 2;

export async function run({ session, fixtures, test }) {
	for (const [mode, label] of MODES) {
		let context, content;

		await test("a selection made in " + label + " is saved", async () => {
			clearDownloads(session.downloadDir);
			context = await session.openTab(fixtures.url("shadow-selection.html?mode=" + mode));
			await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
			const selectedText = await selectTarget(session, context);
			if (!selectedText.includes(SELECTED_TEXT)) {
				return "the drag selected " + JSON.stringify(selectedText) + " instead of the paragraph";
			}
			await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
			content = readSavedPage(await waitForDownload(session.downloadDir));
			return content.includes(SELECTED_TEXT) ? undefined : "the selected paragraph is not in the saved page";
		});

		await test("nothing else of the page is saved with it (" + mode + ")", async () => {
			if (!content) {
				return "nothing was saved to inspect";
			}
			const found = UNSELECTED_TEXTS.filter(text => content.includes(text));
			return found.length ? "saved although not selected: " + found.join(", ") : undefined;
		});

		await test("the stylesheet of the shadow root is saved with it (" + mode + ")", async () => {
			if (!content) {
				return "nothing was saved to inspect";
			}
			return SHADOW_DECLARATION.test(content) ? undefined : "the rule colouring the paragraph is not in the saved page";
		});

		await test("the page is left without the marks of the selection (" + mode + ")", async () => {
			if (!context) {
				return "no page was opened";
			}
			const marksCount = await session.evaluate(context, "window.countSelectionMarks()");
			return marksCount ? marksCount + " elements still carry the selection mark, the next save of a selection would include them" : undefined;
		});
	}

	// A range whose two ends are on the shadow root itself, around the paragraph. A script of the page
	// writes it (selectAllChildren, setBaseAndExtent), and both browsers hand it back as written. The
	// paragraph was marked, the host of the shadow root and its ancestors were not, because a shadow
	// root has no parent to climb to, and the saved page was empty.
	for (const [mode, label] of MODES) {
		await test("a range set on the root node of " + label + " is saved", async () => {
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url("shadow-selection.html?mode=" + mode));
			await session.evaluate(context, "(() => { const shadowRoot = window.targetElement.parentNode; const index = Array.from(shadowRoot.childNodes).indexOf(window.targetElement); getSelection().setBaseAndExtent(shadowRoot, index, shadowRoot, index + 1); })()");
			await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
			const content = readSavedPage(await waitForDownload(session.downloadDir));
			if (!content.includes(SELECTED_TEXT)) {
				return "the selected paragraph is not in the saved page";
			}
			const found = UNSELECTED_TEXTS.filter(text => content.includes(text));
			return found.length ? "saved although not selected: " + found.join(", ") : undefined;
		});
	}

	// A triple click on the paragraph. Firefox selects the paragraph and nothing else. Chromium puts
	// the end of the selection at the start of the next content displayed, with nothing of it
	// selected. When that content is outside the shadow root (a slotted element of the page, or what
	// follows the component), the two ends are in two trees, and the whole component was saved
	// instead of the paragraph. The end is now brought back into the shadow root when nothing is
	// selected between the shadow root and it.
	for (const [mode, label] of MODES) {
		for (const [position, positionLabel] of POSITIONS) {
			await test("a triple click in " + label + " saves the paragraph only (" + positionLabel + ")", async () => {
				clearDownloads(session.downloadDir);
				const context = await session.openTab(fixtures.url("shadow-selection.html?mode=" + mode + (position ? "&position=" + position : "")));
				await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
				const selectedText = await tripleClickTarget(session, context);
				if (!selectedText.includes(SELECTED_TEXT)) {
					return "the triple click selected " + JSON.stringify(selectedText) + " instead of the paragraph";
				}
				await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
				const content = readSavedPage(await waitForDownload(session.downloadDir));
				await session.closeTab(context);
				if (!content.includes(SELECTED_TEXT)) {
					return "the selected paragraph is not in the saved page";
				}
				const found = UNSELECTED_TEXTS.filter(text => content.includes(text));
				return found.length ? "saved although not selected: " + found.join(", ") : undefined;
			});
		}
	}

	// The other side of that rule: a selection dragged from the paragraph to the middle of a
	// paragraph of the page does select something outside the shadow root, and must keep it.
	await test("a selection from a shadow root into the page keeps the text selected in the page", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url("shadow-selection.html?mode=open&position=last"));
		await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
		const selectedText = await selectFromTargetToPage(session, context);
		if (!selectedText.trim()) {
			return "the drag selected nothing";
		}
		await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		if (!content.includes(SELECTED_TEXT)) {
			return "the text selected in the shadow root is not in the saved page";
		}
		return content.includes(PAGE_UNSELECTED_TEXT) ? undefined : "the text selected in the page is not in the saved page";
	});

	// A selection that starts in the page and ends inside a shadow root, as when the last thing
	// selected is a date drawn by a <relative-time> element (a file list on GitHub). The two ends are
	// in two trees, which a Range cannot hold: Firefox answers with a collapsed range at the end,
	// inside the shadow root, and only getComposedRanges() tells the two ends. Nothing was taken for
	// selected. The end is now moved after the host of the shadow root, so the page is saved from
	// the start of the selection to that element, whole.
	for (const [mode, label] of MODES) {
		await test("a selection from the page into " + label + " is saved", async () => {
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.url("shadow-selection.html?mode=" + mode));
			await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
			const selectedText = await selectFromPageToTarget(session, context);
			// Firefox reports only the part inside the shadow root here, Chromium only the part outside
			if (!selectedText.trim()) {
				return "the drag selected nothing";
			}
			await session.dispatch("save-selected-content", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
			const content = readSavedPage(await waitForDownload(session.downloadDir));
			if (!content.includes(PAGE_SELECTED_TEXT)) {
				return "the text selected in the page is not in the saved page";
			}
			if (!content.includes(SELECTED_TEXT)) {
				return "the text selected in the shadow root is not in the saved page";
			}
			return content.includes(PAGE_UNSELECTED_TEXT) ? "the text after the selection was saved" : undefined;
		});
	}
}

// Drags from the first paragraph of the page to the middle of the paragraph the fixture exposes,
// inside the shadow root.
async function selectFromPageToTarget(session, context) {
	const startRect = JSON.parse(await session.evaluate(context, "JSON.stringify(document.querySelector(\"p\").getBoundingClientRect())"));
	const endRect = JSON.parse(await session.evaluate(context, "JSON.stringify(window.targetElement.getBoundingClientRect())"));
	const startX = Math.round(startRect.left) + 1;
	const startY = Math.round(startRect.top + startRect.height / 2);
	const endX = Math.round(endRect.left) + 60;
	const endY = Math.round(endRect.top + endRect.height / 2);
	await session.session.send("input.performActions", {
		context,
		actions: [{
			type: "pointer",
			id: "mouse",
			parameters: { pointerType: "mouse" },
			actions: [
				{ type: "pointerMove", x: startX, y: startY },
				{ type: "pointerDown", button: 0 },
				{ type: "pointerMove", x: startX + 30, y: Math.round((startY + endY) / 2), duration: DRAG_STEP_DURATION },
				{ type: "pointerMove", x: endX, y: endY, duration: DRAG_STEP_DURATION },
				{ type: "pointerUp", button: 0 }
			]
		}]
	});
	return session.evaluate(context, "getSelection().toString()");
}

// Clicks three times on the paragraph the fixture exposes.
async function tripleClickTarget(session, context) {
	const rect = JSON.parse(await session.evaluate(context, "JSON.stringify(window.targetElement.getBoundingClientRect())"));
	const actions = [{ type: "pointerMove", x: Math.round(rect.left) + 20, y: Math.round(rect.top + rect.height / 2) }];
	for (let clickIndex = 0; clickIndex < 3; clickIndex++) {
		actions.push({ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 });
	}
	await session.session.send("input.performActions", {
		context,
		actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }]
	});
	return session.evaluate(context, "getSelection().toString()");
}

// Drags from the start of the paragraph the fixture exposes to the middle of the last paragraph
// of the page.
async function selectFromTargetToPage(session, context) {
	const startRect = JSON.parse(await session.evaluate(context, "JSON.stringify(window.targetElement.getBoundingClientRect())"));
	const endRect = JSON.parse(await session.evaluate(context, "JSON.stringify(document.querySelector(\"body > p:last-of-type\").getBoundingClientRect())"));
	const startX = Math.round(startRect.left) + 1;
	const startY = Math.round(startRect.top + startRect.height / 2);
	const endX = Math.round(endRect.left) + 60;
	const endY = Math.round(endRect.top + endRect.height / 2);
	await session.session.send("input.performActions", {
		context,
		actions: [{
			type: "pointer",
			id: "mouse",
			parameters: { pointerType: "mouse" },
			actions: [
				{ type: "pointerMove", x: startX, y: startY },
				{ type: "pointerDown", button: 0 },
				{ type: "pointerMove", x: startX + 30, y: Math.round((startY + endY) / 2), duration: DRAG_STEP_DURATION },
				{ type: "pointerMove", x: endX, y: endY, duration: DRAG_STEP_DURATION },
				{ type: "pointerUp", button: 0 }
			]
		}]
	});
	return session.evaluate(context, "getSelection().toString()");
}

// Drags across the paragraph the fixture exposes, and returns what the page then reports as
// selected. toString() tells the text in both browsers, whatever the ranges say.
async function selectTarget(session, context) {
	const rect = JSON.parse(await session.evaluate(context, "JSON.stringify(window.targetElement.getBoundingClientRect())"));
	const left = Math.round(rect.left) + 1;
	const y = Math.round(rect.top + rect.height / 2);
	await session.session.send("input.performActions", {
		context,
		actions: [{
			type: "pointer",
			id: "mouse",
			parameters: { pointerType: "mouse" },
			actions: [
				{ type: "pointerMove", x: left, y },
				{ type: "pointerDown", button: 0 },
				{ type: "pointerMove", x: left + Math.round(rect.width / 4), y, duration: DRAG_STEP_DURATION },
				{ type: "pointerMove", x: left + Math.round(rect.width / 2), y, duration: DRAG_STEP_DURATION },
				{ type: "pointerUp", button: 0 }
			]
		}]
	});
	return session.evaluate(context, "getSelection().toString()");
}
