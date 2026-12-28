// The popup's Generate résumé / cover letter: the same tailoring and cover letter a fill uploads, made for the tab's
// job and downloaded for the user to attach where autofill can't.
import { readFileSync } from "node:fs";
import type { Page, Worker } from "@playwright/test";
import { BASE, expect, seed, storage, test } from "./extension";

const JAKE = readFileSync("test/fixtures/latex/jake.tex");

/** The popup, acting on `url`'s tab as though opened over it. */
async function popupFor(page: Page, sw: Worker, url: string) {
  const tab = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0], url);
  await page.addInitScript((tab) => {
    chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
  }, tab);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/index.html`);
}

test("popup generates a cover letter and a tailored résumé for the tab's job, as downloads", async ({
  context,
  page,
  sw,
  mock,
}) => {
  test.setTimeout(90_000);
  await seed(sw, { settings: { resumeUpload: "tailor" } });
  const job = await context.newPage();
  await job.goto(BASE + "plain.html");
  await popupFor(page, sw, BASE + "plain.html");

  // No LaTeX résumé yet: only the cover letter can be made.
  const resume = page.getByRole("button", { name: "Generate résumé" });
  await expect(resume).toBeDisabled();
  await expect(page.getByRole("link", { name: "upload a LaTeX résumé" })).toBeVisible();

  const letter = page.waitForEvent("download");
  await page.getByRole("button", { name: "Generate cover letter" }).click();
  expect((await letter).suggestedFilename()).toBe("Ada_Lovelace_Cover_Letter.pdf");
  await expect(page.getByRole("button", { name: "Regenerate cover letter" })).toBeEnabled();
  await expect(page.locator(".made-doc")).toContainText("Written for this job");
  expect(mock.calls_("essay")).toHaveLength(1);
  expect(JSON.stringify(mock.calls_("essay")[0].payload)).toContain("Software Developer Co-op");

  // With the .tex uploaded, the résumé is tailored for the job; pressing again tailors anew.
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/documents`);
  await page.getByLabel("Résumé for AI tailoring (.tex)").setInputFiles({
    name: "jake.tex",
    mimeType: "text/x-tex",
    buffer: JAKE,
  });
  await expect.poll(() => storage(sw, "tailorResume"), { timeout: 30_000 }).toBeTruthy();
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/index.html`);
  const made = page.waitForEvent("download");
  await page.getByRole("button", { name: "Generate résumé" }).click();
  expect((await made).suggestedFilename()).toBe("Ada_Lovelace_Resume.pdf");
  await expect(page.locator(".made-doc").filter({ hasText: "Resume" })).toContainText("Tailored:");
  expect(mock.calls_("tailor")).toHaveLength(1);
  const again = page.waitForEvent("download");
  await page.getByRole("button", { name: "Regenerate résumé" }).click();
  await again;
  expect(mock.calls_("tailor")).toHaveLength(2);

  // Kept for the tab: a reopened popup offers both again.
  await page.reload();
  await expect(page.locator(".made-doc")).toHaveCount(2);
});

test("popup refuses to write for a page it can't read a job from", async ({ context, page, sw, mock }) => {
  await seed(sw);
  const blank = BASE + "blank.html";
  await context.route(blank, (r) => r.fulfill({ contentType: "text/html", body: "" }));
  await (await context.newPage()).goto(blank);
  await popupFor(page, sw, blank);
  await page.getByRole("button", { name: "Generate cover letter" }).click();
  await expect(page.getByRole("alert")).toContainText("No job description found on this page");
  expect(mock.calls_("essay")).toHaveLength(0);
});

test("pressing the button mid-generation cancels it: nothing is kept or downloaded, and it can be pressed again", async ({
  context,
  page,
  sw,
  mock,
}) => {
  await seed(sw);
  const job = await context.newPage();
  await job.goto(BASE + "plain.html");
  await popupFor(page, sw, BASE + "plain.html");
  let downloads = 0;
  page.on("download", () => downloads++);

  mock.delayMs = 3000;
  await page.getByRole("button", { name: "Generate cover letter" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Writing cover letter…" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel cover letter" }).click();
  await expect(page.getByRole("button", { name: "Generate cover letter" })).toBeEnabled();
  // Past the AI's reply: the cancelled letter never shows, downloads or stays in the tab's record.
  await page.waitForTimeout(4000);
  await expect(page.locator(".made-doc, .make-docs .err")).toHaveCount(0);
  expect(downloads).toBe(0);
  expect(await sw.evaluate(async () => Object.keys(await chrome.storage.session.get(null)))).not.toContainEqual(
    expect.stringMatching(/^madeLetter:/),
  );

  mock.delayMs = 0;
  const letter = page.waitForEvent("download");
  await page.getByRole("button", { name: "Generate cover letter" }).click();
  expect((await letter).suggestedFilename()).toBe("Ada_Lovelace_Cover_Letter.pdf");
});
