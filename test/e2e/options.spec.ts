import { chromium } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockGemini } from "../mockGemini";
import { expect, seed, test } from "./extension";

const EXT = path.resolve("dist");

test("manual review, YOLO review and YOLO navigation controls save independently", async ({ sw, page }) => {
  await seed(sw);
  await page.setViewportSize({ width: 1280, height: 900 });
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  await page.goto(`${options}#/behavior`);
  const manual = page.getByRole("checkbox", { name: "Review manual fills with AI", exact: true });
  await expect(manual).toBeChecked();
  await manual.click();
  await expect(manual).not.toBeChecked();
  await page.goto(`${options}#/yolo`);
  const yolo = page.getByRole("checkbox", { name: "Review YOLO fills with AI", exact: true });
  const navigation = page.getByRole("checkbox", { name: "Use AI navigation when stuck", exact: true });
  await expect(yolo).toBeChecked();
  await expect(navigation).toBeChecked();
  const reviewBox = (await yolo.boundingBox())!;
  const navigationBox = (await navigation.boundingBox())!;
  expect(navigationBox.x).toBeGreaterThan(reviewBox.x);
  expect(navigationBox.y).toBeCloseTo(reviewBox.y, 0);
  await yolo.click();
  await expect(yolo).not.toBeChecked();
  await expect(navigation).toBeChecked();
  await navigation.click();
  await expect(navigation).not.toBeChecked();
  await expect(yolo).not.toBeChecked();
  await yolo.click();
  await expect(yolo).toBeChecked();
  await expect(navigation).not.toBeChecked();
  await page.goto(`${options}#/behavior`);
  await expect(manual).not.toBeChecked();
  await manual.click();
  await expect(manual).toBeChecked();
  await page.goto(`${options}#/yolo`);
  await expect(yolo).toBeChecked();
  await expect(navigation).not.toBeChecked();
  await page.setViewportSize({ width: 800, height: 900 });
  expect((await navigation.boundingBox())!.y).toBeGreaterThan((await yolo.boundingBox())!.y);
});

test("available months and internship lengths are picked from buttons and warn when the dates disagree", async ({
  sw,
  page,
}) => {
  await seed(sw, {
    profile: {
      coop: { availableTerms: ["Summer 2027", "Flexible"], acceptableTermLengths: ["4 months"] },
      preferences: { earliestStartDate: "2090-05-01", availableUntil: "2090-08-31" },
    },
  });
  const stored = () =>
    sw.evaluate(async () => {
      const { coop } = (await chrome.storage.local.get("profile")).profile as { coop: Record<string, string[]> };
      return [coop.availableMonths, coop.acceptableTermLengths];
    });
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  await page.goto(`${options}#/profile/coop`);
  const months = page.getByRole("group", { name: "Available months" });
  const lengths = page.getByRole("group", { name: "Acceptable internship lengths" });
  const form = page.locator(".form");
  const pressed = { pressed: true };
  // Terms typed in before the picker: months where they could be read, the rest removable.
  await expect(months.getByRole("button", pressed)).toHaveText(["May", "Jun", "Jul", "Aug", "Flexible ×"]);
  await expect(form.getByRole("status")).toHaveCount(0);
  await months.getByRole("button", { name: "Flexible" }).click();
  await months.getByRole("button", { name: "September", exact: true }).click();
  await expect(months.getByRole("status")).toContainText("September never falls between");
  // 1 to 24 months, and All.
  await expect(lengths.getByRole("button")).toHaveCount(25);
  await lengths.getByRole("button", { name: "8 months", exact: true }).click();
  await expect(lengths.getByRole("status")).toContainText("8 months doesn't fit");
  await expect.poll(stored).toEqual([
    ["May", "June", "July", "August", "September"],
    ["4 months", "8 months"],
  ]);
  await page.goto(`${options}#/profile/preferences`);
  const until = page.locator(".field", { has: page.getByLabel("Available until", { exact: true }) });
  await expect(until.getByRole("status")).toHaveCount(2);
  await page.getByLabel("Available until", { exact: true }).fill("2091-12-31");
  await expect(until.getByRole("status")).toHaveCount(1);
  await expect(until.getByRole("status")).toContainText("allow at most 5 months in a row");

  // All, then all but one, then all again one by one.
  await page.goto(`${options}#/profile/coop`);
  const all = months.getByRole("button", { name: "All", exact: true });
  await all.click();
  await expect(months.getByRole("button", pressed)).toHaveCount(13);
  await expect(form.getByRole("status")).toHaveCount(0);
  const june = months.getByRole("button", { name: "June", exact: true });
  await june.click();
  await expect(months.getByRole("button", pressed)).toHaveCount(11);
  await june.click();
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await stored())[0]).toEqual(["All"]);
  await all.click();
  await expect(months.getByRole("button", pressed)).toHaveCount(0);
  await expect.poll(async () => (await stored())[0]).toEqual([]);
});

async function launch(dir: string) {
  const mock = new MockGemini();
  const context = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await mock.install(context);
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return { context, sw, mock, id: new URL(sw.url()).host };
}

test("setup: adding a key fetches models; only text models, newest first; the choice survives a restart", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "autoapply-"));
  try {
    const first = await launch(dir);
    const { mock } = first;
    let { context, id } = first;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/src/options/index.html#/setup/1`);
    await expect(page.getByText("Rate limits apply per Google Cloud project, not per key.")).toBeVisible();
    await page.getByLabel("Label").first().fill("Main");
    await page.getByLabel("API key").fill("AIza-test-key");
    await page.getByRole("button", { name: "Add key" }).click();
    await expect(page.getByText("Key added and verified.")).toBeVisible();
    await expect(page.locator("td.mono")).toHaveText("••••-key");
    expect(mock.calls.some((c) => c.kind === "list" && c.key === "AIza-test-key")).toBe(true);

    await page.goto(`chrome-extension://${id}/src/options/index.html#/setup/2`);
    const ids = page.locator(".models .model .mono");
    await expect(ids).toHaveText([
      "gemini-2.5-pro",
      "gemini-2.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-flash-latest",
    ]);
    // Default preselection: first flash-lite.
    await expect(page.getByRole("radio", { name: /gemini-2\.5-flash-lite/ })).toBeChecked();
    await expect(page.locator(".model", { hasText: "gemini-flash-latest" }).locator(".badge")).toHaveText("Alias");

    await page.getByRole("radio", { name: /gemini-2\.5-pro/ }).check();
    await expect(page.getByText("✓ gemini-2.5-pro works")).toBeVisible();
    await context.close();

    ({ context, id } = await launch(dir));
    const again = await context.newPage();
    await again.goto(`chrome-extension://${id}/src/options/index.html#/ai`);
    await expect(again.getByRole("radio", { name: /gemini-2\.5-pro/ }).first()).toBeChecked();
    await context.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid keys are rejected with the API's message", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "autoapply-"));
  const { context, id, mock } = await launch(dir);
  try {
    await context.unroute("https://generativelanguage.googleapis.com/**");
    await context.route("https://generativelanguage.googleapis.com/**", (r) =>
      r.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key." },
        }),
      }),
    );
    void mock;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/src/options/index.html#/ai`);
    await page.getByLabel("API key").fill("bad");
    await page.getByRole("button", { name: "Add key" }).click();
    await expect(page.getByText("API key not valid. Please pass a valid API key.")).toBeVisible();
    await expect(page.locator("td.mono")).toHaveCount(0);
  } finally {
    await context.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
