// Level 2 spec: with the proof method "OpenTimestamps", the option "add proof of existence" saves
// a proof file next to the page, named after the file of the page with the ".ots" suffix.
//
// A proof is only worth something if it is the proof of the file the user has. The official
// clients hash the file on disk and compare the result with the digest the proof holds: one byte
// added after the hash was computed (the BOM, in single-file-cli) and the proof verifies nothing.
// The extension computes the hash where the page is built and the proof is asked from the
// background, far from the code that writes the file. So every test reads the two files from the
// downloads directory and checks, for each format and each way of saving:
// - that the digest in the proof is the SHA-256 of the saved file, byte for byte;
// - that the proof leads from this digest to what the calendar server committed to.
//
// The calendar is a local server (expect/ots.mjs), given through the option "proofCalendarUrls",
// which has no control in the options page. The public servers are never asked.
//
// The proof file is only written where the page is downloaded by the background. With another
// destination, or a page downloaded by a link in its tab, nothing can be saved next to the page.
// The extension keeps a copy of every proof it makes (the page "Proofs of existence" lists them,
// see proofs-page.spec.mjs), and this copy is then the only one: the tests read it through the
// messages that page sends, and check it like a proof file.
//
// A server that fails or never answers costs the proof, not the page: the page is written first,
// and the failure is reported in its tab.
//
// A page opened in the annotation editor is not a saved file yet: the proof is asked when the page
// is saved from the editor, for the bytes written then, which hold the annotations.
//
// What the rig cannot do: answer the "Save as" dialog, so the second dialog that opens for the
// proof file when the file name is confirmed is not covered.

import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { clearDownloads, listDownloads } from "../expect/saved-page.mjs";
import { autoSaveHelpers, MODES, AUTO_SAVE_DELAY, SAVE_TIMEOUT } from "../expect/autosave.mjs";
import { readProof, startCalendar, sha256 } from "../expect/ots.mjs";

const PROOF_SUFFIX = ".ots";
const FILES_TIMEOUT = 45000;
const QUIET_PERIOD = 1500;
const POLL_DELAY = 125;
const ERROR_TIMEOUT = 20000;
const HTML_FORMAT = { compressContent: false };
const SELF_EXTRACTING_FORMAT = { compressContent: true, selfExtractingArchive: true, extractDataFromPage: true, password: "" };
const ZIP_FORMAT = { compressContent: true, selfExtractingArchive: false, password: "" };
const SUBFOLDER = "proofs";
const SUBFOLDER_TEMPLATE = SUBFOLDER + "/{page-title}.{filename-extension}";
const SAVED_PAGE_SCHEMES = ["http:", "https:", "file:"];
const ERROR_BAR_TEXT = "(() => { const bar = document.querySelector(\"singlefile-error-bar\"); return bar && bar.shadowRoot ? bar.shadowRoot.textContent : \"\"; })()";
const OPTIONS_PAGE = "src/ui/pages/options.html";
const NO_TIMESTAMP_MESSAGE = "no OpenTimestamps server gave a timestamp";
const EDITOR_PAGE = "editor.html";
// see editor-archive.spec.mjs for the title prefix and the save button
const EDITOR_TITLE_PREFIX = "[SingleFile] ";
const PRESS_SAVE_BUTTON = "document.querySelector(\".save-page-button\").dispatchEvent(new MouseEvent(\"mouseup\", { bubbles: true }))";
const EDITOR_TIMEOUT = 20000;
// single-file-core gives up on a request after 15 seconds
const UNANSWERED_TIMEOUT = 15000 + 15000;

export const name = "proof";
export const level = 2;

export async function run({ session, fixtures, test }) {
	const { configure, title, openAutoSavedPage, savedFiles } = autoSaveHelpers({ session, fixtures });
	let failing = false, silent = false;
	const calendar = await startCalendar({ getResponse: () => silent ? { hang: true } : failing ? { status: 503, body: "unavailable" } : {} });
	const proofOptions = { addProof: true, proofMethod: "opentimestamps", proofCalendarUrls: [calendar.url] };
	try {
		await test("a page saved as HTML gets a proof of the saved file", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions });
			return proofProblem(await savePage("proof-html"));
		});

		await test("the proof covers the BOM when the page is saved with one", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions, includeBOM: true });
			return proofProblem(await savePage("proof-bom"));
		});

		await test("a self-extracting ZIP file gets a proof of the saved file", async () => {
			await setOptions({ ...SELF_EXTRACTING_FORMAT, ...proofOptions });
			return proofProblem(await savePage("proof-sfz"));
		});

		await test("a ZIP file gets a proof of the saved file", async () => {
			await setOptions({ ...ZIP_FORMAT, ...proofOptions });
			return proofProblem(await savePage("proof-zip"));
		});

		// the browser renames the second file, and the proof has to follow the name it chose
		await test("the proof follows the page when the browser renames it", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions, filenameTemplate: "{page-title}.{filename-extension}" });
			const pageTitle = title("proof-renamed");
			const first = await savePage(pageTitle, { titled: true });
			const firstProblem = proofProblem(first);
			if (firstProblem) {
				return "first save: " + firstProblem;
			}
			const second = await savePage(pageTitle, { titled: true, keepDownloads: true, expectedCount: 4 });
			const pages = second.names.filter(fileName => !fileName.endsWith(PROOF_SUFFIX));
			if (pages.length != 2) {
				return "expected two pages, found " + JSON.stringify(second.names);
			}
			return pages.map(page => proofProblem({ names: [page, ...second.names.filter(fileName => fileName == page + PROOF_SUFFIX)] })).find(Boolean);
		});

		await test("the proof is saved in the folder of the page", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions, filenameTemplate: SUBFOLDER_TEMPLATE });
			const saved = await savePage("proof-folder");
			const problem = proofProblem(saved);
			if (problem) {
				return problem;
			}
			return saved.names.every(fileName => dirname(fileName) == SUBFOLDER) ? undefined : "expected the two files in " + SUBFOLDER + ", found " + JSON.stringify(saved.names);
		});

		await test("an auto-saved page gets a proof of the saved file", async () => {
			await configure(MODES.load, { ...HTML_FORMAT, ...proofOptions });
			calendar.requests.length = 0;
			const page = await openAutoSavedPage("proof");
			const saved = await savedFiles({ [page.title]: 2 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
			await session.closeTab(page.context);
			return saved.problem || proofProblem(saved);
		});

		// auto-save builds the file in the background, on a path of its own
		await test("an auto-saved self-extracting ZIP file gets a proof of the saved file", async () => {
			await configure(MODES.load, { ...SELF_EXTRACTING_FORMAT, ...proofOptions });
			calendar.requests.length = 0;
			const page = await openAutoSavedPage("proof-sfz");
			const saved = await savedFiles({ [page.title]: 2 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
			await session.closeTab(page.context);
			return saved.problem || proofProblem(saved);
		});

		await test("several tabs saved in one archive get a proof of the archive", async () => {
			await setOptions({ ...SELF_EXTRACTING_FORMAT, ...proofOptions });
			const tabs = [await session.openTab(fixtures.titledURL(title("proof-first")))];
			await closeOtherPages(tabs);
			tabs.push(await session.openTab(fixtures.titledURL(title("proof-second"))));
			clearDownloads(session.downloadDir);
			calendar.requests.length = 0;
			await session.dispatch("save-all-tabs-in-archive");
			const saved = await waitForFiles(2);
			for (const context of tabs) {
				await session.closeTab(context);
			}
			return proofProblem(saved);
		});

		await test("without the option no proof is saved and no server is asked", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions, addProof: false });
			const saved = await savePage("proof-off", { expectedCount: 1 });
			if (saved.names.length != 1 || saved.names[0].endsWith(PROOF_SUFFIX)) {
				return "expected the page alone, found " + JSON.stringify(saved.names);
			}
			return calendar.requests.length ? "the calendar was asked " + calendar.requests.length + " time(s)" : undefined;
		});

		await test("a server that fails is reported and the page is saved without a proof", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions });
			failing = true;
			try {
				const saved = await savePage("proof-failing", { expectedCount: 1, keepTab: true });
				const errorText = await waitForError(saved.context);
				await session.closeTab(saved.context);
				if (saved.names.length != 1 || saved.names[0].endsWith(PROOF_SUFFIX)) {
					return "expected the page alone, found " + JSON.stringify(saved.names);
				}
				return errorText.includes(NO_TIMESTAMP_MESSAGE) ? undefined : "the failure is not reported, the message is " + JSON.stringify(errorText);
			} finally {
				failing = false;
			}
		});

		// The page is written before the proof is asked, so a server holding the request cannot
		// cost the page. The save must still end, with the failure reported: in Chromium the
		// service worker waits for the proof all that time.
		await test("a server that does not answer is given up on: the page is saved and the failure reported", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions });
			silent = true;
			try {
				const saved = await savePage("proof-silent", { expectedCount: 1, keepTab: true });
				const errorText = await waitForError(saved.context, UNANSWERED_TIMEOUT);
				await session.closeTab(saved.context);
				const names = listDownloads(session.downloadDir);
				if (names.length != 1 || names[0].endsWith(PROOF_SUFFIX)) {
					return "expected the page alone, found " + JSON.stringify(names);
				}
				return errorText.includes(NO_TIMESTAMP_MESSAGE) ? undefined : "the failure is not reported, the message is " + JSON.stringify(errorText.replace(/\s+/g, " ").slice(-160));
			} finally {
				silent = false;
			}
		});

		// Safari and Firefox for Android always save this way: the page is downloaded by a link
		// in the tab, and the background cannot place a second file next to it. The proof is then
		// kept by the extension only, where the page "Proofs of existence" gives it back.
		for (const [label, format] of [["HTML", HTML_FORMAT], ["a self-extracting ZIP file", SELF_EXTRACTING_FORMAT]]) {
			await test("a page saved as " + label + " in the foreground has its proof kept by the extension", async () => {
				await setOptions({ ...format, ...proofOptions, backgroundSave: false });
				try {
					const saved = await savePage("proof-foreground", { expectedCount: 1, keepTab: true });
					const problem = saved.names.length == 1 && !saved.names[0].endsWith(PROOF_SUFFIX)
						? await keptProofProblem(readFileSync(join(session.downloadDir, saved.names[0])))
						: "expected the page alone, found " + JSON.stringify(saved.names);
					const errorText = await session.evaluate(saved.context, ERROR_BAR_TEXT) || "";
					await session.closeTab(saved.context);
					return problem || (errorText ? "an error is displayed: " + JSON.stringify(errorText) : undefined);
				} finally {
					await setOptions({ backgroundSave: true });
				}
			});
		}

		await test("with another destination the proof is kept by the extension", async () => {
			const webDAV = await startWebDAVStub();
			try {
				await setOptions({ ...HTML_FORMAT, ...proofOptions, saveWithWebDAV: true, webDAVURL: webDAV.url, webDAVUser: "user", webDAVPassword: "password" });
				clearDownloads(session.downloadDir);
				calendar.requests.length = 0;
				const context = await session.openTab(fixtures.titledURL(title("proof-webdav")));
				await session.dispatch("save-page");
				const deadline = Date.now() + FILES_TIMEOUT;
				while (Date.now() < deadline && !webDAV.uploads.length) {
					await sleep(POLL_DELAY);
				}
				if (!webDAV.uploads.length) {
					await session.closeTab(context);
					return "the page was not uploaded";
				}
				const problem = await keptProofProblem(webDAV.uploads[0].body);
				const errorText = await session.evaluate(context, ERROR_BAR_TEXT) || "";
				await session.closeTab(context);
				if (webDAV.uploads.some(({ path }) => path.endsWith(PROOF_SUFFIX)) || listDownloads(session.downloadDir).length) {
					return "a file was written beside the uploaded page: " + JSON.stringify([...webDAV.uploads.map(({ path }) => path), ...listDownloads(session.downloadDir)]);
				}
				return problem || (errorText ? "an error is displayed: " + JSON.stringify(errorText) : undefined);
			} finally {
				webDAV.close();
			}
		});

		for (const [label, format] of [["HTML", HTML_FORMAT], ["a self-extracting ZIP file", SELF_EXTRACTING_FORMAT]]) {
			await test("a page saved as " + label + " from the annotation editor gets a proof of the saved file", async () => {
				await setOptions({ ...format, ...proofOptions });
				const pageTitle = title("proof-editor");
				clearDownloads(session.downloadDir);
				calendar.requests.length = 0;
				await session.openTab(fixtures.titledURL(pageTitle));
				await session.dispatch("edit-and-save-page");
				const editor = await waitForEditor(pageTitle);
				try {
					if (!editor) {
						return "the editor did not display the page";
					}
					// opening the editor writes no file, so there is nothing to prove yet
					if (calendar.requests.length || listDownloads(session.downloadDir).length) {
						return "before the save from the editor, the calendar was asked " + calendar.requests.length + " time(s) and the files are " + JSON.stringify(listDownloads(session.downloadDir));
					}
					await session.evaluate(editor, PRESS_SAVE_BUTTON);
					const saved = await waitForFiles(2);
					const page = saved.names.find(fileName => !fileName.endsWith(PROOF_SUFFIX));
					return proofProblem(saved) || await keptProofProblem(readFileSync(join(session.downloadDir, page)));
				} finally {
					if (editor) {
						await session.closeTab(editor);
					}
					await closeOtherPages([]);
				}
			});
		}

		await test("the extension also keeps the proof of a page saved with its proof file", async () => {
			await setOptions({ ...HTML_FORMAT, ...proofOptions });
			const saved = await savePage("proof-kept");
			const page = saved.names.find(fileName => !fileName.endsWith(PROOF_SUFFIX));
			return proofProblem(saved) || await keptProofProblem(readFileSync(join(session.downloadDir, page)));
		});
	} finally {
		// the defaults again, auto-save options included
		await setOptions({ saveWithWebDAV: false });
		await calendar.close();
	}

	async function setOptions(options) {
		await session.closeTab(await session.importSettings(options));
	}

	async function savePage(label, { titled, keepDownloads, keepTab, expectedCount = 2 } = {}) {
		// a second save in the same folder is checked with the first: its files and what the
		// calendar committed to for it are kept
		if (!keepDownloads) {
			clearDownloads(session.downloadDir);
			calendar.requests.length = 0;
		}
		const context = await session.openTab(fixtures.titledURL(titled ? label : title(label)));
		await session.dispatch("save-page");
		const saved = await waitForFiles(expectedCount);
		if (!keepTab) {
			await session.closeTab(context);
		}
		return { ...saved, context };
	}

	// the files of the downloads directory once the expected number is there and nothing changes
	// any more; fewer files after the timeout are returned as they are, for the test to report
	async function waitForFiles(expectedCount) {
		const deadline = Date.now() + FILES_TIMEOUT;
		while (Date.now() < deadline && listDownloads(session.downloadDir).length < expectedCount) {
			await sleep(POLL_DELAY);
		}
		await sleep(QUIET_PERIOD);
		return { names: listDownloads(session.downloadDir) };
	}

	// the tab of the editor once it displays the page; the editor replaces the tab of the page or
	// opens next to it, depending on the browser
	async function waitForEditor(pageTitle) {
		const deadline = Date.now() + EDITOR_TIMEOUT;
		while (Date.now() < deadline) {
			const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
			const found = contexts.find(({ url }) => url.includes(EDITOR_PAGE));
			try {
				if (found && await session.evaluate(found.context, "document.title") == EDITOR_TITLE_PREFIX + pageTitle) {
					return found.context;
				}
				// eslint-disable-next-line no-unused-vars
			} catch (error) {
				// the editor is loading
			}
			await sleep(POLL_DELAY);
		}
	}

	async function waitForError(context, timeout = ERROR_TIMEOUT) {
		const deadline = Date.now() + timeout;
		let errorText = "";
		while (Date.now() < deadline && !errorText) {
			errorText = await session.evaluate(context, ERROR_BAR_TEXT) || "";
			if (!errorText) {
				await sleep(POLL_DELAY);
			}
		}
		return errorText;
	}

	// The proof the extension kept for these bytes: it is found by the hash of the file, holds its
	// digest and leads to the commitment of the calendar. It is stored once the calendar answered,
	// after the page is written, hence the wait.
	async function keptProofProblem(fileBytes) {
		const digest = sha256(fileBytes).toString("hex");
		const context = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
		try {
			const deadline = Date.now() + ERROR_TIMEOUT;
			let keptProof;
			while (Date.now() < deadline && !keptProof) {
				const proofs = JSON.parse(await session.evaluate(context, "browser.runtime.sendMessage({ method: \"proofs.getProofs\" }).then(proofs => JSON.stringify(proofs))"));
				keptProof = proofs.find(({ hash }) => hash == digest);
				if (!keptProof) {
					await sleep(POLL_DELAY);
				}
			}
			if (!keptProof) {
				return "the extension keeps no proof of the saved file";
			}
			const { data } = JSON.parse(await session.evaluate(context, "browser.runtime.sendMessage({ method: \"proofs.getData\", id: " + JSON.stringify(keptProof.id) + " }).then(result => JSON.stringify(result))"));
			const proof = readProof(Buffer.from(data));
			if (proof.digest.toString("hex") != digest) {
				return "the kept proof holds the digest " + proof.digest.toString("hex") + ", the saved file has " + digest;
			}
			const commitments = calendar.requests.map(request => request.message.toString("hex"));
			const messages = proof.attestations.map(attestation => attestation.message.toString("hex"));
			return messages.length && messages.every(message => commitments.includes(message)) ? undefined : "the kept proof does not lead to what the calendar committed to";
		} finally {
			await session.closeTab(context);
		}
	}

	// A page and its proof: the proof is named after the page, holds the digest of the file and
	// leads to the commitment of the calendar.
	function proofProblem({ names }) {
		const proofs = names.filter(fileName => fileName.endsWith(PROOF_SUFFIX));
		const pages = names.filter(fileName => !fileName.endsWith(PROOF_SUFFIX));
		if (pages.length != 1 || proofs.length != 1) {
			return "expected one page and one proof, found " + JSON.stringify(names);
		}
		if (proofs[0] != pages[0] + PROOF_SUFFIX) {
			return "the proof " + JSON.stringify(basename(proofs[0])) + " is not named after the page " + JSON.stringify(basename(pages[0]));
		}
		let proof;
		try {
			proof = readProof(readFileSync(join(session.downloadDir, proofs[0])));
		} catch (error) {
			return "the proof cannot be read: " + error.message;
		}
		const digest = sha256(readFileSync(join(session.downloadDir, pages[0]))).toString("hex");
		if (proof.digest.toString("hex") != digest) {
			return "the proof holds the digest " + proof.digest.toString("hex") + ", the saved file has " + digest;
		}
		const commitments = calendar.requests.map(request => request.message.toString("hex"));
		const messages = proof.attestations.map(attestation => attestation.message.toString("hex"));
		if (!messages.length || messages.some(message => !commitments.includes(message))) {
			return "the proof does not lead to what the calendar committed to";
		}
	}

	// "all tabs" means the tabs of the spec only
	async function closeOtherPages(keptContexts) {
		const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
		for (const { context, url } of contexts) {
			if (!keptContexts.includes(context) && SAVED_PAGE_SCHEMES.some(scheme => url.startsWith(scheme))) {
				await session.closeTab(context);
			}
		}
	}
}

function sleep(delay) {
	return new Promise(resolve => setTimeout(resolve, delay));
}

// answers the HEAD probe of the client with 404, so that it uploads with PUT
function startWebDAVStub() {
	const uploads = [];
	const server = createServer((request, response) => {
		if (request.method == "PUT") {
			const chunks = [];
			request.on("data", chunk => chunks.push(chunk));
			request.on("end", () => {
				uploads.push({ path: decodeURIComponent(request.url), body: Buffer.concat(chunks) });
				response.writeHead(201).end();
			});
		} else {
			response.writeHead(404).end();
		}
	});
	return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
		url: "http://127.0.0.1:" + server.address().port + "/",
		uploads,
		close: () => server.close()
	})));
}
