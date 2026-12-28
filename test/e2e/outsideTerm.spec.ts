// YOLO and jobs outside the user's availability: skipped on the description, applied to when unsure, and the settings.
import type { Worker } from "@playwright/test";
import type { Application, Yolo } from "../../src/shared/yolo";
import { BASE, expect, PROFILE, seed, storage, test } from "./extension";

const profile = {
  ...PROFILE,
  preferences: { ...PROFILE.preferences, earliestStartDate: "2090-01-01", availableUntil: "2091-12-31" },
};
const OUT = "Work term: January - April 2089.";
const app = async (sw: Worker) => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
const queue = (sw: Worker, query = "", url = `${BASE}yolo-dated-job.html${query}`) =>
  sw.evaluate(async (url) => {
    const item = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "", source: "test", postedAt: 1, addedAt: 1 }; // prettier-ignore
    const yolo = { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false, reviewFills: false, aiNavigation: false }; // prettier-ignore
    await chrome.storage.local.set({ yoloQueue: [item], yolo });
  }, url);
const settings = (sw: Worker, hash: string) =>
  `chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/${hash}`;

test("skips a job whose description is outside the availability, then applies anyway", async ({ sw, page, mock }) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true, profile });
  await queue(sw);
  await expect.poll(async () => (await app(sw))?.status, { timeout: 60_000 }).toBe("skipped");
  const { reason, term } = (await app(sw))!;
  expect(reason).toBe(`Outside your availability (Jan 2089 – Apr 2089): “${OUT}”`);
  expect(term).toHaveLength(1);
  // Nothing of the application was filled, and the AI got only the dated sentences.
  expect(mock.calls.map((c) => c.kind)).toEqual(["term"]);
  const sent = (mock.calls[0]!.payload!.sentences as { text: string }[]).map((s) => s.text);
  expect(sent).toEqual(["Applications close on October 15, 2088.", OUT]);

  await page.goto(settings(sw, "applications"));
  await page.getByRole("button", { name: "Apply anyway" }).click();
  await expect.poll(async () => (await app(sw))?.status, { timeout: 80_000 }).toBe("submitted");
  expect(mock.calls.filter((c) => c.kind === "term")).toHaveLength(1);
  expect(await storage<Application[]>(sw, "applications")).toHaveLength(1);
});

test("checks the dates before making an account, on a site whose form opens first", async ({ context, sw, mock }) => {
  test.setTimeout(90_000);
  const job = "https://jobs.lever.co/acme/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab";
  const posting = `<title>Developer Intern</title><script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    title: "Developer Intern",
    description: `Build tools our customers love. ${OUT}`,
  })}</script>`;
  const signUp = `<h1>Create Account</h1><form><input type="email" required aria-label="Email">
    <input type="password" required aria-label="Password"><input type="password" required aria-label="Verify password">
    <button>Create Account</button></form>`;
  await context.route("https://jobs.lever.co/**", (r) =>
    r.fulfill({ contentType: "text/html", body: r.request().url().endsWith("/apply") ? signUp : posting }),
  );
  await seed(sw, { caps: true, profile });
  // In a tab: the hidden page's requests can't be faked.
  await sw.evaluate(() => chrome.storage.local.set({ yoloTabHosts: ["jobs.lever.co"] }));
  await queue(sw, "", job);
  await expect.poll(async () => (await app(sw))?.status, { timeout: 60_000 }).toBe("skipped");
  expect((await app(sw))!.reason).toContain(OUT);
  expect(mock.calls.map((c) => c.kind)).toEqual(["term"]);
  expect(Object.keys((await storage<object | undefined>(sw, "vault")) ?? {})).toEqual([]);
});

for (const [name, query, asked, setup] of [
  ["its dates fit", "?fits", 0, undefined],
  ["the AI says other dates are open", "", 1, "open"],
  ["the AI fails", "", 1, "fail"],
] as const)
  test(`applies when ${name}`, async ({ sw, page, mock }) => {
    test.setTimeout(120_000);
    void page;
    if (setup === "open") mock.termOpen = true;
    if (setup === "fail")
      mock.always = (_k, _m, kind) =>
        kind === "term" ? { status: 400, body: { error: { code: 400, message: "no", status: "INVALID_ARGUMENT" } } } : null; // prettier-ignore
    await seed(sw, { caps: true, profile });
    await queue(sw, query);
    await expect.poll(async () => (await app(sw))?.status, { timeout: 90_000 }).toBe("submitted");
    // Once a job, a failed one too, whatever pages follow.
    expect(mock.calls.filter((c) => c.kind === "term")).toHaveLength(asked);
  });

test("the availability filter's settings", async ({ sw, page }) => {
  await seed(sw, { profile: { ...PROFILE, preferences: { ...PROFILE.preferences, earliestStartDate: "", availableUntil: "" } } }); // prettier-ignore
  await page.goto(settings(sw, "yolo"));
  const on = page.getByRole("checkbox", { name: "Skip jobs outside my availability" });
  const partly = page.getByLabel("Jobs that partly fit my availability", { exact: true });
  const yolo = async () => (await storage<Yolo>(sw, "yolo"))!;
  await expect(on).toBeChecked();
  await expect(partly).toHaveValue("apply");
  await expect(page.getByText("Nothing is skipped yet")).toBeVisible();
  await partly.selectOption("skip");
  await expect.poll(async () => (await yolo()).partialAvailability).toBe("skip");
  if (process.env.AA_SHOT) await page.locator(".panel-box", { has: on }).screenshot({ path: process.env.AA_SHOT });
  await on.uncheck();
  await expect(partly).toHaveCount(0);
  await expect(page.getByText("Nothing is skipped yet")).toHaveCount(0);
  await expect.poll(async () => (await yolo()).skipOutsideAvailability).toBe(false);
});
