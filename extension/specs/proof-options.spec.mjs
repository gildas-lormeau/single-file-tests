// Level 2 spec: the list "proof method" of the options page, under "add proof of existence".
//
// Enabling the proof sends a hash of every saved page to a third party, so the options page asks
// for a confirmation that names it. There are two of them now, Woleet and the OpenTimestamps
// servers, and the user must be asked about the one the hash will go to:
// - when the option is switched on, the text is the one of the method shown in the list;
// - when the method is changed while the option is on, the question is asked again for the new
//   method, and a refusal puts the previous method back, in the page and in the stored profile.
//
// The list stays usable while the option is off, so that the method can be chosen before the
// first confirmation.
//
// What the rig cannot do: open the list of a <select> with the pointer. The method is chosen by
// setting the value and firing the "change" event the list fires, which is what the page listens
// to (see clipboard-format.spec.mjs).
//
// Each test opens the options page again: it reads the profile when it loads.

const OPTIONS_PAGE = "src/ui/pages/options.html";
const OPTIONS_VIEWPORT = { width: 1200, height: 4000 };
const PROFILE_NAME = "__Default_Settings__";
const PROFILES_SELECT = "#profileNamesInput";
const METHOD_SELECT = "#proofMethodInput";
const ADD_PROOF_CHECKBOX = "#addProofInput";
const CONFIRM_BUTTON = "#confirmButton";
const CANCEL_BUTTON = "#cancelButton";
const CONFIRM_TEXT = "(() => document.getElementById(\"formConfirmContainer\").style.display == \"flex\" ? document.getElementById(\"confirmLabel\").textContent : \"\")()";
const WOLEET = "woleet";
const OPENTIMESTAMPS = "opentimestamps";
const WOLEET_CONFIRM_TEXT = "Woleet API";
const OPENTIMESTAMPS_CONFIRM_TEXT = "OpenTimestamps calendar servers";
const STORED_TIMEOUT = 10000;
const POLL_DELAY = 100;
const DEFAULT_PROFILE = { addProof: false, proofMethod: WOLEET };

export const name = "proof-options";
export const level = 2;

export async function run({ session, test }) {
	try {
		await test("the method of the stored profile is shown, Woleet by default", async () => {
			let options = await openOptionsPage(session, DEFAULT_PROFILE);
			const defaultMethod = await selectedMethod(session, options);
			await session.closeTab(options);
			options = await openOptionsPage(session, { addProof: false, proofMethod: OPENTIMESTAMPS });
			const storedMethod = await selectedMethod(session, options);
			await session.closeTab(options);
			return defaultMethod == WOLEET && storedMethod == OPENTIMESTAMPS ? undefined : "the page shows " + JSON.stringify([defaultMethod, storedMethod]);
		});

		await test("the method can be chosen while the option is off, with no question", async () => {
			const options = await openOptionsPage(session, DEFAULT_PROFILE);
			try {
				await selectMethod(session, options, OPENTIMESTAMPS);
				const stored = await waitForStored(session, options, profile => profile.proofMethod == OPENTIMESTAMPS);
				const question = await session.evaluate(options, CONFIRM_TEXT);
				if (question) {
					return "a confirmation is asked: " + JSON.stringify(question);
				}
				return stored ? undefined : "the method is not stored";
			} finally {
				await session.closeTab(options);
			}
		});

		await test("switching the option on asks about the method shown in the list", async () => {
			const problems = [];
			for (const [method, text] of [[WOLEET, WOLEET_CONFIRM_TEXT], [OPENTIMESTAMPS, OPENTIMESTAMPS_CONFIRM_TEXT]]) {
				const options = await openOptionsPage(session, { addProof: false, proofMethod: method });
				try {
					await session.click(options, ADD_PROOF_CHECKBOX);
					const question = await waitFor(() => session.evaluate(options, CONFIRM_TEXT), Boolean);
					if (!question.includes(text)) {
						problems.push("with " + method + " the question is " + JSON.stringify(question));
					}
					await session.click(options, CONFIRM_BUTTON);
					if (!await waitForStored(session, options, profile => profile.addProof && profile.proofMethod == method)) {
						problems.push("with " + method + " the option is not stored once confirmed");
					}
				} finally {
					await session.closeTab(options);
				}
			}
			return problems.join("; ") || undefined;
		});

		await test("changing the method while the option is on asks about the new method", async () => {
			const options = await openOptionsPage(session, { addProof: true, proofMethod: WOLEET });
			try {
				await selectMethod(session, options, OPENTIMESTAMPS);
				const question = await waitFor(() => session.evaluate(options, CONFIRM_TEXT), Boolean);
				if (!question.includes(OPENTIMESTAMPS_CONFIRM_TEXT)) {
					return "the question is " + JSON.stringify(question);
				}
				await session.click(options, CONFIRM_BUTTON);
				return await waitForStored(session, options, profile => profile.addProof && profile.proofMethod == OPENTIMESTAMPS) ? undefined : "the new method is not stored once confirmed";
			} finally {
				await session.closeTab(options);
			}
		});

		await test("a refusal puts the previous method back", async () => {
			const options = await openOptionsPage(session, { addProof: true, proofMethod: WOLEET });
			try {
				await selectMethod(session, options, OPENTIMESTAMPS);
				if (!await waitFor(() => session.evaluate(options, CONFIRM_TEXT), Boolean)) {
					return "no confirmation is asked";
				}
				await session.click(options, CANCEL_BUTTON);
				const shown = await waitFor(() => selectedMethod(session, options), method => method == WOLEET);
				if (shown != WOLEET) {
					return "the list still shows " + JSON.stringify(shown);
				}
				// the page stores the new method when the list changes, then the previous one again
				const stored = await waitForStored(session, options, profile => profile.addProof && profile.proofMethod == WOLEET);
				if (!stored) {
					return "the refused method is stored";
				}
				// it stays so: nothing writes the refused method afterwards
				await sleep(1000);
				return await waitForStored(session, options, profile => profile.proofMethod == WOLEET) ? undefined : "the refused method is stored after a while";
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
	// The confirmation is displayed over the page, at the height of the control that asks for it.
	// With every section open the page is taller than the viewport and the proof options are
	// below it (measured at y=5122 for a viewport of 4000): the buttons of the confirmation were
	// then outside the viewport, where the pointer cannot reach them. A user has the option on
	// screen when they click it, so the test scrolls to it first.
	await session.evaluate(context, "(() => { document.querySelector(" + JSON.stringify(ADD_PROOF_CHECKBOX) + ").scrollIntoView({ block: \"center\" }); return \"\"; })()");
	return context;
}

function selectedMethod(session, context) {
	return session.evaluate(context, "document.querySelector(" + JSON.stringify(METHOD_SELECT) + ").value");
}

async function selectMethod(session, context, method) {
	await session.evaluate(context, "(() => { const select = document.querySelector(" + JSON.stringify(METHOD_SELECT) + "); select.value = " + JSON.stringify(method)
		+ "; select.dispatchEvent(new Event(\"change\", { bubbles: true })); return \"\"; })()");
}

// the profile as the background holds it: the options page writes it asynchronously
async function waitForStored(session, context, accept) {
	const read = async () => JSON.parse(await session.evaluate(context, "browser.runtime.sendMessage({ method: \"config.getProfiles\" }).then(profiles => JSON.stringify(profiles[" + JSON.stringify(PROFILE_NAME) + "]))"));
	return accept(await waitFor(read, accept));
}

async function waitFor(read, accept) {
	const deadline = Date.now() + STORED_TIMEOUT;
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
