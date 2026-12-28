// Lays the captured UI out as the five 1280x800 store screenshots, in docs/store.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

test("scenes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(pathToFileURL(path.join(import.meta.dirname, "scenes.html")).href);
  // The font comes from the web: without it, stop rather than draw the images in another one.
  expect(await page.evaluate(async () => (await document.fonts.load("800 60px Figtree")).length)).toBeGreaterThan(0);
  await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  for (const scene of await page.locator("section").all())
    await scene.screenshot({ path: `docs/store/${await scene.getAttribute("id")}.png` });
});
