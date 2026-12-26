import { test, expect } from "@playwright/test";
import { fixtureURL } from "../lib/fixtures-def.js";

// An archive whose page is corrupted must fail loudly: visible error message, no marker,
// no infinite "Please wait...".

test("corrupted archive shows the error message", async ({ page }) => {
	await page.goto(fixtureURL("archive-corrupted.html"));
	await expect(page.locator("#sfz-error-message")).toBeVisible();
	await expect(page.locator("#marker")).toHaveCount(0);
	await expect(page.locator("#sfz-wait-message")).toHaveCount(0);
});

// Until core 1.34.0 one damaged byte in an image lost the whole page when the file was opened from the
// disk, where the archive is read back from the text of the page and has one checksum for all of it.
test("archive with a damaged resource shows its page", async ({ page }) => {
	await page.goto(fixtureURL("archive-damaged-resource.html"));
	await expect(page.locator("#marker")).toBeVisible();
	await expect(page.locator("#sfz-error-message")).toHaveCount(0);
	await expect(page.locator("#sfz-wait-message")).toHaveCount(0);
});
