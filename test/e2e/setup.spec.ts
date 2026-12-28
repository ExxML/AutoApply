// What a new user is shown: Setup from its welcome to a practice fill, the Guide, and the popup's way back to both.
import { readFile } from "node:fs/promises";
import { PRACTICE_URL } from "../../src/options/routes/Guide";
import { emptyProfile } from "../../src/shared/profileSchema";
import { badge, expect, fillPage, PROFILE, seed, storage, test, waitDone } from "./extension";

const extension = (sw: { url(): string }) => `chrome-extension://${new URL(sw.url()).host}/src`;

test("a new user starts at the welcome, and goes through Setup step by step", async ({ sw, page }) => {
  await page.goto(`${extension(sw)}/options/index.html`);
  await expect(page.getByRole("heading", { name: "Welcome to AutoApply" })).toBeVisible();
  await page.getByRole("link", { name: "Get started" }).click();
  await expect(page.getByText("0 of 3 done. Left: Connect AI, Add résumé, Your profile.")).toBeVisible();
  for (const heading of ["Upload your résumé (PDF)", "Name and contact", "Pin AutoApply"]) {
    await page.getByRole("link", { name: "Skip for now" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  await expect(page.getByRole("link", { name: "Skip for now" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open practice application" })).toHaveAttribute("href", PRACTICE_URL);
  for (let i = 0; i < 4; i++) await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome to AutoApply" })).toBeVisible();
});

test("opening the practice application checks off Try it, for good", async ({ context, sw, page }) => {
  await context.route(/exxml\.github\.io/, (r) => r.fulfill({ contentType: "text/html", body: "" }));
  await page.goto(`${extension(sw)}/options/index.html#/setup/4`);
  const mark = page.getByRole("listitem").filter({ hasText: "Try it" }).locator(".step-mark");
  await expect(mark).toHaveText("4");
  const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: "Open practice application" }).click();
  await expect(await opened).toHaveURL(PRACTICE_URL);
  await expect(mark).toHaveText("✓");
  await page.reload();
  await expect(mark).toHaveText("✓");
  // Practice is optional: it isn't one of the steps that count.
  await expect(page.getByText("0 of 3 done. Left: Connect AI, Add résumé, Your profile.")).toBeVisible();
});

test("the profile step saves the essentials, and is done with them", async ({ sw, page }) => {
  await seed(sw, { profile: emptyProfile() as unknown as Record<string, unknown> });
  await page.goto(`${extension(sw)}/options/index.html#/setup`);
  await expect(page.getByText("2 of 3 done. Left: Your profile.")).toBeVisible();
  await expect(page).toHaveURL(/#\/setup\/3$/);
  const field = (name: string) => page.locator("main").getByLabel(name, { exact: true });
  const pick = async (name: string, value: string, n = 0) => {
    await page.getByRole("combobox", { name, exact: true }).nth(n).fill(value);
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  await field("First name").fill("Ada");
  await field("Last name").fill("Lovelace");
  await field("Email").fill("ada@example.com");
  await field("Phone number").fill("604-555-0142");
  await field("Address line 1").fill("1 Example Street");
  await field("City").fill("Vancouver");
  await pick("Country", "Canada");
  await expect(page.getByText("Still blank: Where you can work.")).toBeVisible();
  await page.getByRole("button", { name: "+ Add country" }).click();
  await pick("Country", "Canada", 1);
  await page
    .getByRole("radiogroup", { name: "Legally authorized to work there now" })
    .getByRole("radio", { name: "Yes" })
    .click();
  await expect(page.getByText("✓ Essentials done.")).toBeVisible();
  await expect(page.getByText(/You're all set/)).toBeVisible();
  await expect(page).toHaveURL(/#\/setup\/3$/);
  const saved = await storage<{ personal: { address: { line1: string } } }>(sw, "profile");
  expect(saved.personal.address.line1).toBe("1 Example Street");
});

test("every link in the Guide leads where it says, and its shortcuts are the browser's", async ({ sw, page }) => {
  await seed(sw);
  await page.goto(`${extension(sw)}/options/index.html#/guide`);
  const main = page.locator("main");
  // Each default is one the browser grants: it ignores a suggested shortcut it uses itself.
  for (const key of "SFGE") await expect(main.getByText(`Alt+Shift+${key}`)).toBeVisible();
  const hrefs = await main
    .locator('a[href^="#/"]')
    .evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute("href")!))]);
  expect(hrefs.length).toBeGreaterThan(8);
  for (const href of [...hrefs, "#/guide/what-the-colors-mean", "#/guide/how-a-fill-works", "#/guide/yolo-mode"]) {
    await page.goto(`${extension(sw)}/options/index.html${href}`);
    const [, name, section] = href.split("/");
    // An unknown page opens Setup.
    await expect(page.locator('.page-link[aria-current="page"]')).toHaveAttribute("href", `#/${name}`);
    if (section) await expect(page.locator("main h2:focus")).toBeInViewport();
  }
});

test("the popup leads to Setup until AI is connected, and its icons to the settings pages", async ({
  context,
  sw,
  page,
}) => {
  await seed(sw, { keys: 0 });
  await page.goto(`${extension(sw)}/popup/index.html`);
  const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: "Finish setup" }).click();
  const setup = await opened;
  await expect(setup.getByRole("heading", { name: "Setup", exact: true })).toBeVisible();
  // Settings goes to an options tab that is already open, if any: none is left open here.
  await setup.close();
  await seed(sw);
  await sw.evaluate(() => chrome.storage.local.get("apiKeys"));
  await expect(page.getByText("Ready · Model:")).toBeVisible();
  await expect(page.getByRole("link", { name: "Finish setup" })).toHaveCount(0);
  for (const [name, url] of [
    ["Edit profile", /#\/profile\/personal$/],
    ["Applications", /#\/applications$/],
    ["Guide", /#\/guide$/],
    ["Settings", /options\/index\.html/],
  ] as const) {
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("title", name);
    const tab = context.waitForEvent("page");
    await link.click();
    const settings = await tab;
    await expect(settings).toHaveURL(url);
    await settings.close();
  }
});

test("the practice application fills like a real one, sends nothing, and isn't kept as an application", async ({
  context,
  sw,
  page,
}) => {
  await seed(sw, { profile: { ...PROFILE, preferences: {} } });
  const body = await readFile("docs/practice.html", "utf8");
  const requests: string[] = [];
  await context.route(/exxml\.github\.io/, (r) => {
    requests.push(r.request().url());
    return r.fulfill({ contentType: "text/html", body });
  });
  await page.goto(PRACTICE_URL);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.getByLabel("First name *")).toHaveValue("Ada");
  await expect(badge(page, "First name")).toHaveAttribute("data-color", "green");
  await expect(badge(page, "Why are you interested in this role? (max 80 words)")).toHaveAttribute(
    "data-color",
    "purple",
  );
  await expect(badge(page, "Reference's full name")).toHaveAttribute("data-color", "yellow");
  expect(await page.locator("#resume").evaluate((e: HTMLInputElement) => e.files!.length)).toBe(1);
  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByText("This was practice, so nothing was sent.")).toBeVisible();
  // Longer than the content script takes to see a confirmation.
  await page.waitForTimeout(1500);
  expect(requests.filter((u) => !u.endsWith("favicon.ico"))).toEqual([PRACTICE_URL]);
  expect((await storage<unknown[]>(sw, "applications")) ?? []).toEqual([]);
  // Nor is it a job for "YOLO apply to job tabs".
  const job = await sw.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url)!;
    return chrome.tabs.sendMessage(tab.id!, { type: "READ_JOB_TAB" }, { frameId: 0 });
  }, PRACTICE_URL);
  expect(job).toBeNull();
});
