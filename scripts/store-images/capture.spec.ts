// Real AutoApply UI for the store images: the built extension on a made-up application, with the AI's replies canned.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { expect, fillPage, seed, storage, test as base, waitDone } from "../../test/e2e/extension";
import { applications, ESSAY, LETTER, PROFILE, TAILORED, YOLO } from "./demo";

const EXT = path.resolve(process.env.AA_EXT ?? "dist");
const OUT = path.resolve("test-results/store-parts");
const JOB = "https://careers.example.com/software-engineer";
const here = (file: string) => path.join(import.meta.dirname, file);
const OFF = { ...YOLO, enabled: false, queued: 0 };
const MODEL = "gemini-3.5-flash-lite";

type Field = { id: string; label: string; options?: string[] };

const test = base.extend({
  context: async ({ mock }, use) => {
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      deviceScaleFactor: 3,
      colorScheme: "dark",
      locale: "en-US",
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    });
    // Nothing leaves this computer.
    await context.route(/^https?:/, (r) => r.abort());
    await mock.install(context);
    await context.route(JOB, (r) =>
      r.fulfill({ contentType: "text/html", body: readFileSync(here("application.html"), "utf8") }),
    );
    await context.route("https://generativelanguage.googleapis.com/**:generateContent", async (r) => {
      const body = r.request().postDataJSON();
      const system: string = body.systemInstruction?.parts?.[0]?.text ?? "";
      if (!/^You (fill out|write answers)/.test(system)) return r.fallback();
      const payload = JSON.parse(body.contents[0].parts[0].text);
      const reply = system.startsWith("You write")
        ? {
            essays: payload.items.map((i: { fieldId: string }) => ({
              fieldId: i.fieldId,
              text: JSON.stringify(payload.items).includes("Why do you want") ? ESSAY : LETTER,
            })),
          }
        : { decisions: payload.fields.map(decide), lengthQuestions: [] };
      await r.fulfill({
        json: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(reply) }] } }] },
      });
    });
    await use(context);
    await context.close();
  },
});

function decide(f: Field) {
  const pick = (re: RegExp, source: string) => ({
    fieldId: f.id,
    action: "fill",
    confidence: "high",
    optionIndexes: [(f.options ?? []).findIndex((o) => re.test(o))],
    sources: [source],
    blankField: "none",
  });
  if (/years of experience/i.test(f.label)) return pick(/3 to 5/, "experience");
  if (/authorized/i.test(f.label)) return pick(/yes/i, "workAuthorization.entries.authorized");
  if (/^why/i.test(f.label)) return { fieldId: f.id, action: "essay", confidence: "high", blankField: "none" };
  return { fieldId: f.id, action: "flag", confidence: "low", note: "Not in your profile", blankField: "none" };
}

async function prepare(sw: Worker) {
  await seed(sw, { profile: PROFILE, keys: 2, selectedModel: MODEL, caps: true });
  await sw.evaluate(
    (model) =>
      chrome.storage.local.set({
        modelCatalog: {
          [model]: { firstSeenAt: 1, apiIndex: 0, displayName: "Gemini 3.5 Flash-Lite", lastSeenAt: Date.now() },
        },
        modelListFetchedAt: Date.now(),
      }),
    MODEL,
  );
}

const url = (sw: Worker, page: string) => `chrome-extension://${new URL(sw.url()).host}/src/${page}`;

/** Answers these messages on the page, instead of the background: a YOLO batch is shown, not run. */
const answer = (page: Page, replies: Record<string, unknown>) =>
  page.addInitScript((replies) => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (m: unknown) => Promise<unknown>;
    chrome.runtime.sendMessage = ((m: { type: string }) =>
      m.type in replies ? Promise.resolve(replies[m.type]) : send(m)) as typeof chrome.runtime.sendMessage;
  }, replies);

/** The popup, over the application's tab. */
async function popup(context: BrowserContext, sw: Worker, replies: Record<string, unknown>): Promise<Page> {
  const tab = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0], JOB);
  const page = await context.newPage();
  await page.addInitScript((tab) => {
    chrome.tabs.query = (async () => [tab]) as unknown as typeof chrome.tabs.query;
  }, tab);
  await answer(page, replies);
  await page.setViewportSize({ width: 460, height: 640 });
  await page.goto(url(sw, "popup/index.html"));
  await expect(page.getByText("2 healthy")).toBeVisible();
  return page;
}

test.beforeAll(() => mkdirSync(OUT, { recursive: true }));

test("application", async ({ context, sw, page }) => {
  await prepare(sw);
  await page.setViewportSize({ width: 560, height: 700 });
  await page.goto(JOB);
  const before = await popup(context, sw, { YOLO_STATUS: OFF, MADE_DOCS: { tailorReady: true } });
  await before.locator(".popup").screenshot({ path: `${OUT}/popup.png` });
  await page.bringToFront();
  await fillPage(page, sw);
  await waitDone(page);
  // The panel closes itself, leaving its button.
  await expect(page.locator("autoapply-root .fab")).toBeVisible();
  await page.screenshot({ path: `${OUT}/application.png` });
  const running = await popup(context, sw, { YOLO_STATUS: YOLO, MADE_DOCS: { tailorReady: true } });
  await running.locator(".popup").screenshot({ path: `${OUT}/popup-yolo.png` });
  await running.locator("button.yolo").screenshot({ path: `${OUT}/yolo.png` });
});

test("documents", async ({ context, sw, page, mock }) => {
  mock.tailorOps = (p) => {
    const bullets = (p.groups as { group: string; items: string[] }[]).filter((g) => /\.R\d+$/.test(g.group));
    const edits = TAILORED.map(([g, i, text]) => ({ id: bullets[g].items[i], text: `\\resumeItem{${text}}` }));
    return { edits, add: [], remove: [], order: [] };
  };
  await prepare(sw);
  await page.goto(url(sw, "options/index.html#/documents"));
  await page.getByLabel("Résumé for AI tailoring (.tex)").setInputFiles(here("resume.tex"));
  await expect.poll(() => storage(sw, "tailorResume")).toBeTruthy();
  await page.goto(JOB);
  const p = await popup(context, sw, { YOLO_STATUS: OFF });
  for (const [name, file] of [
    ["résumé", "resume"],
    ["cover letter", "letter"],
  ]) {
    const made = p.waitForEvent("download");
    await p.getByRole("button", { name: `Generate ${name}` }).click();
    await (await made).saveAs(`${OUT}/${file}.pdf`);
  }
  await expect(p.locator(".made-doc")).toHaveCount(2);
  await p.locator(".make-docs").screenshot({ path: `${OUT}/made-docs.png` });

  // The PDFs as pictures.
  const lib = (f: string) => readFileSync(path.resolve("node_modules/pdfjs-dist/build", f), "utf8");
  await context.route("https://pdf.example.com/**", (r) => {
    const file = new URL(r.request().url()).pathname.slice(1);
    return file
      ? r.fulfill({ contentType: "text/javascript", body: lib(file) })
      : r.fulfill({ contentType: "text/html", body: "<canvas>" });
  });
  const viewer = await context.newPage();
  await viewer.goto("https://pdf.example.com/");
  for (const file of ["resume", "letter"]) {
    const png = await viewer.evaluate(
      async (data) => {
        const at = "https://pdf.example.com/pdf.min.mjs";
        const pdfjs = await import(at);
        pdfjs.GlobalWorkerOptions.workerSrc = at.replace("pdf.min", "pdf.worker.min");
        const page = await (await pdfjs.getDocument({ data: atob(data) }).promise).getPage(1);
        const viewport = page.getViewport({ scale: 3 });
        const canvas = Object.assign(document.createElement("canvas"), {
          width: viewport.width,
          height: viewport.height,
        });
        await page.render({ canvas, viewport }).promise;
        return canvas.toDataURL().split(",")[1];
      },
      readFileSync(`${OUT}/${file}.pdf`, "base64"),
    );
    writeFileSync(`${OUT}/${file}.png`, png, "base64");
  }
});

test("settings", async ({ sw, page }) => {
  await prepare(sw);
  const now = new Date().setHours(14, 32, 0, 0);
  await page.clock.setFixedTime(now);
  await sw.evaluate(
    ({ apps, now }) =>
      chrome.storage.local.set({
        applications: apps,
        savedIndex: Object.fromEntries(apps.map((a, i) => [a.key, 38_000 + ((i * 7919) % 30_000)])),
        yoloState: { batchAt: now - 40 * 60_000 },
      }),
    { apps: applications(now), now },
  );
  await answer(page, { YOLO_REVIEW_LIST: { live: ["demo-2"], refilling: [], resumeAll: "" } });
  await page.setViewportSize({ width: 1160, height: 1500 });
  await page.goto(url(sw, "options/index.html#/applications"));
  await expect(page.getByRole("button", { name: "Review application" })).toBeVisible();
  await page.locator(".application-summary").screenshot({ path: `${OUT}/summary.png` });
  // Clipped to what's on screen: scrolling the table would put the page's sticky heading over it.
  const table = (await page.locator(".applications-table").boundingBox())!;
  await page.screenshot({ path: `${OUT}/applications.png`, clip: { ...table, height: 640 } });
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.goto(url(sw, "options/index.html#/ai"));
  await expect(page.getByRole("heading", { name: "Provider" })).toBeVisible();
  await page
    .locator("main section > *", { has: page.getByRole("heading", { name: "Provider" }) })
    .screenshot({ path: `${OUT}/provider.png` });
  await page.goto(url(sw, "options/index.html#/profile/personal"));
  await expect(page.getByLabel("First name")).toHaveValue("Ada");
  const main = (await page.locator("main").boundingBox())!;
  await page.screenshot({ path: `${OUT}/profile.png`, clip: { ...main, height: 640 } });
});
