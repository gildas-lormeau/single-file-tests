// Level 3 spec: an auto-settings rule whose regular expression is not valid.
//
// A rule starting with "regexp:" is typed by hand, and "regexp:*.example.com", written like a
// wildcard, cannot be compiled. Until 1.51.1 it was stored without a word and no page at all could
// be saved any more (SingleFile#2114). The options page now refuses it and says why. Such a rule can
// still come from imported settings: it is ignored when a page is saved, and marked in the list.
//
// Level 3 because everything but the save is read in SingleFile's options page.

import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";
import { sleep } from "../expect/autosave.mjs";

const OPTIONS_PAGE = "src/ui/pages/options.html";
const INVALID_RULE = "regexp:*.example.com";
const VALID_RULE = "regexp:.*\\.example\\.com";
const RULE_PROFILE = "__Default_Settings__";
const SETTLE_DELAY = 1000;

export const name = "invalid-rules";
export const level = 3;

export async function run({ session, fixtures, test }) {

	await test("an invalid regular expression is refused with an error, a valid one is added", async () => {
		await session.closeTab(await session.importSettings({}));
		const context = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
		try {
			await sleep(SETTLE_DELAY);
			await addRule(context, INVALID_RULE);
			const message = await read(context, "getComputedStyle(document.querySelector(\"#formConfirmContainer\")).display == \"none\" ? \"\" : document.querySelector(\"#confirmLabel\").textContent");
			const expectedMessage = await read(context, "browser.i18n.getMessage(\"optionsInvalidRuleError\")");
			if (!expectedMessage || !message.startsWith(expectedMessage) || message.length <= expectedMessage.length + 1) {
				return "the error displayed is " + JSON.stringify(message);
			}
			await read(context, "document.querySelector(\"#confirmButton\").click()");
			await sleep(SETTLE_DELAY);
			const typed = await read(context, "document.querySelector(\"#ruleUrlInput\").value");
			if (typed != INVALID_RULE) {
				return "the rule typed was lost, the field holds " + JSON.stringify(typed);
			}
			if ((await getRules(context)).length) {
				return "the invalid rule was added";
			}
			await addRule(context, VALID_RULE);
			const rules = await getRules(context);
			return rules.join() == VALID_RULE ? undefined : "the rules are " + JSON.stringify(rules);
		} finally {
			await session.closeTab(context);
		}
	});

	await test("an imported invalid rule is marked and does not prevent a page from being saved", async () => {
		await session.closeTab(await session.importSettings({}, { rules: [INVALID_RULE, VALID_RULE].map(url => ({ url, profile: RULE_PROFILE, autoSaveProfile: RULE_PROFILE })) }));
		const context = await session.openTab(session.singlefileURL(OPTIONS_PAGE));
		try {
			await sleep(SETTLE_DELAY);
			const marked = JSON.parse(await read(context, "JSON.stringify([...document.querySelectorAll(\".rule-invalid\")].map(element => element.textContent))"));
			if (marked.join() != INVALID_RULE) {
				return "the rules marked as invalid are " + JSON.stringify(marked);
			}
		} finally {
			await session.closeTab(context);
		}
		clearDownloads(session.downloadDir);
		const page = await session.openTab(fixtures.url("simple.html"));
		try {
			await session.dispatch("save-page");
			await waitForDownload(session.downloadDir);
		} finally {
			await session.closeTab(page);
			await session.closeTab(await session.importSettings({}));
		}
	});

	async function addRule(context, url) {
		await read(context, "(() => { const input = document.querySelector(\"#ruleUrlInput\"); input.value = " + JSON.stringify(url) + "; input.form.requestSubmit(); })()");
		await sleep(SETTLE_DELAY);
	}

	async function getRules(context) {
		return JSON.parse(await read(context, "browser.runtime.sendMessage({ method: \"config.getRules\" }).then(rules => JSON.stringify(rules.map(rule => rule.url)))"));
	}

	function read(context, expression) {
		return session.evaluate(context, expression);
	}
}
