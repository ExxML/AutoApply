// Finding a way around the settings: the sidebar's sections and counts, and its search.
import { SEARCH_INDEX } from "../../src/options/searchIndex";
import { expect, PROFILE, seed, test } from "./extension";

const optionsUrl = (sw: { url(): string }) => `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;

/** Drawn only in some states: these open their section, or their page, instead. */
const CONDITIONAL = [
  // Claude is off, as is YOLO's review; no .tex is uploaded.
  "Connect Claude Code",
  "Models",
  "Autofill with Gemini",
  "Fallback PDF (optional)",
  "Maximum pending reviews",
  "Company ranking",
  "Also review these companies",
  "Review whenever YOLO guesses an answer",
  "Source order",
  // Canada's provinces have their codes listed; the lengths aren't ranked.
  "Province / state code",
  "Rank your internship lengths",
];

test("every search result opens at its setting", async ({ sw, page }) => {
  test.setTimeout(150_000);
  // An entry in each list, so its fields are drawn.
  const one = [{}];
  await seed(sw, {
    profile: {
      ...PROFILE,
      personal: { ...PROFILE.personal, links: { other: [{ label: "Kaggle", url: "" }] } },
      experience: one,
      projects: one,
      extracurriculars: one,
      skills: { technical: ["Python"], languages: [{ language: "English" }], certifications: [{ name: "Made up" }] },
      referral: { references: one },
    },
  });
  await page.goto(`${optionsUrl(sw)}#/setup`);
  await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
  const missed: string[] = [];
  for (const { href, label, place } of SEARCH_INDEX) {
    // A whole page, or a Profile section: nothing in it to jump to.
    if (!place || place === "Profile") continue;
    const ok = await page.evaluate(
      async ({ href, label }) => {
        (document.activeElement as HTMLElement | null)?.blur();
        location.hash = href;
        const text = (e?: Element | null) => e?.textContent?.trim();
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 20));
          const at = document.activeElement;
          if (!at?.closest("main")) continue;
          const box = at.closest(".field, .row") ?? at;
          const names = [at, ...box.querySelectorAll("label, .label, legend, button")].map(text);
          const { top, bottom } = at.getBoundingClientRect();
          return names.includes(label) && bottom > 0 && top < innerHeight;
        }
        return false;
      },
      { href, label },
    );
    if (!ok) missed.push(label);
  }
  expect(missed.sort()).toEqual([...CONDITIONAL].sort());
});

test("search takes the keyboard to a setting, or to its section while it isn't shown", async ({ sw, page }) => {
  await seed(sw);
  await page.goto(`${optionsUrl(sw)}#/setup`);
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("skip compan");
  await expect(page.getByRole("option").first()).toHaveText("Skip companies · YOLO Mode › Jobs to find");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Skip companies")).toBeFocused();
  await expect(page.getByLabel("Skip companies")).toBeInViewport();
  await expect(search).toHaveValue("");
  // In a closed panel.
  await search.fill("background tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("checkbox", { name: "Retry in a background tab" })).toBeFocused();
  // Again: the link is already the open one.
  await page.evaluate(() => window.scrollTo(0, 0));
  await search.fill("background tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("checkbox", { name: "Retry in a background tab" })).toBeFocused();
  await search.fill("source order");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Queue order" })).toBeFocused();
});

test("the sidebar lists the open page's sections, follows scrolling, and opens pages at their top", async ({
  sw,
  page,
}) => {
  await seed(sw);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${optionsUrl(sw)}#/yolo`);
  const sections = page.getByRole("navigation", { name: "YOLO Mode sections" });
  await expect(sections.getByRole("link")).toHaveCount(8);
  const current = sections.locator("[aria-current]");
  await expect(current).toHaveText("Schedule");
  await sections.getByRole("link", { name: "Where to look" }).click();
  await expect(page.getByRole("heading", { name: "Where to look" })).toBeInViewport();
  await expect(current).toHaveText("Where to look");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(current).toHaveText("Schedule");
  // The last one, closed and too short to reach the top of the window.
  await sections.getByRole("link", { name: "Advanced" }).click();
  await expect(page.getByLabel("Retry in a background tab")).toBeVisible();
  await expect(current).toHaveText("Advanced");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Documents", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // Drawn only while its setting is on.
  await page.goto(`${optionsUrl(sw)}#/behavior`);
  const helper = page.getByRole("navigation", { name: "Autofill sections" }).getByText("CAPTCHA helper");
  await expect(helper).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Click CAPTCHAs for me" }).click();
  await expect(helper).toBeVisible();
});

test("switching pages folds one list of sections as the next unfolds, each only ever with its own", async ({
  sw,
  page,
}) => {
  await seed(sw);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${optionsUrl(sw)}#/yolo`);
  const yolo = page.getByRole("navigation", { name: "YOLO Mode sections" });
  const documents = page.getByRole("navigation", { name: "Documents sections" });
  await expect(yolo.getByRole("link")).toHaveCount(8);
  // Slow storage: "Your documents" is drawn at once, the page's other panels only as what they show is read.
  await page.evaluate(() => {
    const get = chrome.storage.local.get.bind(chrome.storage.local) as (keys: string) => Promise<unknown>;
    const slow = (keys: string) => new Promise((done) => setTimeout(done, 80)).then(() => get(keys));
    Object.assign(chrome.storage.local, { get: slow });
  });
  // Every frame of the switch: both lists' heights and the new one's links.
  const frames = page.evaluate(async () => {
    const list = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name} sections"]`)!;
    const height = (name: string) => list(name).parentElement!.getBoundingClientRect().height;
    const seen: { yolo: number; documents: number; links: string }[] = [];
    location.hash = "#/documents";
    for (const start = performance.now(); performance.now() - start < 1000;) {
      await new Promise(requestAnimationFrame);
      const links = [...list("Documents").querySelectorAll("a")].map((a) => a.textContent).join(", ");
      seen.push({ yolo: height("YOLO Mode"), documents: height("Documents"), links });
    }
    return seen;
  });
  const seen = await frames;
  const full = "How résumés are uploaded, Your documents, AI tailoring, Cover letters, Résumé text";
  expect([...new Set(seen.map((f) => f.links))].filter(Boolean)).toEqual([full]);
  // Partly folded and partly unfolded at once, on the way to one closed and one open.
  const [first, last] = [seen[0], seen.at(-1)!];
  expect(seen.some((f) => f.yolo > 0 && f.yolo < first.yolo && f.documents > 0 && f.documents < last.documents)).toBe(
    true,
  );
  expect(last.yolo).toBe(0);
  await expect(yolo).toHaveCount(0);
  await expect(documents.getByRole("link")).toHaveCount(5);
  // A page with none closes them.
  await page.getByRole("link", { name: "Data", exact: true }).click();
  await expect(documents).toHaveCount(0);
});

test("the sidebar counts what needs the user, and Setup moves down once it is done", async ({ sw, page }) => {
  await seed(sw, { keys: 0 });
  await sw.evaluate(async () => {
    const app = { url: "https://example.com/1", title: "Engineer", company: "Acme", at: Date.now() };
    const review = { reasons: ["All applications"] };
    await chrome.storage.local.set({
      applications: [
        { ...app, key: "a", status: "review", review },
        { ...app, key: "b", status: "submitted", review },
        { ...app, key: "c", status: "blocked" },
      ],
    });
  });
  await page.goto(`${optionsUrl(sw)}#/data`);
  const pages = page.getByRole("navigation", { name: "Settings sections" });
  await expect(pages.getByRole("link", { name: "Applications 1 waiting for your review" })).toBeVisible();
  await expect(pages.getByRole("link", { name: /^Profile \d+ blank fields/ })).toBeVisible();
  await expect(pages.getByRole("link").first()).toHaveText(/^Setup2/);
  await page.goto(`${optionsUrl(sw)}#/setup`);
  await expect(page.getByText("1 of 3 done. Left: Connect AI, Your profile.")).toBeVisible();
  // On to the first step left, and no further once there.
  await expect(page).toHaveURL(/#\/setup\/1$/);
  await sw.evaluate(({ profile, key }) => chrome.storage.local.set({ profile, apiKeys: [key] }), {
    profile: {
      ...PROFILE,
      personal: { ...PROFILE.personal, address: { ...PROFILE.personal.address, line1: "1 Example Street" } },
    },
    key: { id: "k", label: "Main", key: "made-up", addedAt: 0 },
  });
  await expect(page.getByText(/You're all set/)).toBeVisible();
  await expect(pages.getByRole("link").first()).toHaveText(/^Profile/);
  // Its own sections unfold below it.
  await expect(pages.locator(".page-link").last()).toHaveText("Setup");
  await expect(page).toHaveURL(/#\/setup\/1$/);
});
