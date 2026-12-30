// From a source to the queue: what is queued, what is only maybe, what is left out and put back, and what an opened
// posting rules out.
import type { Worker } from "@playwright/test";
import type { Application, LeftOut, QueueItem } from "../../src/shared/yolo";
import { BASE, expect, PROFILE, seed, storage, test } from "./extension";

const profile = {
  ...PROFILE,
  workAuthorization: { ...PROFILE.workAuthorization, noOtherCitizenship: "yes" },
  preferences: { ...PROFILE.preferences, earliestStartDate: "2090-01-01", availableUntil: "2091-12-31" },
};
const settings = (sw: Worker, hash: string) =>
  `chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/${hash}`;
const posting = (query: string) => `${BASE}yolo-dated-job.html?${query}`;
const row = (title: string, url: string, location = "Toronto, ON") => ({
  company_name: "Contoso",
  title,
  url,
  locations: [location],
  active: true,
});
const listed = (rows: object[]) => `data:application/json,${encodeURIComponent(JSON.stringify(rows))}`;
const base = {
  enabled: true,
  queries: ["software intern"],
  locations: ["Canada"],
  excludeTitleWords: ["phd"],
  boards: [],
  reviewFills: false,
  aiNavigation: false,
};
const apps = async (sw: Worker) => (await storage<Application[] | undefined>(sw, "applications")) ?? [];
const run = (sw: Worker, item: Partial<QueueItem>, yolo = {}) =>
  sw.evaluate(
    async ({ item, yolo }) => {
      const whole = { key: item.url, alt: "", company: "Contoso", title: "Software Intern", location: "", source: "test", postedAt: 1, addedAt: 1, ...item }; // prettier-ignore
      await chrome.storage.local.set({ yoloQueue: [whole], yolo });
    },
    { item, yolo: { ...base, feeds: [], ...yolo } },
  );

test("queues what fits, lists the rest, and applies to one put back", async ({ sw, page, mock }) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true, profile });
  const feed = [
    row("Software Intern", "https://jobs.example.com/jobs/1001"),
    // Another opening with the same title, and one with no place given.
    row("Software Intern", "https://jobs.example.com/jobs/1002"),
    row("Backend Intern", "https://jobs.example.com/jobs/1003", ""),
    row("Computer Science Intern", "https://jobs.example.com/jobs/1004"),
    row("Software Intern (BS/MS/PhD)", "https://jobs.example.com/jobs/1007"),
    row("Stagiaire – conception de logiciels", "https://jobs.example.com/jobs/1005"),
    row("Stagiaire, équipe logicielle", "https://jobs.example.com/jobs/1006", "Paris, France"),
    row("Marketing Intern", posting("fits")),
  ];
  await sw.evaluate(
    (yolo) => chrome.storage.local.set({ yolo }),
    // 0: finds jobs without applying.
    { ...base, batchSize: 0, feeds: [listed(feed)] },
  );
  const left = async () => (await storage<LeftOut[] | undefined>(sw, "yoloLeftOut")) ?? [];
  await expect.poll(async () => (await left()).length, { timeout: 60_000 }).toBe(3);
  const queue = (await storage<QueueItem[]>(sw, "yoloQueue"))!;
  expect(queue.map((i) => [i.url.slice(-4), !!i.maybe])).toEqual([
    ["1001", false],
    ["1002", false],
    ["1003", false],
    ["1004", true],
    ["1005", false],
  ]);
  expect(mock.calls.filter((c) => c.kind === "titles")).toHaveLength(1);

  await page.goto(settings(sw, "applications"));
  await page.getByText("Last source check").click();
  await page.getByText("Jobs left out").click();
  await expect(page.getByText("Showing 3 of 3")).toBeVisible();
  await page.getByLabel("Reason").selectOption({ label: 'Title has "phd" (1)' });
  await expect(page.getByRole("button", { name: "Queue Contoso – Software Intern (BS/MS/PhD) anyway" })).toBeVisible();
  await page.getByLabel("Reason").selectOption({ label: "Title doesn't match a search (1)" });
  await expect(page.getByText("Showing 1 of 1")).toBeVisible();
  if (process.env.AA_SHOT) await page.locator(".source-check").screenshot({ path: process.env.AA_SHOT });
  // Only that one runs: the rest go, and the batch has room.
  await sw.evaluate((yolo) => chrome.storage.local.set({ yoloQueue: [], yolo }), {
    ...base,
    feeds: [listed(feed.slice(-2))],
    batchSize: 5,
  });
  await page.getByRole("button", { name: "Queue Contoso – Marketing Intern anyway" }).click();
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 80_000 }).toBe("submitted");
  expect((await apps(sw))[0]!.title).toBe("Marketing Intern");
  expect((await left()).map((l) => l.location)).toEqual(["Paris, France"]);
  // Queued on the user's word: its posting isn't checked.
  expect(mock.calls.filter((c) => c.kind === "needs" || c.kind === "term")).toEqual([]);
});

test("skips a posting that requires a citizenship the user lacks, then applies anyway", async ({ sw, page, mock }) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true, profile });
  await run(sw, { url: posting("citizens") });
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 60_000 }).toBe("skipped");
  expect((await apps(sw))[0]!.reason).toBe("Needs a citizenship you don't have: “Applicants must be U.S. citizens.”");
  // The AI reads the one sentence and none of the Profile, and nothing is filled.
  expect(mock.calls.map((c) => c.kind)).toEqual(["needs"]);
  expect(Object.keys(mock.calls[0]!.payload!).sort()).toEqual(["sentences", "title"]);
  await page.goto(settings(sw, "applications"));
  await page.getByRole("button", { name: "Apply anyway" }).click();
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 80_000 }).toBe("submitted");
  expect(mock.calls.filter((c) => c.kind === "needs")).toHaveLength(1);
});

test("checks the role of a job whose title was unsure", async ({ sw }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true, profile });
  await run(sw, { url: posting("bridges"), title: "Engineering Intern", maybe: "Title may not match a search" });
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 60_000 }).toBe("skipped");
  expect((await apps(sw))[0]!.reason).toMatch(/^Another kind of job than you search for: “inspect bridges/);
});

test("skips an unclear title that isn't clearly a match when asked to, then applies anyway", async ({
  sw,
  page,
  mock,
}) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true, profile });
  await run(sw, { url: posting("vague"), title: "Engineering Intern", maybe: "Title" }, { unclearTitles: "only" });
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 60_000 }).toBe("skipped");
  const reason = "Its title is unclear, and its posting doesn't clearly match your searches";
  expect((await apps(sw))[0]!.reason).toBe(reason);
  await page.goto(settings(sw, "applications"));
  await expect(page.getByText(reason)).toBeVisible();
  await page.getByRole("button", { name: "Apply anyway" }).click();
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 80_000 }).toBe("submitted");
  expect(mock.calls.filter((c) => c.kind === "needs")).toHaveLength(1);
});

test("leaves out unclear titles when they are skipped, queued ones too, and applies to one put back", async ({
  sw,
  page,
  mock,
}) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true, profile });
  const feed = [
    row("Software Intern", "https://jobs.example.com/jobs/1001"),
    row("Computer Science Intern", posting("vague")),
    row("Marketing Intern", "https://jobs.example.com/jobs/1002"),
  ];
  const yolo = { ...base, batchSize: 0, feeds: [listed(feed)] };
  await sw.evaluate((yolo) => chrome.storage.local.set({ yolo }), { ...yolo, aiRelevanceCheck: false });
  const queue = async () => ((await storage<QueueItem[] | undefined>(sw, "yoloQueue")) ?? []).map((i) => i.title);
  await expect.poll(queue, { timeout: 60_000 }).toEqual(["Software Intern", "Computer Science Intern"]);
  await page.goto(settings(sw, "yolo"));
  await page.getByLabel("Jobs with unclear titles").selectOption({ label: "Skip" });
  await expect.poll(queue).toEqual(["Software Intern"]);
  if (process.env.AA_SHOT) await page.screenshot({ path: process.env.AA_SHOT, fullPage: true });
  // The next check leaves it out too, and asks the AI about no title.
  await sw.evaluate(async (yolo) => {
    await chrome.storage.local.set({ yolo: { ...yolo, enabled: false }, yoloQueue: [], yoloLeftOut: [] });
    await chrome.storage.local.set({ yolo });
  }, { ...yolo, unclearTitles: "skip" }); // prettier-ignore
  await expect.poll(queue, { timeout: 60_000 }).toEqual(["Software Intern"]);
  expect(mock.calls).toEqual([]);
  await page.goto(settings(sw, "applications"));
  await page.getByText("Last source check").click();
  await page.getByText("Jobs left out").click();
  await expect(page.getByText("Unclear title (you chose to skip these)", { exact: true })).toBeVisible();
  await sw.evaluate((yolo) => chrome.storage.local.set({ yoloQueue: [], yolo }), { ...yolo, unclearTitles: "skip", feeds: [listed(feed.slice(1))], batchSize: 5 }); // prettier-ignore
  await page.getByRole("button", { name: "Queue Contoso – Computer Science Intern anyway" }).click();
  await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 80_000 }).toBe("submitted");
  expect(mock.calls.filter((c) => c.kind === "needs")).toEqual([]);
});

for (const [name, query, item, yolo, asked, fail] of [
  ["the check is off", "citizens", {}, { skipIneligible: false }, 0, false],
  ["the AI fails", "citizens", {}, {}, 1, true],
  ["an unsure title turns out to fit", "fits", { title: "Engineering Intern", maybe: "Title" }, {}, 1, false],
  [
    "the AI fails on an unclear title that must match",
    "vague",
    { title: "Engineering Intern", maybe: "Title" },
    { unclearTitles: "only" },
    1,
    true,
  ],
  ["a clear title asks nothing", "fits", {}, {}, 0, false],
] as const)
  test(`applies when ${name}`, async ({ sw, mock }) => {
    test.setTimeout(120_000);
    if (fail)
      mock.always = (_k, _m, kind) =>
        kind === "needs" ? { status: 400, body: { error: { code: 400, message: "no", status: "INVALID_ARGUMENT" } } } : null; // prettier-ignore
    await seed(sw, { caps: true, profile });
    await run(sw, { url: posting(query), ...item }, yolo);
    await expect.poll(async () => (await apps(sw))[0]?.status, { timeout: 90_000 }).toBe("submitted");
    expect(mock.calls.filter((c) => c.kind === "needs")).toHaveLength(asked);
  });
