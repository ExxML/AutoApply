// Honeypots in a real browser's layout: every way of hiding a question, around ones AutoApply knows the answer to; and
// real questions built the same ways, which it must still answer.
import type { Worker } from "@playwright/test";
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, fillPage, seed, storage, test, waitDone } from "./extension";

type Fixture = { sprung(): string[]; unanswered(): string[] };

async function yolo(sw: Worker, url: string) {
  await sw.evaluate(async (url) => {
    const job = { key: url, alt: "", url, company: "Acme", title: "Software Engineer Intern", location: "Vancouver" };
    await chrome.storage.local.set({
      yoloQueue: [{ ...job, source: "test", postedAt: 1, addedAt: 1 }],
      yolo: { enabled: true, queries: ["Intern"], feeds: [], boards: [], aiRelevanceCheck: false },
    });
  }, url);
  await expect
    .poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0], { timeout: 50_000 })
    .toMatchObject({ status: "submitted" });
}

for (const reviewFills of [false, true])
  test(`a manual fill answers what people see and no honeypot, with review ${reviewFills}`, async ({
    sw,
    page,
    mock,
  }) => {
    await seed(sw, { caps: true, settings: { reviewFills } });
    await page.goto(`${BASE}honeypots.html`);
    await fillPage(page, sw);
    await waitDone(page);
    await expect(page.locator("#first")).toHaveValue("Ada");
    await expect(page.locator("#mail")).toHaveValue("ada@example.com");
    await expect(page.locator("[name=auth][value=yes]")).toBeChecked();
    await expect(page.locator("#why")).not.toHaveValue("");
    expect(await page.evaluate(() => (window as unknown as Fixture).sprung())).toEqual([]);
    const elsewhere = page.frames().find((f) => f.url().includes(":5502"))!;
    expect(
      await elsewhere.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)),
    ).toEqual(Array(6).fill(""));
    // Nor did the AI read one, or the words planted in a question. One people can see it is told to leave alone.
    const sent = JSON.stringify(mock.calls.map((c) => c.payload)).replace(
      /\[c\d+ [^\]]*?excluded=\\*"bot trap[^\]]*?name=\\*"trap-\d/g,
      "",
    );
    expect(sent).not.toMatch(/trap-\d|banana|as an AI/);
  });

test("YOLO sends the form with no honeypot answered, by the button people see", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await page.goto(`${BASE}no-form.html`);
  await page.evaluate(() => localStorage.removeItem("honeypots"));
  await yolo(sw, `${BASE}honeypots.html`);
  expect(await page.evaluate(() => localStorage.getItem("honeypots"))).toBe("[]");
});

for (const look of ["", "dark", "dark-html", "picture", "gradient", "text-fill", "oklch", "scroller", "rtl"])
  test(`answers real questions built like honeypots${look && `, on a ${look} page`}`, async ({ sw, page }) => {
    await seed(sw, { caps: true, settings: { reviewFills: false } });
    await page.goto(`${BASE}honeypot-lookalikes.html?page=${look}`);
    await fillPage(page, sw);
    await waitDone(page);
    await expect(page.locator("#first")).toHaveValue("Ada");
    expect(await page.evaluate(() => (window as unknown as Fixture).unanswered())).toEqual([]);
  });

test("YOLO answers real questions built like honeypots", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await page.goto(`${BASE}no-form.html`);
  await page.evaluate(() => localStorage.removeItem("unanswered"));
  await yolo(sw, `${BASE}honeypot-lookalikes.html`);
  expect(await page.evaluate(() => localStorage.getItem("unanswered"))).toBe("[]");
});

test("a manual fill answers a form that fades in as it is scrolled to", async ({ sw, page }) => {
  await seed(sw, { caps: true, settings: { reviewFills: false } });
  await page.goto(`${BASE}faded-form.html`);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#first")).toHaveValue("Ada");
  await expect(page.locator("#mail")).toHaveValue("ada@example.com");
  await expect(page.locator("[name=trap]")).toHaveValue("");
});

test("YOLO sends a form that fades in as it is scrolled to", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await page.goto(`${BASE}no-form.html`);
  await page.evaluate(() => localStorage.removeItem("faded"));
  await yolo(sw, `${BASE}faded-form.html`);
  expect(await page.evaluate(() => localStorage.getItem("faded"))).toBe("untouched");
});
