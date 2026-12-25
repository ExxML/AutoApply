// Every trick we know for hiding a control, a question, words or a button from people, one page each, against the scan
// in a real browser's layout. The whole extension meets a sample of them in honeypots.spec.ts.
import { chromium, expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { build, type Rollup } from "vite";
import { accounts, buttons, demanded, planted, reals, traps } from "../fixtures/trapCases";
import type { Harness } from "../fixtures/trapHarness";

test.describe.configure({ mode: "default" }); // one browser and bundle for all: each case takes milliseconds

let page: Page;
let bundle: string;

test.beforeAll(async () => {
  const entry = path.resolve("test/fixtures/trapHarness.ts");
  const out = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, minify: false, lib: { entry, formats: ["iife"], name: "traps" } },
  });
  bundle = ([out].flat()[0] as Rollup.RollupOutput).output[0].code;
  page = await (await chromium.launch({ channel: "chromium" })).newPage({ viewport: { width: 1280, height: 800 } });
});
test.afterAll(() => page.context().browser()?.close());

const names =
  '<p><label>First name <input name="first" required></label></p><p><label>Last name <input name="last" required></label></p>';
const submit = '<p><button type="submit">Submit application</button></p>';

/** Runs `read` on each case's page, after scrolling it by `down`; what is wrong with each, by its name. */
async function wrong<T>(
  cases: Record<string, string>,
  read: () => T,
  fault: (got: T) => unknown,
  around = (html: string) => names + html + submit,
  down = 0,
) {
  const out: Record<string, unknown> = {};
  for (const [name, html] of Object.entries(cases)) {
    await page.setContent(
      `<!doctype html><html lang="en"><body style="font: 14px sans-serif"><form>${around(html)}</form></body></html>`,
    );
    await page.evaluate(bundle);
    if (down) await page.evaluate((y) => scrollTo(0, y), down);
    const bad = fault((await page.evaluate(read)) as T);
    if (bad) out[name] = bad;
  }
  return out;
}

const scan = () => (window as unknown as { harness: Harness }).harness.scan();
const others = (got: string[]) => got.filter((n) => /first|last/.test(n)).length === 2;

test("no field hidden from people, or said to be left alone, is scanned", async () => {
  expect(
    await wrong(traps, scan, (r) => (r.names.includes("x") || !others(r.names as string[])) && [r.names, r.why]),
  ).toEqual({});
});

test("nor on a page scrolled down", async () => {
  const fixed = Object.fromEntries(
    ["position:fixed;top:-200px", "position:fixed;bottom:-150px", "position:absolute;left:-600px"].map((style) => [
      style,
      `<div style="${style}"><label>Email <input name="x" type="email"></label></div>`,
    ]),
  );
  const tall = (html: string) =>
    `<div style="height:900px"></div>${names}${html}${submit}<div style="height:900px"></div>`;
  expect(await wrong(fixed, scan, (r) => (r.names.includes("x") || !others(r.names as string[])) && r.names, tall, 800)).toEqual({}); // prettier-ignore
});

test("real questions built like honeypots are scanned", async () => {
  expect(
    await wrong(reals, scan, (r) => (!r.names.includes("x") || !others(r.names as string[])) && [r.names, r.why]),
  ).toEqual({});
});

test("words only a bot reads reach no request", async () => {
  expect(
    await wrong(planted, scan, (r) =>
      !r.names.includes("x") ? "not scanned" : /banana/.test(r.fields + r.snapshot) && [r.fields, r.snapshot],
    ),
  ).toEqual({});
});

test("words a question asks of everyone do", async () => {
  expect(await wrong(demanded, scan, (r) => !/banana/.test(r.fields) && r.fields)).toEqual({});
});

test("the button people see is pressed, not a decoy", async () => {
  const press = () => (window as unknown as { harness: Harness }).harness.submit();
  expect(
    await wrong(
      buttons,
      press,
      (id) => id !== "real" && `pressed ${id}`,
      (html) => names + html,
    ),
  ).toEqual({});
});

test("account boxes hidden from people are left alone", async () => {
  const boxes = () => (window as unknown as { harness: Harness }).harness.accountBoxes();
  expect(
    await wrong(
      accounts,
      boxes,
      (got) => (got.includes("x") || !others(got)) && got,
      (html) => html,
    ),
  ).toEqual({});
});
