// Level 2 spec: the destination "save to clipboard" and the ZIP formats exclude each other in
// the options page.
//
// The clipboard takes text, so a ZIP file cannot go there. The two could be selected together
// all the same, and the page was then written in the downloads directory without a word: the
// user had an empty clipboard and a file they did not ask for. The options page now disables
// the destination while a ZIP format is selected, moves the destination to the file system when
// a ZIP format is chosen, and shows the file system for a stored profile that holds both.
//
// What the rig cannot do:
// - grant the optional permission "clipboardWrite", which a click on the destination asks for.
//   The destination is therefore selected through the message the options page itself sends
//   to store a profile, and the content of the clipboard is never read;
// - open the list of a <select> with the pointer. The format is chosen by setting the value and
//   firing the "change" event the list fires, which is what the page listens to.
//
// Each test opens the options page again: it reads the profile when it loads.

import { basename } from "node:path";
import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";

const OPTIONS_PAGE = "src/ui/pages/options.html";
const OPTIONS_VIEWPORT = { width: 1200, height: 4000 };
const PROFILE_NAME = "__Default_Settings__";
const CLIPBOARD_RADIO = "#saveToClipboardInput";
const FILESYSTEM_RADIO = "#saveToFilesystemInput";
const FORMAT_SELECT = "#fileFormatSelectInput";
const PROFILES_SELECT = "#profileNamesInput";
const HTML_FORMAT = "html";
const ZIP_FORMAT = "zip";
const STORED_TIMEOUT = 10000;
const POLL_DELAY = 100;
const DEFAULT_PROFILE = { compressContent: false, selfExtractingArchive: true, extractDataFromPage: true, saveToClipboard: false };

export const name = "clipboard-format";
export const level = 2;

export async function run({ session, fixtures, test }) {
	try {
		await test("the clipboard cannot be chosen while a ZIP format is selected", async () => {
			const options = await openOptionsPage(session, { compressContent: false, saveToClipboard: false });
			try {
				// the control: the destination can be chosen with the HTML format
				const disabledWithHTML = await isDisabled(session, options, CLIPBOARD_RADIO);
				await selectFormat(session, options, ZIP_FORMAT);
				await waitForStored(session, options, profile => profile.compressContent);
				const disabledWithZIP = await waitFor(() => isDisabled(session, options, CLIPBOARD_RADIO), Boolean);
				const problems = [];
				if (disabledWithHTML) {
					problems.push("the destination is disabled with the HTML format");
				}
				if (!disabledWithZIP) {
					problems.push("the destination is enabled with the ZIP format");
				}
				return problems.join("; ") || undefined;
			} finally {
				await session.closeTab(options);
			}
		});

		await test("choosing a ZIP format while the clipboard is the destination moves the destination to the file system", async () => {
			const options = await openOptionsPage(session, { compressContent: false, saveToClipboard: true });
			try {
				// the control: the page does show the clipboard as the destination before the change
				if (!await isChecked(session, options, CLIPBOARD_RADIO)) {
					return "the clipboard is not the destination shown for the stored profile";
				}
				await selectFormat(session, options, ZIP_FORMAT);
				const stored = await waitForStored(session, options, profile => profile.compressContent && !profile.saveToClipboard);
				if (!stored) {
					return "the clipboard is still the stored destination with the ZIP format";
				}
				// back to HTML: the page must be written as a file, the clipboard was left for good
				await selectFormat(session, options, HTML_FORMAT);
				await waitForStored(session, options, profile => !profile.compressContent);
				const savedName = await saveFixture(session, fixtures);
				return savedName.endsWith(".html") ? undefined : "unexpected file: " + savedName;
			} finally {
				await session.closeTab(options);
			}
		});

		await test("a stored profile holding the clipboard and a ZIP format shows the file system", async () => {
			const options = await openOptionsPage(session, { compressContent: true, selfExtractingArchive: false, saveToClipboard: true });
			try {
				const problems = [];
				if (await isChecked(session, options, CLIPBOARD_RADIO)) {
					problems.push("the clipboard is shown as the destination");
				}
				if (!await isDisabled(session, options, CLIPBOARD_RADIO)) {
					problems.push("the clipboard can be chosen");
				}
				if (!await isChecked(session, options, FILESYSTEM_RADIO)) {
					problems.push("the file system is not shown as the destination");
				}
				// what the page shows is what a save does
				const savedName = await saveFixture(session, fixtures);
				if (!savedName.endsWith(".zip")) {
					problems.push("unexpected file: " + savedName);
				}
				return problems.join("; ") || undefined;
			} finally {
				await session.closeTab(options);
			}
		});
	} finally {
		await session.closeTab(await openOptionsPage(session, DEFAULT_PROFILE));
	}
}

// store the profile from an extension page, then load the options page, which reads it
async function openOptionsPage(session, profile) {
	const setup = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
	await session.evaluate(setup, "browser.runtime.sendMessage({ method: \"config.updateProfile\", profileName: " + JSON.stringify(PROFILE_NAME)
		+ ", profile: " + JSON.stringify(profile) + " }).then(() => \"\")");
	await session.closeTab(setup);
	const context = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
	await session.setViewport(context, OPTIONS_VIEWPORT.width, OPTIONS_VIEWPORT.height);
	await session.click(context, "#expandAllButton");
	// The page fills its controls after it asked the background for the profiles, later than
	// its load event: read before that, a control still has the state of the markup. The
	// list of the profiles is empty in the markup and filled in the same step as the controls.
	if (!await waitFor(() => session.evaluate(context, "document.querySelector(" + JSON.stringify(PROFILES_SELECT) + ").options.length > 0"), Boolean)) {
		throw new Error("the options page did not fill its controls within " + STORED_TIMEOUT + "ms");
	}
	return context;
}

async function selectFormat(session, context, format) {
	await session.evaluate(context, "(() => { const select = document.querySelector(" + JSON.stringify(FORMAT_SELECT) + "); select.value = " + JSON.stringify(format)
		+ "; select.dispatchEvent(new Event(\"change\", { bubbles: true })); return \"\"; })()");
}

// the profile as the background holds it: the options page writes it asynchronously
async function waitForStored(session, context, accept) {
	const read = async () => JSON.parse(await session.evaluate(context, "browser.runtime.sendMessage({ method: \"config.getProfiles\" }).then(profiles => JSON.stringify(profiles[" + JSON.stringify(PROFILE_NAME) + "]))"));
	return accept(await waitFor(read, accept));
}

function isDisabled(session, context, selector) {
	return session.evaluate(context, "document.querySelector(" + JSON.stringify(selector) + ").disabled");
}

function isChecked(session, context, selector) {
	return session.evaluate(context, "document.querySelector(" + JSON.stringify(selector) + ").checked");
}

async function saveFixture(session, fixtures) {
	const context = await session.openTab(fixtures.url("simple.html"));
	try {
		clearDownloads(session.downloadDir);
		await session.dispatch("save-page");
		return basename(await waitForDownload(session.downloadDir));
	} finally {
		await session.closeTab(context);
	}
}

async function waitFor(read, accept) {
	const deadline = Date.now() + STORED_TIMEOUT;
	let value = await read();
	while (!accept(value) && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
		value = await read();
	}
	return value;
}
