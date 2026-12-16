// Level 3 spec: the OpenTimestamps proof of a page saved in a private window.
//
// The extension keeps a copy of every proof it makes, with the address and the title of the page
// (see proofs-page.spec.mjs). For a page of a private window this copy would be a record of the
// private browsing, on disk, listed in a page of the extension. So:
// - the proof file is saved next to the page as usual, and the extension keeps nothing;
// - when no file can be saved next to the page (a page downloaded by a link in its tab), there
//   would be no proof at all: the save says so, and no server is asked.
// A page saved in a normal window by the same browser is the control: its proof is kept.
//
// Firefox only, in a browser of its own started as for a user who allowed the extension in the
// private windows (see `privateBrowsing` in driver/session.mjs). In Chromium this setting reloads
// the extension and the session loses it; the code deciding is the same in the two extensions.
//
// The private window is opened by the extension API from a page of the extension, the way the
// rig can: a window opened by hand goes through the same tabs and the same save.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clearDownloads, listDownloads } from "../expect/saved-page.mjs";
import { readProof, startCalendar, sha256 } from "../expect/ots.mjs";

const OPTIONS_PAGE = "src/ui/pages/options.html";
const PROOF_SUFFIX = ".ots";
const HTML_FORMAT = { compressContent: false };
const FILES_TIMEOUT = 30000;
const QUIET_PERIOD = 1500;
const POLL_DELAY = 125;
const ERROR_TIMEOUT = 20000;
const WINDOW_TIMEOUT = 20000;
const NOT_SAVED_MESSAGE = "The proof file cannot be saved with this destination";
const ERROR_BAR_TEXT = "(() => { const bar = document.querySelector(\"singlefile-error-bar\"); return bar && bar.shadowRoot ? bar.shadowRoot.textContent : \"\"; })()";
const KEPT_PROOFS = "browser.runtime.sendMessage({ method: \"proofs.getProofs\" }).then(proofs => JSON.stringify(proofs))";

export const name = "proof-private";
export const level = 3;

export async function run({ session: mainSession, fixtures, test }) {
	if (mainSession.browserName != "firefox") {
		return;
	}
	let session;
	try {
		session = await mainSession.openVariant({ privateBrowsing: true });
	} catch (error) {
		await test("a browser allowing the extension in the private windows starts", async () => error.message);
		return;
	}
	const calendar = await startCalendar();
	const proofOptions = { ...HTML_FORMAT, addProof: true, proofMethod: "opentimestamps", proofCalendarUrls: [calendar.url] };
	let control;
	try {
		control = await session.openTab(session.singlefileURL(OPTIONS_PAGE));

		await test("the proof file of a page saved in a private window is saved and no copy is kept", async () => {
			await setOptions(proofOptions);
			const saved = await savePrivatePage("proof-private");
			if (saved.problem) {
				return saved.problem;
			}
			const pages = saved.names.filter(fileName => !fileName.endsWith(PROOF_SUFFIX));
			const proofs = saved.names.filter(fileName => fileName.endsWith(PROOF_SUFFIX));
			if (pages.length != 1 || proofs.length != 1 || proofs[0] != pages[0] + PROOF_SUFFIX) {
				return "expected a page and its proof, found " + JSON.stringify(saved.names);
			}
			const digest = sha256(readFileSync(join(session.downloadDir, pages[0]))).toString("hex");
			const proof = readProof(readFileSync(join(session.downloadDir, proofs[0])));
			if (proof.digest.toString("hex") != digest) {
				return "the proof holds the digest " + proof.digest.toString("hex") + ", the saved file has " + digest;
			}
			return saved.kept.length ? "the extension kept " + JSON.stringify(saved.kept) : undefined;
		});

		await test("a private page that cannot get a proof file says so and no server is asked", async () => {
			await setOptions({ ...proofOptions, backgroundSave: false });
			try {
				const saved = await savePrivatePage("proof-private-foreground", { expectedCount: 1, expectError: true });
				if (saved.problem) {
					return saved.problem;
				}
				const problems = [];
				if (saved.names.length != 1 || saved.names[0].endsWith(PROOF_SUFFIX)) {
					problems.push("expected the page alone, found " + JSON.stringify(saved.names));
				}
				if (!saved.errorText.includes(NOT_SAVED_MESSAGE)) {
					problems.push("the message is " + JSON.stringify(saved.errorText.replace(/\s+/g, " ").slice(-120)));
				}
				if (calendar.requests.length) {
					problems.push("the calendar was asked " + calendar.requests.length + " time(s)");
				}
				if (saved.kept.length) {
					problems.push("the extension kept " + JSON.stringify(saved.kept));
				}
				return problems.join("; ") || undefined;
			} finally {
				await setOptions({ ...proofOptions, backgroundSave: true });
			}
		});

		// without this, "no copy is kept" would also pass in a browser that keeps none at all
		await test("control: the same browser keeps the proof of a page saved in a normal window", async () => {
			await setOptions(proofOptions);
			clearDownloads(session.downloadDir);
			const context = await session.openTab(fixtures.titledURL("proof-private-control"));
			await session.dispatch("save-page");
			const names = await waitForFiles(2);
			await session.closeTab(context);
			const page = names.find(fileName => !fileName.endsWith(PROOF_SUFFIX));
			if (names.length != 2 || !page) {
				return "expected a page and its proof, found " + JSON.stringify(names);
			}
			const digest = sha256(readFileSync(join(session.downloadDir, page))).toString("hex");
			const kept = await waitFor(readKeptProofs, proofs => proofs.length, ERROR_TIMEOUT);
			return kept.length == 1 && kept[0].hash == digest ? undefined : "the extension kept " + JSON.stringify(kept);
		});
	} finally {
		await calendar.close();
		await session.close();
	}

	async function setOptions(options) {
		await session.closeTab(await session.importSettings(options));
	}

	// Saves a page displayed in a private window of its own, and closes the window. The save
	// applies to the window that has the focus, the one just opened.
	async function savePrivatePage(title, { expectedCount = 2, expectError = false } = {}) {
		const url = fixtures.titledURL(title);
		clearDownloads(session.downloadDir);
		calendar.requests.length = 0;
		const created = JSON.parse(await session.evaluate(control, "browser.windows.create({ incognito: true, url: " + JSON.stringify(url) + ", focused: true })" +
			".then(({ id, incognito }) => JSON.stringify({ id, incognito }), error => JSON.stringify({ error: error.message }))"));
		if (!created.incognito) {
			return { problem: "no private window was opened: " + JSON.stringify(created) };
		}
		try {
			const context = await waitFor(async () => {
				const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
				const found = contexts.find(context => context.url == url);
				return found && await session.evaluate(found.context, "document.readyState") == "complete" ? found.context : undefined;
			}, Boolean, WINDOW_TIMEOUT);
			if (!context) {
				return { problem: "the page did not load in the private window" };
			}
			const focused = JSON.parse(await session.evaluate(control, "browser.tabs.query({ lastFocusedWindow: true, active: true }).then(tabs => JSON.stringify(tabs.map(({ url, incognito }) => ({ url, incognito }))))"));
			if (focused.length != 1 || focused[0].url != url || !focused[0].incognito) {
				return { problem: "the private window does not have the focus, the active tab is " + JSON.stringify(focused) };
			}
			await session.dispatch("save-page");
			const names = await waitForFiles(expectedCount);
			const errorText = expectError
				? await waitFor(() => session.evaluate(context, ERROR_BAR_TEXT), Boolean, ERROR_TIMEOUT) || ""
				: await session.evaluate(context, ERROR_BAR_TEXT) || "";
			return { names, errorText, kept: await readKeptProofs() };
		} finally {
			await session.evaluate(control, "browser.windows.remove(" + created.id + ").then(() => \"\")");
		}
	}

	async function readKeptProofs() {
		return JSON.parse(await session.evaluate(control, KEPT_PROOFS));
	}

	async function waitForFiles(expectedCount) {
		const deadline = Date.now() + FILES_TIMEOUT;
		while (Date.now() < deadline && listDownloads(session.downloadDir).length < expectedCount) {
			await sleep(POLL_DELAY);
		}
		await sleep(QUIET_PERIOD);
		return listDownloads(session.downloadDir);
	}
}

async function waitFor(read, accept, timeout) {
	const deadline = Date.now() + timeout;
	let value = await read();
	while (!accept(value) && Date.now() < deadline) {
		await sleep(POLL_DELAY);
		value = await read();
	}
	return value;
}

function sleep(delay) {
	return new Promise(resolve => setTimeout(resolve, delay));
}
