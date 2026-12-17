// Level 2 spec: the page "Proofs of existence" lists the OpenTimestamps proofs the extension made
// and keeps, completes them, gives them back and finds the proof of a file.
//
// A proof is pending when it is made: it only says that calendar servers promised to put a value
// in a Bitcoin block. The rest of the path exists a few hours later, and an extension cannot write
// it into a file already on disk. So the extension keeps a copy of each proof, and this page asks
// the servers for the rest when it opens (there is no timer: the extension has no "alarms"
// permission), for the proofs made more than one hour earlier, and for all of them on "Check
// now". For a page saved in the foreground or to another destination, the copy is the only proof
// there is, which makes giving it back the point of the page.
//
// The calendar is a local server (expect/ots.mjs) that has nothing more until confirm() is called,
// like a public one before the block. Each proof read here is executed by a reader that shares no
// code with the extension: the checks are on where it leads, not on what the page displays alone.
//
// A server that fails, is gone or does not answer must not cost the proof: it stays pending, the
// page names the server, and a later check completes it. Nothing else tells the user why a proof
// is still pending after a day.
//
// The public servers run on donations, and a proof whose server is gone stays pending for ever. So
// the automatic check does not ask again for a proof it asked for less than an hour ago, or less
// than a day ago once the proof is older than a day, and a check stops asking a server that failed
// three times. "Check now" is the user asking: it does not wait, but it also gives up on a server.
//
// The servers a proof names are only asked when they are in a list of patterns, such as
// "https://*.calendar.opentimestamps.org" for the public ones. Chromium writes the "*" of a host
// name as "%2A" when it parses an address, and no pattern matched there: the Manifest V3 extension
// could not complete any proof (single-file-core 1.32.0, found with a real proof). The other tests
// allow their calendar by its exact address, so one test allows it by a pattern only.
//
// What the rig cannot do:
// - open the file dialog of "Check a file...". The file is given to the hidden file input of the
//   page, which is what the dialog fills, and the "change" event it fires is dispatched;
// - answer the confirmation of "Remove all", a dialog of the browser. window.confirm is replaced
//   in the page for the test that accepts it and the one that refuses it.
//
// The proofs of the pages of private windows are not kept: see proof-private.spec.mjs.

import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clearDownloads, listDownloads } from "../expect/saved-page.mjs";
import { readProof, startCalendar, sha256, BLOCK_HEIGHT } from "../expect/ots.mjs";

const PROOFS_PAGE = "src/ui/pages/proofs.html";
const OPTIONS_PAGE = "src/ui/pages/options.html";
const PROOF_SUFFIX = ".ots";
const EXPORT_FILENAME = "singlefile-proofs.zip";
const HTML_FORMAT = { compressContent: false };
const TIMEOUT = 30000;
const QUIET_PERIOD = 1000;
const POLL_DELAY = 125;
const ROWS = "JSON.stringify(Array.from(document.querySelectorAll(\"#proofsTable .proof-row[data-hash]\")).map(row => ({ hash: row.dataset.hash, name: row.querySelector(\".proof-name\").textContent, " +
	"url: row.querySelector(\".proof-url\").textContent, state: row.querySelector(\".proof-state span\").textContent, matched: row.classList.contains(\"proof-match\") })))";
const PENDING_STATE = "pending";
const COMPLETE_STATE = "complete (Bitcoin block " + BLOCK_HEIGHT + ")";
const MATCH_TEXT = "This file matches the proof made on";
const NO_MATCH_TEXT = "No proof matches this file";
const NO_PROOFS_TEXT = "No proofs";
const ZIP_SIGNATURE = "PK";
const DATABASE_NAME = "single-file-proofs";
const STORE_NAME = "proofs";
const HOUR = 60 * 60 * 1000;
const AGE_SHIFT = 2 * HOUR;
const DAY_SHIFT = 25 * HOUR;
const MAX_SERVER_FAILURES = 3;
const COPIES = 5;
const WILDCARD_CALENDAR_HOSTNAME = "calendar.localhost";
const WILDCARD_CALENDAR_PATTERN = "http://*.localhost:";
const FAILURES_TEXT = "Some servers could not be asked";
// single-file-core gives up on a request after 15 seconds
const REQUEST_TIMEOUT = 15000;
const UNANSWERED_TIMEOUT = REQUEST_TIMEOUT + 15000;

export const name = "proofs-page";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let upgradeResponse;
	const calendar = await startCalendar({ getUpgradeResponse: () => upgradeResponse });
	const proofOptions = { ...HTML_FORMAT, addProof: true, proofMethod: "opentimestamps", proofCalendarUrls: [calendar.url] };
	let sequence = 0, firstPage, secondPage;
	try {
		await session.closeTab(await session.importSettings(proofOptions));
		await clearProofs();

		await test("a saved page is listed with its title, its address and the pending state", async () => {
			firstPage = await savePage();
			const proofs = await openProofsPage();
			try {
				const rows = await waitForRows(proofs, rows => rows.length == 1);
				if (rows.length != 1) {
					return "expected one proof, the page lists " + JSON.stringify(rows);
				}
				const [row] = rows;
				const problems = [];
				if (row.hash != firstPage.digest) {
					problems.push("the proof listed is not the one of the saved file");
				}
				if (row.name != firstPage.title || row.url != firstPage.url) {
					problems.push("the row shows " + JSON.stringify([row.name, row.url]));
				}
				if (row.state != PENDING_STATE) {
					problems.push("the state is " + JSON.stringify(row.state));
				}
				return problems.join("; ") || undefined;
			} finally {
				await session.closeTab(proofs);
			}
		});

		// A proof cannot be complete right after it is made, and each pending proof costs a request
		// per calendar: opening the page leaves the proofs of the last hour alone. A user who made
		// hundreds of them would otherwise send over a thousand requests for nothing.
		await test("opening the page asks nothing for a proof made a moment ago", async () => {
			calendar.upgradeRequests.length = 0;
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 1);
				await sleep(QUIET_PERIOD * 2);
				return calendar.upgradeRequests.length ? "the calendar was asked " + JSON.stringify(calendar.upgradeRequests.map(({ path }) => path)) : undefined;
			} finally {
				await session.closeTab(proofs);
			}
		});

		// the button is the way to ask for a proof of the last hour
		await test("\"Check now\" completes a proof made a moment ago once the calendar has the block", async () => {
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 1);
				calendar.confirm();
				await pressCheckButton(proofs);
				const rows = await waitForRows(proofs, rows => rows.length == 1 && rows[0].state == COMPLETE_STATE);
				if (rows[0].state != COMPLETE_STATE) {
					return "the state is " + JSON.stringify(rows[0].state);
				}
				// nothing is left to ask for
				const disabled = await waitFor(() => session.evaluate(proofs, "document.getElementById(\"checkButton\").disabled"), Boolean);
				return disabled ? undefined : "\"Check now\" is still enabled with no pending proof";
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("opening the page completes an older proof without a click", async () => {
			secondPage = await savePage();
			await ageProofs();
			calendar.upgradeRequests.length = 0;
			const proofs = await openProofsPage();
			try {
				const rows = await waitForRows(proofs, rows => rows.length == 2 && rows.every(row => row.state == COMPLETE_STATE));
				const expectedPath = "/timestamp/" + calendar.requests[calendar.requests.length - 1].message.toString("hex");
				if (!calendar.upgradeRequests.some(({ path }) => path == expectedPath)) {
					return "the calendar was asked " + JSON.stringify(calendar.upgradeRequests.map(({ path }) => path)) + ", expected " + expectedPath;
				}
				const errorText = await session.evaluate(proofs, "document.getElementById(\"errorLabel\").hidden ? \"\" : document.getElementById(\"errorLabel\").textContent");
				return rows.length == 2 && rows.every(row => row.state == COMPLETE_STATE) && !errorText ? undefined : "the states are " + JSON.stringify(rows.map(row => row.state)) + ", the error is " + JSON.stringify(errorText);
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("the proof downloaded from the page is the complete proof of the saved file", async () => {
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 2);
				clearDownloads(session.downloadDir);
				await session.click(proofs, "#proofsTable .proof-row[data-hash=\"" + firstPage.digest + "\"] .proof-buttons button");
				const [fileName] = await waitForFiles(1);
				if (fileName != firstPage.fileName + PROOF_SUFFIX) {
					return "the downloaded file is " + JSON.stringify(fileName) + ", expected " + JSON.stringify(firstPage.fileName + PROOF_SUFFIX);
				}
				const proof = readProof(readFileSync(join(session.downloadDir, fileName)));
				if (proof.digest.toString("hex") != firstPage.digest) {
					return "the proof holds the digest " + proof.digest.toString("hex") + ", the saved file has " + firstPage.digest;
				}
				const roots = calendar.roots.map(root => root.toString("hex"));
				const blocks = proof.attestations.filter(attestation => attestation.height == BLOCK_HEIGHT);
				return blocks.length && blocks.every(attestation => roots.includes(attestation.message.toString("hex"))) ? undefined : "the proof does not lead to the block the calendar committed to";
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("\"Check a file...\" finds the proof of a saved page and tells when there is none", async () => {
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 2);
				await chooseFile(proofs, firstPage.bytes);
				const matchText = await waitFor(() => messageText(proofs), Boolean);
				const matchedRows = (await readRows(proofs)).filter(row => row.matched);
				const problems = [];
				if (!matchText.includes(MATCH_TEXT)) {
					problems.push("for a saved page the message is " + JSON.stringify(matchText));
				}
				if (matchedRows.length != 1 || matchedRows[0].hash != firstPage.digest) {
					problems.push("the row shown for the file is " + JSON.stringify(matchedRows.map(row => row.name)));
				}
				// one byte more: the file is no longer the one that was saved
				await chooseFile(proofs, Buffer.concat([firstPage.bytes, Buffer.from(" ")]));
				const noMatchText = await waitFor(() => messageText(proofs), text => text != matchText);
				if (!noMatchText.includes(NO_MATCH_TEXT)) {
					problems.push("for a modified page the message is " + JSON.stringify(noMatchText));
				}
				if ((await readRows(proofs)).some(row => row.matched)) {
					problems.push("a row is still shown for the modified page");
				}
				return problems.join("; ") || undefined;
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("\"Export all\" downloads the proofs in one ZIP file", async () => {
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 2);
				clearDownloads(session.downloadDir);
				await session.click(proofs, "#exportButton");
				const [fileName] = await waitForFiles(1);
				if (fileName != EXPORT_FILENAME) {
					return "the downloaded file is " + JSON.stringify(fileName);
				}
				const content = readFileSync(join(session.downloadDir, fileName)).toString("latin1");
				const missing = [firstPage, secondPage].map(page => Buffer.from(page.fileName + PROOF_SUFFIX).toString("latin1")).filter(entryName => !content.includes(entryName));
				return content.startsWith(ZIP_SIGNATURE) && !missing.length ? undefined : "the ZIP file does not hold " + JSON.stringify(missing);
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("a proof is removed with its button, and all of them only once confirmed", async () => {
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 2);
				// the first row is the most recent proof
				await session.click(proofs, "#proofsTable .proof-row[data-hash] .proof-buttons button:last-child");
				let rows = await waitForRows(proofs, rows => rows.length == 1);
				if (rows.length != 1 || rows[0].hash != firstPage.digest) {
					return "after removing the last proof the page lists " + JSON.stringify(rows.map(row => row.name));
				}
				await session.evaluate(proofs, "(() => { window.confirm = () => false; return \"\"; })()");
				await session.click(proofs, "#removeAllButton");
				await sleep(QUIET_PERIOD);
				rows = await readRows(proofs);
				if (rows.length != 1) {
					return "the proofs were removed without the confirmation";
				}
				await session.evaluate(proofs, "(() => { window.confirm = () => true; return \"\"; })()");
				await session.click(proofs, "#removeAllButton");
				rows = await waitForRows(proofs, rows => !rows.length);
				const emptyText = await session.evaluate(proofs, "document.getElementById(\"proofsTable\").textContent");
				return !rows.length && emptyText.includes(NO_PROOFS_TEXT) ? undefined : "after \"Remove all\" the page shows " + JSON.stringify(emptyText.slice(0, 80));
			} finally {
				await session.closeTab(proofs);
			}
		});

		await test("a server that fails is named, the proof stays pending and a later check completes it", async () => {
			await clearProofs();
			calendar.confirm();
			await savePage();
			upgradeResponse = { status: 503 };
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 1);
				await pressCheckButton(proofs);
				const errorText = await waitFor(() => errorLabelText(proofs), Boolean);
				let rows = await readRows(proofs);
				const problems = [];
				if (!errorText.includes(FAILURES_TEXT) || !errorText.includes(calendar.url)) {
					problems.push("the message is " + JSON.stringify(errorText));
				}
				if (rows.length != 1 || rows[0].state != PENDING_STATE) {
					problems.push("after the failure the page lists " + JSON.stringify(rows.map(row => row.state)));
				}
				upgradeResponse = undefined;
				await pressCheckButton(proofs);
				rows = await waitForRows(proofs, rows => rows.length == 1 && rows[0].state == COMPLETE_STATE);
				if (rows.length != 1 || rows[0].state != COMPLETE_STATE) {
					problems.push("once the server is back the state is " + JSON.stringify(rows.map(row => row.state)));
				}
				const lastErrorText = await errorLabelText(proofs);
				if (lastErrorText) {
					problems.push("the message is still displayed: " + JSON.stringify(lastErrorText));
				}
				return problems.join("; ") || undefined;
			} finally {
				upgradeResponse = undefined;
				await session.closeTab(proofs);
			}
		});

		await test("a server that is gone is named and the proof stays pending", async () => {
			await clearProofs();
			const goneCalendar = await startCalendar();
			await session.closeTab(await session.importSettings({ ...proofOptions, proofCalendarUrls: [goneCalendar.url] }));
			try {
				await savePage();
			} finally {
				await goneCalendar.close();
				await session.closeTab(await session.importSettings(proofOptions));
			}
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 1);
				await pressCheckButton(proofs);
				const errorText = await waitFor(() => errorLabelText(proofs), Boolean);
				const rows = await readRows(proofs);
				const problems = [];
				if (!errorText.includes(FAILURES_TEXT) || !errorText.includes(goneCalendar.url)) {
					problems.push("the message is " + JSON.stringify(errorText));
				}
				if (rows.length != 1 || rows[0].state != PENDING_STATE) {
					problems.push("the page lists " + JSON.stringify(rows.map(row => row.state)));
				}
				return problems.join("; ") || undefined;
			} finally {
				await session.closeTab(proofs);
			}
		});

		// the check must end: the button stays disabled while it runs, and a server holding the
		// request for ever would leave the page waiting with it
		await test("a server that does not answer is given up on, named, and the page can check again", async () => {
			await clearProofs();
			await savePage();
			upgradeResponse = { hang: true };
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == 1);
				await pressCheckButton(proofs);
				const errorText = await waitFor(() => errorLabelText(proofs), Boolean, UNANSWERED_TIMEOUT);
				const rows = await readRows(proofs);
				// the page shows the message, then reads the proofs again from the background before it
				// enables the button: a single read just after the message found it still disabled
				// (Firefox 162 on the CI, 2026-12-17), so the button is waited for
				const disabled = await waitFor(() => session.evaluate(proofs, "document.getElementById(\"checkButton\").disabled"), value => !value);
				const problems = [];
				if (!errorText.includes(FAILURES_TEXT) || !errorText.includes(calendar.url)) {
					problems.push("the message is " + JSON.stringify(errorText));
				}
				if (rows.length != 1 || rows[0].state != PENDING_STATE) {
					problems.push("the page lists " + JSON.stringify(rows.map(row => row.state)));
				}
				if (disabled) {
					problems.push("\"Check now\" is still disabled");
				}
				return problems.join("; ") || undefined;
			} finally {
				upgradeResponse = undefined;
				await session.closeTab(proofs);
			}
		});

		await test("opening the page asks at most once per hour for a proof, \"Check now\" does not wait", async () => {
			await clearProofs();
			calendar.confirm(false);
			await savePage();
			await ageProofs();
			const problems = [];
			if (await requestsOnOpening() != 1) {
				problems.push("the first opening asked " + calendar.upgradeRequests.length + " time(s), expected 1");
			}
			if (await requestsOnOpening() != 0) {
				problems.push("the second opening asked " + calendar.upgradeRequests.length + " time(s), expected 0");
			}
			if (await requestsOnOpening({ click: true }) != 1) {
				problems.push("\"Check now\" asked " + calendar.upgradeRequests.length + " time(s), expected 1");
			}
			if (await requestsOnOpening() != 0) {
				problems.push("the opening after \"Check now\" asked " + calendar.upgradeRequests.length + " time(s), expected 0");
			}
			await editProofs("record.lastCheckDate = Date.now() - " + (HOUR + 60000));
			if (await requestsOnOpening() != 1) {
				problems.push("an hour later the opening asked " + calendar.upgradeRequests.length + " time(s), expected 1");
			}
			return problems.join("; ") || undefined;
		});

		// the proof of the test before, now older than a day
		await test("opening the page asks at most once per day for a proof older than a day", async () => {
			await editProofs("record.date -= " + DAY_SHIFT + "; record.lastCheckDate = Date.now() - " + AGE_SHIFT);
			const problems = [];
			if (await requestsOnOpening() != 0) {
				problems.push("two hours after the last check the opening asked " + calendar.upgradeRequests.length + " time(s), expected 0");
			}
			await editProofs("record.lastCheckDate = Date.now() - " + DAY_SHIFT);
			if (await requestsOnOpening() != 1) {
				problems.push("a day after the last check the opening asked " + calendar.upgradeRequests.length + " time(s), expected 1");
			}
			return problems.join("; ") || undefined;
		});

		await test("a check stops asking a server that failed three times, and the next check asks it again", async () => {
			await clearProofs();
			calendar.confirm();
			await savePage();
			await copyProofs(COPIES - 1);
			upgradeResponse = { status: 503 };
			const proofs = await openProofsPage();
			try {
				await waitForRows(proofs, rows => rows.length == COPIES);
				calendar.upgradeRequests.length = 0;
				await pressCheckButton(proofs);
				const errorText = await waitFor(() => errorLabelText(proofs), Boolean);
				await waitFor(() => session.evaluate(proofs, "document.getElementById(\"checkButton\").disabled"), disabled => !disabled);
				const problems = [];
				if (calendar.upgradeRequests.length != MAX_SERVER_FAILURES) {
					problems.push("the failing server was asked " + calendar.upgradeRequests.length + " time(s) for " + COPIES + " proofs, expected " + MAX_SERVER_FAILURES);
				}
				if (!errorText.includes(FAILURES_TEXT) || errorText.split(calendar.url).length != 2) {
					problems.push("the message is " + JSON.stringify(errorText));
				}
				upgradeResponse = undefined;
				await pressCheckButton(proofs);
				const rows = await waitForRows(proofs, rows => rows.length == COPIES && rows.every(row => row.state == COMPLETE_STATE));
				if (!rows.every(row => row.state == COMPLETE_STATE)) {
					problems.push("once the server is back the states are " + JSON.stringify(rows.map(row => row.state)));
				}
				return problems.join("; ") || undefined;
			} finally {
				upgradeResponse = undefined;
				await session.closeTab(proofs);
			}
		});

		await test("a server allowed by a pattern with a wildcard is asked", async () => {
			await clearProofs();
			const namedCalendar = await startCalendar({ hostname: WILDCARD_CALENDAR_HOSTNAME });
			try {
				await session.closeTab(await session.importSettings({ ...proofOptions, proofCalendarUrls: [namedCalendar.url] }));
				await savePage();
				// the proof keeps the address it was made with: the pattern replaces it
				await editProofs("record.calendarUrls = [" + JSON.stringify(WILDCARD_CALENDAR_PATTERN + namedCalendar.port) + "]");
				namedCalendar.confirm();
				const proofs = await openProofsPage();
				try {
					await waitForRows(proofs, rows => rows.length == 1);
					await pressCheckButton(proofs);
					const rows = await waitForRows(proofs, rows => rows.length == 1 && rows[0].state == COMPLETE_STATE);
					const errorText = await errorLabelText(proofs);
					return rows.length == 1 && rows[0].state == COMPLETE_STATE ? undefined : "the state is " + JSON.stringify(rows.map(row => row.state)) + ", the message is " + JSON.stringify(errorText);
				} finally {
					await session.closeTab(proofs);
				}
			} finally {
				await namedCalendar.close();
				await session.closeTab(await session.importSettings(proofOptions));
			}
		});
	} finally {
		await clearProofs();
		await session.closeTab(await session.importSettings({}));
		await calendar.close();
	}

	async function savePage() {
		sequence++;
		const title = "proofs-page-" + sequence;
		const url = fixtures.titledURL(title);
		clearDownloads(session.downloadDir);
		const context = await session.openTab(url);
		await session.dispatch("save-page");
		const names = await waitForFiles(2);
		await session.closeTab(context);
		const fileName = names.find(name => !name.endsWith(PROOF_SUFFIX));
		if (names.length != 2 || !fileName) {
			throw new Error("expected a page and its proof, found " + JSON.stringify(names));
		}
		const bytes = readFileSync(join(session.downloadDir, fileName));
		return { title, url, fileName, bytes, digest: sha256(bytes).toString("hex") };
	}

	async function waitForFiles(expectedCount) {
		const deadline = Date.now() + TIMEOUT;
		while (Date.now() < deadline && listDownloads(session.downloadDir).length < expectedCount) {
			await sleep(POLL_DELAY);
		}
		await sleep(QUIET_PERIOD);
		return listDownloads(session.downloadDir);
	}

	function openProofsPage() {
		return session.openTab(session.singlefileURL(PROOFS_PAGE));
	}

	async function clearProofs() {
		const context = await openProofsPage();
		await session.evaluate(context, "browser.runtime.sendMessage({ method: \"proofs.clear\" }).then(() => \"\")");
		await session.closeTab(context);
	}

	// Makes the kept proofs two hours older.
	function ageProofs() {
		return editProofs("record.date -= " + AGE_SHIFT);
	}

	// Changes each kept proof with a statement on `record`. Nothing in the extension changes the
	// date of a proof or the date it was last asked for, so they are written in its database,
	// which the pages of the extension share with the background. The page used is not the page
	// "Proofs of existence": opening that one is what the tests measure.
	function editProofs(statement) {
		return writeProofs("store.openCursor().onsuccess = event => { const cursor = event.target.result; " +
			"if (cursor) { const record = cursor.value; " + statement + "; cursor.update(record); cursor.continue(); } };");
	}

	// Adds copies of the kept proofs, each under a hash of its own.
	function copyProofs(count) {
		return writeProofs("store.getAll().onsuccess = event => { for (let index = 0; index < " + count + "; index++) { " +
			"event.target.result.forEach(record => store.add(Object.assign({}, record, { hash: index.toString(16).padStart(64, \"0\"), title: record.title + \" copy \" + index }))); } };");
	}

	async function writeProofs(statements) {
		const context = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
		await session.evaluate(context, "new Promise((resolve, reject) => { const request = indexedDB.open(" + JSON.stringify(DATABASE_NAME) + "); request.onerror = () => reject(request.error); " +
			"request.onsuccess = () => { const transaction = request.result.transaction(" + JSON.stringify(STORE_NAME) + ", \"readwrite\"); " +
			"const store = transaction.objectStore(" + JSON.stringify(STORE_NAME) + "); " + statements + " " +
			"transaction.oncomplete = () => { request.result.close(); resolve(\"\"); }; transaction.onerror = () => reject(transaction.error); }; })");
		await session.closeTab(context);
	}

	// The number of requests the calendar received because the page was opened, or because "Check
	// now" was pressed in it when `click` is set. The page is given the time to ask.
	async function requestsOnOpening({ click = false } = {}) {
		calendar.upgradeRequests.length = 0;
		const proofs = await openProofsPage();
		try {
			await waitForRows(proofs, rows => rows.length > 0);
			await sleep(QUIET_PERIOD * 2);
			if (click) {
				calendar.upgradeRequests.length = 0;
				await pressCheckButton(proofs);
				await sleep(QUIET_PERIOD * 2);
			}
			return calendar.upgradeRequests.length;
		} finally {
			await session.closeTab(proofs);
		}
	}

	async function readRows(context) {
		return JSON.parse(await session.evaluate(context, ROWS));
	}

	function waitForRows(context, accept) {
		return waitFor(() => readRows(context), accept);
	}

	// Presses "Check now" once the button can be pressed. The page checks by itself when it
	// opens, and the button is disabled for that time, even when there is nothing to ask for: a
	// press sent then does nothing (seen on a CI runner, where the test went on with no check
	// made). A press is also ignored while another check runs.
	async function pressCheckButton(context) {
		await waitFor(() => session.evaluate(context, "document.getElementById(\"checkButton\").disabled"), disabled => !disabled);
		await session.click(context, "#checkButton");
	}

	function errorLabelText(context) {
		return session.evaluate(context, "document.getElementById(\"errorLabel\").hidden ? \"\" : document.getElementById(\"errorLabel\").textContent");
	}

	function messageText(context) {
		return session.evaluate(context, "document.getElementById(\"messageLabel\").hidden ? \"\" : document.getElementById(\"messageLabel\").textContent");
	}

	async function chooseFile(context, bytes) {
		await session.evaluate(context, "(() => { const bytes = Uint8Array.from(atob(" + JSON.stringify(bytes.toString("base64")) + "), character => character.charCodeAt(0)); " +
			"const transfer = new DataTransfer(); transfer.items.add(new File([bytes], \"page.html\")); const input = document.getElementById(\"fileInput\"); " +
			"input.files = transfer.files; input.dispatchEvent(new Event(\"change\", { bubbles: true })); return \"\"; })()");
	}
}

async function waitFor(read, accept, timeout = TIMEOUT) {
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
