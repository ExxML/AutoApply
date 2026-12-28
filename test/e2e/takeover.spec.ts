// Autofill > Click CAPTCHAs for me end to end in the built extension, with the CAPTCHA helper stubbed: what it is asked,
// and where the user is left. The helper itself is tested in test/unit/takeoverHost.test.ts.
import type { BrowserContext, Page, Worker } from "@playwright/test";
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, seed, storage, test } from "./extension";

const URL_ = `${BASE}captcha-checkbox.html`;

/** Stands in for the helper, noting each request; `refuse` in the worker makes it answer one with a reason. */
const stub = (sw: Worker) =>
  sw.evaluate(() => {
    const asked: unknown[][] = [];
    Object.assign(globalThis, { asked });
    chrome.runtime.connectNative = () => {
      let receive: (r: unknown) => void = () => undefined;
      return {
        onMessage: { addListener: (l: typeof receive) => void (receive = l) },
        onDisconnect: { addListener: () => undefined },
        disconnect: () => asked.push(["disconnect"]),
        postMessage: (m: unknown[]) => {
          asked.push(m);
          if (m[0] === "hold") Object.assign(globalThis, { heldAt: Date.now() });
          const why = (globalThis as { refuse?: Record<string, string> }).refuse?.[m[0] as string];
          setTimeout(() => receive(why ? { ok: false, why } : { ok: true }), 1);
        },
      } as unknown as chrome.runtime.Port;
    };
  });
const asked = (sw: Worker) => sw.evaluate(() => (globalThis as unknown as { asked: unknown[][] }).asked);
const names = async (sw: Worker) => (await asked(sw)).map(([n]) => n);
const outcome = (sw: Worker) =>
  expect.poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0]?.status, {
    timeout: 60_000,
  });
const activeUrl = (sw: Worker) =>
  expect.poll(() => sw.evaluate(async () => (await chrome.tabs.query({ active: true }))[0]?.url));

async function queue(sw: Worker) {
  await sw.evaluate(
    (url) =>
      chrome.storage.local.set({
        yoloTabHosts: ["localhost"],
        yoloQueue: [{ key: url, url, company: "Acme", title: "Data Intern", source: "test", postedAt: 1, addedAt: 1 }],
        yolo: { enabled: true, queries: ["Data Intern"], feeds: [], boards: [], aiRelevanceCheck: false },
      }),
    URL_,
  );
}

async function taken(context: BrowserContext, sw: Worker): Promise<Page> {
  await expect.poll(() => names(sw), { timeout: 60_000 }).toContain("click");
  return context.pages().find((p) => p.url().includes("captcha-checkbox"))!;
}

test("takes the user to a YOLO tab's CAPTCHA, mouse first, and back once it is solved", async ({
  context,
  sw,
  page,
}) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, settings: { captchaTakeover: true } });
  await stub(sw);
  // The page is too busy to answer the second look: its CAPTCHA hasn't passed.
  await sw.evaluate(() => {
    const send = chrome.tabs.sendMessage.bind(chrome.tabs) as (...args: unknown[]) => Promise<unknown>;
    let looks = 0;
    const busy = (id: number, msg: { type: string; shown?: boolean }, ...rest: unknown[]) =>
      msg.type === "CAPTCHA_POINT" && !msg.shown && ++looks === 2 ? new Promise(() => {}) : send(id, msg, ...rest);
    Object.assign(chrome.tabs, { sendMessage: busy });
  });
  await page.goto(`${BASE}plain.html`);
  await queue(sw);
  const tab = await taken(context, sw);
  await activeUrl(sw).toContain("captcha-checkbox");
  expect(await names(sw)).toEqual(["hold", "point", "point", "click"]);
  // Nothing was blocked, and no click could be lost, before the checkbox was there to click.
  const widget = tab.frames().find((f) => f.url().includes("captcha-widget"))!;
  const drawnAt = await widget.evaluate(() => (window as unknown as { drawnAt: number }).drawnAt);
  const heldAt = await sw.evaluate(() => (globalThis as unknown as { heldAt: number }).heldAt);
  expect(heldAt).toBeGreaterThanOrEqual(drawnAt);
  // The second look, with the tab shown, agrees with the first: the page never sees the mouse jump.
  const [, before, after] = await asked(sw);
  expect(after).toEqual(before);
  const box = await tab.locator("iframe").evaluate((f) => {
    const r = f.getBoundingClientRect();
    return { x: r.left, y: r.top, bottom: r.bottom, height: innerHeight };
  });
  expect(box.bottom).toBeLessThanOrEqual(box.height);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(after[1]).toBeCloseTo(box.x + 26, 0);
  expect(after[2]).toBeGreaterThan(box.y);
  expect(after[2]).toBeLessThan(box.bottom);
  await tab.evaluate(() => document.querySelector("iframe")?.remove());
  await activeUrl(sw).toContain("plain.html");
  await expect.poll(async () => (await names(sw)).slice(4)).toEqual(["back", "disconnect"]);
  await outcome(sw).toBe("submitted");
});

test("an unclicked CAPTCHA is set aside after 10 s and the user put back", async ({ context, sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, settings: { captchaTakeover: true } });
  await stub(sw);
  await page.goto(`${BASE}plain.html`);
  await queue(sw);
  const tab = await taken(context, sw);
  const t0 = Date.now();
  await outcome(sw).toBe("blocked");
  expect(Date.now() - t0).toBeGreaterThan(8000);
  expect(Date.now() - t0).toBeLessThan(16_000);
  await activeUrl(sw).toContain("plain.html");
  expect(tab.isClosed()).toBe(false);
  await expect
    .poll(() => sw.evaluate(async () => Object.keys(await chrome.notifications.getAll())))
    .toContain(`yolo:${URL_}`);
});

test("a clicked CAPTCHA gets longer than 10 s, and a user who leaves is not moved", async ({ context, sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, settings: { captchaTakeover: true } });
  await stub(sw);
  await page.goto(`${BASE}job-form.html`);
  await queue(sw);
  const tab = await taken(context, sw);
  await tab.locator("iframe").click();
  await tab.waitForTimeout(13_000);
  expect((await storage<Application[] | undefined>(sw, "applications")) ?? []).toEqual([]);
  await page.bringToFront();
  // Playwright has every tab report itself shown: tell the content script's world otherwise.
  await sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    const func = () => void Object.defineProperty(document, "hidden", { get: () => true });
    await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func });
  }, URL_);
  await outcome(sw).toBe("blocked");
  await activeUrl(sw).toContain("job-form.html");
  expect(await names(sw)).not.toContain("back");
});

test("job tabs: takes the user to the CAPTCHA in their own tab", async ({ context, sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, settings: { captchaTakeover: true } });
  await stub(sw);
  await page.goto(URL_);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/src/popup/index.html`);
  const r = await popup.evaluate(async () => {
    const window = await chrome.windows.getCurrent();
    return chrome.runtime.sendMessage({ type: "YOLO_APPLY_TABS", windowId: window.id });
  });
  expect(r).toMatchObject({ ok: true, added: 1 });
  await taken(context, sw);
  await activeUrl(sw).toContain("captcha-checkbox");
  await page.evaluate(() => document.querySelector("iframe")?.remove());
  await activeUrl(sw).toContain("popup");
  await outcome(sw).toBe("submitted");
});

test("a manual fill ends with the mouse on the CAPTCHA, in an embedded form too", async ({ context, sw, page }) => {
  await seed(sw, { caps: true, settings: { captchaTakeover: true, reviewFills: false } });
  await stub(sw);
  await page.goto(`${BASE}captcha-embedded.html`);
  await expect(page.frameLocator("#form").locator("#fn")).toBeVisible();
  // As the popup's Fill this page.
  await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true });
    await chrome.tabs.sendMessage(tab.id!, { type: "TRIGGER_FILL", force: true });
  });
  await taken(context, sw);
  const point = (await asked(sw)).findLast(([n]) => n === "point")!;
  const at = await page.evaluate(() => {
    const r = document.querySelector("iframe")!.getBoundingClientRect();
    return { x: r.left, y: r.top, height: innerHeight };
  });
  const inner = await page
    .frameLocator("#form")
    .locator("iframe")
    .evaluate((f) => {
      const r = f.getBoundingClientRect();
      return { x: r.left, y: r.top + r.height / 2 };
    });
  expect(point[1]).toBeCloseTo(at.x + inner.x + 26, 0);
  expect(Math.abs((point[2] as number) - (at.y + inner.y))).toBeLessThan(2);
  expect(point[2]).toBeLessThan(at.height);
  // The user was here already: nothing to go back to once it's done.
  await page
    .frameLocator("#form")
    .locator("iframe")
    .evaluate((f) => f.remove());
  await expect.poll(() => names(sw)).toContain("disconnect");
  await activeUrl(sw).toContain("captcha-embedded");
});

test("off: a CAPTCHA never reaches the helper", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  await stub(sw);
  await page.goto(`${BASE}plain.html`);
  await queue(sw);
  await outcome(sw).toBe("blocked");
  expect(await asked(sw)).toEqual([]);
  await activeUrl(sw).toContain("plain.html");
});

test("the setting shows the helper's setup, and Test has it click its target", async ({ sw, page }) => {
  await seed(sw);
  await stub(sw);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/behavior`);
  await expect(page.getByText("CAPTCHA helper")).toHaveCount(0);
  await page.getByLabel("Click CAPTCHAs for me").check();
  await expect(page.getByRole("heading", { name: "CAPTCHA helper" })).toBeVisible();
  await expect(page.locator("pre.cmd").first()).toContainText(/FromBase64String|base64 --decode/);
  // Headless shows no permission prompt.
  await page.evaluate(() => (chrome.permissions.request = (async () => true) as never));
  const button = page.getByRole("button", { name: "Test", exact: true });
  const status = page.getByRole("status");
  // The stub says it clicked, but no click reaches the page.
  await button.click();
  await expect(status.filter({ hasText: "missed the target" })).toBeVisible();
  // A helper from before it could click.
  await sw.evaluate(() => Object.assign(globalThis, { refuse: { click: "unknown" } }));
  await button.click();
  await expect(status.filter({ hasText: "older version" })).toBeVisible();
  expect(await storage(sw, "takeoverReady")).not.toBe(true);

  await sw.evaluate(() => Object.assign(globalThis, { refuse: {} }));
  const clicks = (await names(sw)).filter((n) => n === "click").length;
  await button.click();
  await expect.poll(async () => (await names(sw)).filter((n) => n === "click").length).toBe(clicks + 1);
  const point = (await asked(sw)).findLast(([n]) => n === "point")!;
  await page.mouse.click(point[1] as number, point[2] as number); // what the helper does
  await expect(status.filter({ hasText: "Working" })).toBeVisible();
  const r = await page.locator(".takeover-spot").evaluate((e) => e.getBoundingClientRect().toJSON());
  // Still on it now that the result shows.
  expect(point[1]).toBeGreaterThan(r.left);
  expect(point[1]).toBeLessThan(r.right);
  expect(point[2]).toBeGreaterThan(r.top);
  expect(point[2]).toBeLessThan(r.bottom);
  await expect.poll(() => storage(sw, "takeoverReady")).toBe(true);
});
