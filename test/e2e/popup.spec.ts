// Which pages the popup offers to fill: every site, whatever it shows, and never one Chrome keeps extensions off.
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Page, Worker } from "@playwright/test";
import { BASE, expect, seed, test } from "./extension";

const popupUrl = (sw: Worker) => `chrome-extension://${new URL(sw.url()).host}/src/popup/index.html`;

/** The popup, over `tab` as it is now and becomes. In a window of its own: `tab` stays the shown one of its window. */
async function popupOver(context: BrowserContext, sw: Worker, tab: Page) {
  await tab.bringToFront();
  const id = await sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id!);
  const opened = context.waitForEvent("page");
  await sw.evaluate(() => void chrome.windows.create({ url: "about:blank" }));
  const popup = await opened;
  await popup.addInitScript((id) => {
    chrome.tabs.query = (async () => [await chrome.tabs.get(id)]) as unknown as typeof chrome.tabs.query;
  }, id);
  await popup.goto(popupUrl(sw));
  return {
    popup,
    host: popup.locator(".host"),
    fill: popup.getByRole("button", { name: "Fill this page" }),
    letter: popup.getByRole("button", { name: "Generate cover letter" }),
  };
}

const CANT = "AutoApply can't run on this page";

test.beforeEach(async ({ sw }) => {
  await seed(sw);
  // Setup, opened by the install, would be the tab shown.
  await sw.evaluate(async () => {
    const setup = await chrome.tabs.query({ url: chrome.runtime.getURL("src/options/index.html") + "*" });
    await chrome.tabs.remove(setup.map((t) => t.id!));
  });
});

for (const file of ["plain.html", "iframe-host.html", "job-form.html#/apply/12", "no-form.html"])
  test(`offers to fill a site: ${file}`, async ({ context, sw, page }) => {
    await page.goto(BASE + file);
    const { host, fill, letter } = await popupOver(context, sw, page);
    await expect(host).toHaveText("localhost");
    await expect(fill).toBeEnabled();
    await expect(letter).toBeEnabled();
  });

for (const url of ["chrome://version", "the extension's own page"])
  test(`doesn't offer to fill ${url}`, async ({ context, sw, page }) => {
    await page.goto(url.startsWith("chrome:") ? url : popupUrl(sw).replace("popup", "options"));
    const { host, fill, letter } = await popupOver(context, sw, page);
    await expect(host).toHaveText(CANT);
    await expect(fill).toBeDisabled();
    await expect(letter).toBeDisabled();
  });

for (const opened of ["before", "during"])
  test(`offers to fill a site that loads over a browser page, opened ${opened} the load`, async ({
    context,
    sw,
    page,
  }) => {
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    await context.route("**/plain.html", async (r) => (await held, r.continue()));
    await page.goto("chrome://version");
    const { popup, host, fill } = await popupOver(context, sw, page);
    await expect(fill).toBeDisabled();
    const loading = page.goto(BASE + "plain.html");
    if (opened === "during") {
      await popup.reload();
      await expect(host).toHaveText("localhost");
      await expect(fill).toBeEnabled();
    }
    // Chrome tells of a new page only once it arrives.
    answer();
    await loading;
    await expect(host).toHaveText("localhost");
    await fill.click();
    await expect(page.locator("#fn")).toHaveValue("Ada");
  });

const FORM = `<title>Data Intern</title><h1>Data Intern</h1><form>
  <label>First name <input id="fn" name="first_name"></label><label>Last name <input name="last_name"></label>
  <label>Email <input type="email" name="email"></label></form>`;

test("fills a form a site wrote into a blank window", async ({ context, sw, page }) => {
  await page.goto(BASE + "no-form.html");
  const opened = context.waitForEvent("page");
  await page.evaluate((html) => {
    const w = window.open("about:blank")!;
    w.document.write(html);
    w.document.close();
  }, FORM);
  const blank = await opened;
  const { host, fill } = await popupOver(context, sw, blank);
  await expect(host).toHaveText("Data Intern");
  await fill.click();
  await expect(blank.locator("#fn")).toHaveValue("Ada");
});

test("fills a site's form embedded in a saved page", async ({ context, sw, page }, testInfo) => {
  const saved = testInfo.outputPath("saved.html");
  await writeFile(saved, `<title>Saved job</title><iframe src="${BASE}plain.html" width="800" height="800"></iframe>`);
  await page.goto(pathToFileURL(saved).href);
  const { host, fill } = await popupOver(context, sw, page);
  await expect(host).toHaveText("Saved job");
  await fill.click();
  await expect(page.frameLocator("iframe").locator("#fn")).toHaveValue("Ada");
});
