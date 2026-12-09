// Level 2 spec: the rules a script gave to the browser are saved as the script wrote them.
//
// A rule inserted with insertRule, or held by a constructed stylesheet, exists nowhere in the
// markup: the capture reads it back from the browser, and the browser serializes a shorthand
// holding var() that a longhand partly overrides with empty longhands ("margin-top: ;"). The saved
// page then kept the longhand alone and lost the margins. The page script of SingleFile now keeps
// the text the script gave and the capture asks it for the rules (single-file-core, where the
// answer itself is tested).
//
// What only an extension can show is the crossing: the capture runs in the world of the content
// script, the text is kept in the world of the page, and the two talk through events. So the
// fixture is saved by the extension and the declarations are looked for in the saved file, for a
// <style> element, for the stylesheets adopted by the document and for the ones adopted by a
// closed shadow root. A rule a script changed after inserting it is the control: the text it was
// inserted with no longer describes it and must not be written.

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const FIXTURE = "inserted-rules.html";
// a saved page is compressed, so nothing separates the tokens
const SHORTHAND = "margin:var\\(--m\\)";
const CASES = [
	["inserted", "a rule inserted in a style element"],
	["adopted", "a rule of a stylesheet adopted by the document"],
	["adopted-inserted", "a rule inserted in a stylesheet adopted by the document"],
	["shadow-inserted", "a rule inserted in a stylesheet adopted by a shadow root"]
];

export const name = "inserted-rules";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let content;

	await test("the fixture is saved", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		await session.dispatch("save-page");
		content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		return getRule("inserted") ? undefined : "the saved page has no rule for the first paragraph";
	});

	for (const [id, label] of CASES) {
		await test(label + " keeps its shorthand", async () => {
			const rule = getRule(id);
			if (!rule) {
				return "the rule is missing from the saved page";
			}
			return new RegExp(SHORTHAND).test(rule) ? undefined : "the shorthand is missing: " + rule;
		});
	}

	await test("a rule changed after its insertion is saved as the browser reads it", async () => {
		const rule = getRule("changed");
		if (!rule) {
			return "the rule is missing from the saved page";
		}
		return (/margin-left:9px/.test(rule) ? undefined : "the value set by the script is missing: " + rule)
			|| (/margin-left:5px/.test(rule) ? "the rule is saved as it was inserted: " + rule : undefined);
	});

	function getRule(id) {
		const match = content && content.match(new RegExp("#" + id + "\\{[^}]*\\}"));
		return match && match[0];
	}
}
