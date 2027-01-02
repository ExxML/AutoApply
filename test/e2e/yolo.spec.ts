// YOLO mode end to end in the built extension: a queued job applied to in the hidden host, with the Gemini mock.
import type { Page, Worker } from "@playwright/test";
import type { PageFacts } from "../../src/shared/messages";
import type { ReviewField } from "../../src/shared/review";
import type { Application } from "../../src/shared/yolo";
import { EXPERIENCE } from "../mockGemini";
import type { SavedApplication } from "../../src/shared/storage";
import { BASE, expect, fillPage, PROFILE, seed, storage, test, waitDone } from "./extension";

/** The application's saved record (background savedStore), and as text: documents, then each answer as "q = a". */
async function saved(sw: Worker) {
  const [a] = await storage<Application[]>(sw, "applications");
  const s = await storage<SavedApplication>(sw, `saved:${a.key}`);
  const text = [
    `Résumé: ${s.resume.join(", ") || "None"}`,
    `Cover letter: ${s.letter.join(", ") || "None"}`,
    ...s.answers.map((g) => `  ${g.q} = ${g.a}`),
  ].join("\n");
  return { ...s, text };
}

const queue = (sw: Worker, url: string, yolo: Record<string, unknown> = {}) =>
  sw.evaluate(
    async ({ url, yolo }) => {
      await chrome.storage.local.set({
        yoloQueue: [
          {
            key: url,
            alt: "",
            url,
            company: "Acme",
            title: "Software Engineer Intern",
            location: "Vancouver",
            source: "test",
            postedAt: 1,
            addedAt: 1,
          },
        ],
        // Turning it on starts the queue; no feeds or boards, so nothing is fetched.
        yolo: {
          enabled: true,
          queries: ["Software Engineer Intern"],
          feeds: [],
          boards: [],
          aiRelevanceCheck: false,
          ...yolo,
        },
      });
    },
    { url, yolo },
  );

const tabGroups = (sw: Worker) =>
  sw.evaluate(async () =>
    (await chrome.tabGroups.query({})).map((g) => `${g.title}${g.collapsed ? " (collapsed)" : ""}`),
  );

/** Collapses the only tab group, as the user could, and waits for YOLO to open it again. */
async function collapseGroup(sw: Worker) {
  const collapsed = await sw.evaluate(async () => {
    const seen: boolean[] = [];
    chrome.tabGroups.onUpdated.addListener((g) => void seen.push(g.collapsed));
    const [group] = await chrome.tabGroups.query({});
    await chrome.tabGroups.update(group.id, { collapsed: true });
    await new Promise((r) => setTimeout(r, 1000));
    return seen;
  });
  expect(collapsed).toEqual([true, false]);
}

const outcome = (sw: Worker) =>
  expect.poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0]?.status, {
    timeout: 90_000,
    intervals: [500],
  });

test("with review and navigation off, waits through multiple rendering stages as main does", async ({ sw, mock }) => {
  test.setTimeout(60_000);
  await seed(sw, { caps: true, settings: { reviewFills: false } });
  await queue(sw, `${BASE}yolo-delayed-form.html`, { reviewFills: false, aiNavigation: false, tabFallback: false });
  await expect
    .poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0], { timeout: 30_000 })
    .toBeTruthy();
  const [application] = await storage<Application[]>(sw, "applications");
  expect(application, JSON.stringify(application)).toMatchObject({ status: "submitted" });
  expect(mock.calls_("review")).toHaveLength(0);
  expect(mock.calls_("navigate")).toHaveLength(0);
});

test("waits for a page that shows only that it is loading instead of giving up on it", async ({ sw, mock }) => {
  test.setTimeout(60_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-loading.html`);
  await outcome(sw).toBe("submitted");
  expect(mock.calls_("navigate")).toHaveLength(0);
});

test("gives a page that keeps showing the same step a while to move on, pressing nothing", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-slow-step.html`, { aiNavigation: false });
  await outcome(sw).toBe("submitted");
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("presses"))).toBe("2");
});

test("still stops at a step the page never leaves, and logs the attempt", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-slow-step.html?never`, { aiNavigation: false });
  await outcome(sw).toBe("failed");
  expect((await storage<Application[]>(sw, "applications"))[0].reason).toMatch(/^Stuck at the same form step/);
  await expect
    .poll(() => storage(sw, "yoloAttempts"))
    .toMatchObject([{ first: true, status: "failed", site: "localhost", page: expect.stringContaining("Saved 2") }]);
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("presses"))).toBe("2");
});

test("never sends a form again when the page after Submit isn't known as its confirmation", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-sent-unsaid.html`, { aiNavigation: false });
  await expect
    .poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0], { timeout: 60_000 })
    .toMatchObject({ status: "blocked", reason: expect.stringMatching(/^Submit was pressed/) });
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("sends"))).toBe("1");
});

test("never applies again when Submit leads back to the posting", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-sent-back.html`, { aiNavigation: false });
  await expect
    .poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0], { timeout: 60_000 })
    .toMatchObject({ status: "blocked", reason: expect.stringMatching(/^Submit was pressed/) });
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("sends"))).toBe("1");
});

test("sends a form once when it stays, emptied, over its confirmation", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-sent-in-place.html`, { aiNavigation: false });
  await outcome(sw).toBe("submitted");
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("sends"))).toBe("1");
});

for (const answer of ["no", "yes"])
  test(`a sign-up's ticked job alerts follow the Profile's ${answer}`, async ({ sw, page }) => {
    test.setTimeout(120_000);
    await seed(sw, {
      caps: true,
      profile: { ...PROFILE, background: { consentToJobOpportunities: answer } },
      settings: { reviewFills: false },
    });
    await queue(sw, `${BASE}yolo-signup-alerts.html`, {
      aiNavigation: false,
      reviewFills: false,
      email: "ada@example.com",
    });
    await outcome(sw).toBe("submitted");
    await page.goto(BASE + "no-form.html");
    expect(await page.evaluate(() => localStorage.getItem("ticked"))).toBe(
      answer === "no" ? "similar-no,terms" : "alerts,campaign,similar-yes,terms",
    );
  });

/** Jobs that share one site account (yolo-account.html), the password saved for it being one the site refuses. */
async function accountJobs(sw: Worker, page: Page, n: number, site: Record<string, string> = {}) {
  await seed(sw, { caps: true, settings: { reviewFills: false } });
  await page.goto(BASE + "no-form.html");
  await page.evaluate((site) => {
    localStorage.clear();
    for (const [k, v] of Object.entries({ pw: "Known-to-the-site-1", ...site })) localStorage.setItem(k, v);
  }, site);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html`);
  const added = await page.evaluate(() =>
    chrome.runtime.sendMessage({
      type: "YOLO_ADD_ACCOUNT",
      url: "http://localhost:5501/jobs/yolo-account.html",
      company: "Acme",
      email: "ada@example.com",
      password: "Old-refused-1",
    }),
  );
  expect(added).toEqual({ ok: true });
  await sw.evaluate(
    async ({ base, n }) => {
      await chrome.storage.local.set({
        yoloQueue: Array.from({ length: n }, (_, i) => ({
          key: `job-${i + 1}`,
          url: `${base}yolo-account.html?job=${i + 1}`,
          company: "Acme",
          title: `Software Engineer Intern ${i + 1}`,
          source: "test",
          postedAt: 100 - i,
          addedAt: 1,
        })),
        yolo: {
          enabled: true,
          queries: ["Software Engineer Intern"],
          feeds: [],
          boards: [],
          aiRelevanceCheck: false,
          reviewFills: false,
          aiNavigation: false,
          email: "ada@example.com",
        },
      });
    },
    { base: BASE, n },
  );
}

/** What was tried on the site, in order. */
const tried = async (page: Page) => {
  await page.goto(BASE + "no-form.html");
  return (await page.evaluate(() => localStorage.getItem("log") ?? "")).split(";").filter(Boolean);
};
const idle = (sw: Worker, waiting: number) =>
  expect
    .poll(
      () =>
        sw.evaluate(async () => {
          const { yoloRun } = await chrome.storage.session.get("yoloRun");
          const { yoloQueue } = await chrome.storage.local.get("yoloQueue");
          const q = yoloQueue as { account?: string }[];
          return { running: !!yoloRun, queued: q.length, waiting: q.filter((i) => i.account).length };
        }),
      { timeout: 150_000, intervals: [1000] },
    )
    .toEqual({ running: false, queued: waiting, waiting });

test("tries a refused password once for all of a site's jobs, which wait for the user", async ({ sw, page }) => {
  test.setTimeout(200_000);
  await accountJobs(sw, page, 4);
  // No inbox to read the reset from: the first job is the user's, the others go to the sign-in and back to the queue.
  await idle(sw, 3);
  expect(await tried(page)).toEqual(["refused", "reset"]);
  const apps = await storage<Application[]>(sw, "applications");
  expect(apps.map((a) => [a.key, a.status])).toEqual([["job-1", "blocked"]]);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html`);
  const status = await page.evaluate(() => chrome.runtime.sendMessage({ type: "YOLO_STATUS" }));
  expect(status.warnings).toEqual([expect.stringMatching(/^3 jobs waiting for your localhost account: /)]);
  expect(status.phase).toBe("waiting");
  // The user adds the right password: the waiting jobs go on by themselves.
  const added = await page.evaluate(() =>
    chrome.runtime.sendMessage({
      type: "YOLO_ADD_ACCOUNT",
      url: "http://localhost:5501/jobs/yolo-account.html",
      company: "Acme",
      email: "ada@example.com",
      password: "Known-to-the-site-1",
    }),
  );
  expect(added).toEqual({ ok: true });
  await idle(sw, 0);
  expect(await tried(page)).toEqual(["refused", "reset", "sent 2", "sent 3", "sent 4"]);
  expect(await storage(sw, "accountState")).toEqual({});
});

test("leaves an account its site locked alone, and goes on once the lock is over", async ({ sw, page }) => {
  test.setTimeout(200_000);
  await accountJobs(sw, page, 2, { lockAt: "1" });
  await idle(sw, 2);
  expect(await tried(page)).toEqual(["refused"]);
  expect(await storage<Application[] | undefined>(sw, "applications")).toBeFalsy();
  const [state] = Object.values(await storage<Record<string, { locked: boolean; until: number }>>(sw, "accountState"));
  expect(state).toMatchObject({ locked: true });
  const alarm = await sw.evaluate(() => chrome.alarms.get("yolo-accounts"));
  expect(alarm!.scheduledTime).toBeGreaterThanOrEqual(state.until - 1000);
  // An hour later the lock is off and, as it happens, the site takes the password.
  await page.evaluate(() => {
    localStorage.removeItem("locked");
    localStorage.setItem("pw", "Old-refused-1");
  });
  await sw.evaluate(async () => {
    const { accountState } = await chrome.storage.local.get("accountState");
    for (const s of Object.values(accountState as Record<string, { until: number }>)) s.until = Date.now() - 1;
    await chrome.storage.local.set({ accountState });
    await chrome.alarms.create("yolo-accounts", { when: Date.now() });
  });
  await idle(sw, 0);
  expect(await tried(page)).toEqual(["refused", "sent 1", "sent 2"]);
});

/** Stands in for the YOLO inbox: every mail in it is `html`. */
const inbox = (sw: Worker, html: string) =>
  sw.evaluate(async (html) => {
    const real = fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://gmail.googleapis.com/")) return real(input, init);
      const body = /\/messages\?/.test(url)
        ? { messages: [{ id: "m1" }] }
        : { internalDate: String(Date.now()), payload: { mimeType: "text/html", body: { data: btoa(html) } } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    await chrome.storage.session.set({ gmailToken: { token: "t", exp: Date.now() + 3600e3 } });
  }, html);

test("types the emailed code a form's Submit asks for in a dialog, and sends the form once", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await inbox(sw, `<p>Your verification code is 482913.</p>`);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-verify-dialog.html`, {
    aiNavigation: false,
    gmailClientId: "c",
    gmailClientSecret: "s",
  });
  await outcome(sw).toBe("submitted");
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("sends"))).toBe("1");
});

test("resets a refused password by its emailed link once, then signs in for every job", async ({ sw, page }) => {
  test.setTimeout(200_000);
  await inbox(sw, `<a href="http://localhost:5501/jobs/yolo-account.html?reset">Reset password</a>`);
  // Workday's words for a password that works no more (Alchemax).
  const said = "You need to reset your password due to an administrator request. Click Forgot Password to continue.";
  await accountJobs(sw, page, 3, { said });
  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({ yolo: { ...(yolo as object), gmailClientId: "c", gmailClientSecret: "s" } });
  });
  await idle(sw, 0);
  expect(await tried(page)).toEqual(["refused", "reset", "set", "sent 1", "sent 2", "sent 3"]);
  expect(await storage(sw, "accountState")).toEqual({});
});

for (const reviewFills of [false, true]) {
  test(`applies to a queued job with YOLO review ${reviewFills ? "on" : "off"} and manual review ${reviewFills ? "off" : "on"}`, async ({
    context,
    sw,
    page,
    mock,
  }) => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true, settings: { reviewFills: !reviewFills } });
    const pages = context.pages().length;
    await queue(sw, `${BASE}yolo-job.html`, { reviewFills, aiNavigation: !reviewFills });
    await outcome(sw).toBe("submitted");
    const [a] = await storage<Application[]>(sw, "applications");
    expect(a).toMatchObject({ mode: "yolo", company: "Acme", reason: "" });
    expect(a.doneUrl).toContain("yolo-thanks.html");
    // Made-up answers are logged for review; profile answers are not.
    expect(a.guesses).toEqual([{ q: "Do you have any offer deadlines?", a: "No" }]);
    expect(mock.calls_("guess")).toHaveLength(1);
    expect(mock.calls_("essay").length).toBeGreaterThan(0);
    expect(mock.calls_("review").length > 0).toBe(reviewFills);
    expect(mock.calls_("navigate")).toHaveLength(0);
    // Shared hosts keep each employer's account separate, with its password encrypted.
    const vault = await storage<Record<string, { email: string; ct: string }>>(sw, "vault");
    expect(Object.keys(vault)).toEqual(["localhost|acme"]);
    expect(vault["localhost|acme"].email).toBe("ada@example.com");
    expect(vault["localhost|acme"].ct).toMatch(/\S/);
    expect(context.pages().length).toBe(pages);
    void page;
    // Done: the hidden page's renderer is let go.
    await expect.poll(() => sw.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);
  });
}

test("with its review failing, lists a required answer the audit doubts as a guess, and applies", async ({
  sw,
  mock,
}) => {
  test.setTimeout(60_000);
  mock.always = (_k, _m, kind) =>
    kind === "review"
      ? { status: 400, body: { error: { code: 400, message: "no", status: "INVALID_ARGUMENT" } } }
      : null;
  mock.unsupported = /school/i;
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-school.html`);
  await outcome(sw).toBe("submitted");
  expect(mock.calls_("audit")).toHaveLength(1);
  const [{ guesses }] = await storage<Application[]>(sw, "applications");
  expect(guesses.map((g) => g.q)).toEqual(["School"]);
  expect(guesses[0].a).not.toBe("");
});

test("lists an answer the review finds to be a guess, leaving it as it is", async ({ sw, mock }) => {
  mock.review = (payload) => ({
    fields: (payload.fields as { id: string; question: string; shown: string }[]).map((f) =>
      f.question === "School"
        ? { fieldId: f.id, verdict: "wrong", answer: f.shown, reason: "Not in the data", sources: ["guess"] }
        : { fieldId: f.id, verdict: "ok" },
    ),
    missed: [],
    reveal: [],
  });
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-school.html`);
  await outcome(sw).toBe("submitted");
  const [{ guesses }] = await storage<Application[]>(sw, "applications");
  expect(guesses.map((g) => g.q)).toEqual(["School"]);
  expect(guesses[0].a).not.toBe("");
  // Nothing was changed, so nothing is reviewed again.
  expect(mock.calls_("review")).toHaveLength(1);
});

test("keeps a board-sourced application on the employer's form after signup", async ({ sw, page }) => {
  const listing = "https://ca.indeed.com/viewjob?jk=4451d7e5ec9ecae3";
  const posting = `${BASE}1616`;
  const application = `${BASE}plain.html`;
  await seed(sw);
  await page.goto(application);
  const facts: PageFacts = {
    text: "Application form",
    title: "Application form",
    path: new URL(application).pathname,
    headings: "Application form",
    alerts: "",
    fields: 4,
    requiredFields: 4,
    passwords: 0,
    codeInput: false,
    captcha: false,
    scored: false,
    embedded: false,
    apply: false,
    applyKind: "none",
    applyInForm: false,
    onward: true,
  };
  const replies = await sw.evaluate(
    async ({ application, urls, facts }) => {
      const tabId = (await chrome.tabs.query({})).find((tab) => tab.url === application)?.id;
      if (tabId === undefined) throw new Error("The application tab is missing");
      const replies = [];
      try {
        for (const url of urls) {
          const now = Date.now();
          await chrome.storage.session.set({
            yoloRun: {
              id: crypto.randomUUID(),
              item: { key: url, alt: "", url, title: "Software Engineer Intern" },
              mode: "apply",
              host: "tab",
              tabId,
              startedAt: now,
              stepAt: now,
              helloAt: now,
              steps: ["signup|/account|Create Account|2"],
              guesses: [],
            },
          });
          const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId },
            args: [facts],
            func: (facts) => chrome.runtime.sendMessage({ type: "YOLO_STEP", url: location.href, facts, guesses: [] }),
          });
          replies.push(result);
        }
      } finally {
        await chrome.storage.session.remove("yoloRun");
      }
      return replies;
    },
    { application, urls: [listing, posting], facts },
  );

  expect(replies).toEqual([
    { kind: "form", refused: false },
    { kind: "form", refused: false, goto: posting },
  ]);
});

test("opens a job-detail Apply CTA even when page chrome has several fields", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-job-with-controls.html`);
  await outcome(sw).toBe("submitted");
});

test("opens a posting beside a required talent community signup", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-job-with-community.html`);
  await outcome(sw).toBe("submitted");
});

test("answers a field the page rejected though it wasn't marked required", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-optional-marked.html`);
  await outcome(sw).toBe("submitted");
  // Guessed on the page the submit left: still logged for review.
  const [a] = await storage<Application[]>(sw, "applications");
  expect(a.guesses).toEqual([{ q: "Which team are you most interested in?", a: "Payments" }]);
});

test("waits out a rate limit on a drafted cover letter instead of handing the job to the user", async ({
  sw,
  page,
  mock,
}) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  // Drafts turned down on every key for the next 6 s, as a per-minute quota does.
  let until = 0;
  mock.always = (_key, _model, kind) =>
    kind === "essay" && (until ||= Date.now() + 6000) > Date.now()
      ? {
          status: 429,
          body: {
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "You exceeded your current quota.",
              details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "6s" }],
            },
          },
        }
      : null;
  await queue(sw, `${BASE}yolo-cover-letter.html`);
  await outcome(sw).toBe("submitted");
  // The saved application names what was uploaded and keeps the letter's PDF.
  const log = await saved(sw);
  expect(log.text).toContain("Résumé: None");
  expect(log.text).toMatch(/Cover letter: Generated \(\w+_Cover_Letter\.pdf\)/);
  expect(log.files).toEqual([{ name: expect.stringMatching(/_Cover_Letter\.pdf$/), base64: expect.any(String) }]);
  expect(atob(log.files[0].base64)).toMatch(/^%PDF/);
});

test("asks for pay from the posting's range after Apply leads to another page", async ({ sw, page }) => {
  test.setTimeout(120_000);
  const desiredCompensation = { amount: "20", currency: "CAD", period: "hour", strategy: "q1" };
  const profile = { ...PROFILE, preferences: { ...PROFILE.preferences, desiredCompensation } };
  await seed(sw, { caps: true, profile });
  void page;
  await queue(sw, `${BASE}yolo-job-pay.html`);
  await outcome(sw).toBe("submitted");
  expect((await saved(sw)).text).toContain("Desired hourly pay = $42.50");
});

test("corrects a site's preselected country to the profile's", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-default-country.html`);
  await outcome(sw).toBe("submitted");
  expect((await saved(sw)).text).toContain("Province = British Columbia");
});

test("sets the country before reading a region dropdown above it", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-dependent-region.html`, { reviewFills: false });
  await outcome(sw).toBe("submitted");
  expect((await saved(sw)).text).toContain("Province = British Columbia");
});

test("submits the date supplied by review in the field's day-first format", async ({ sw, page, mock }) => {
  mock.review = (payload) => ({
    fields: (payload.fields as ReviewField[]).map((f) =>
      f.question === "Date Available" && f.shown !== "03/05/2027"
        ? {
            fieldId: f.id,
            verdict: "fill",
            answer: "03/05/2027",
            sources: ["preferences.earliestStartDate"],
          }
        : { fieldId: f.id, verdict: "ok" },
    ),
    missed: [],
    reveal: [],
  });
  // No start date in the Profile, which would answer it before the review.
  await seed(sw, {
    caps: true,
    profile: { ...PROFILE, preferences: { ...PROFILE.preferences, earliestStartDate: "" } },
  });
  void page;
  await queue(sw, `${BASE}yolo-day-first-date.html`);
  await outcome(sw).toBe("submitted");
  expect((await saved(sw)).text).toContain("Date Available = 03/05/2027");
});

test("queues a job again when short rate limits keep coming", async ({ sw, page, mock }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  // Every mapping call turned down, each time with a retry allowed in a second.
  mock.always = (_key, _model, kind) =>
    kind === "map"
      ? {
          status: 429,
          body: {
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "You exceeded your current quota.",
              details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "1s" }],
            },
          },
        }
      : null;
  await queue(sw, `${BASE}yolo-reveal.html`);
  await expect
    .poll(async () => (await storage<{ pauseReason: string }>(sw, "yoloState"))?.pauseReason, { timeout: 90_000 })
    .toBe("AI usage limit reached");
  expect((await storage<unknown[]>(sw, "applications")) ?? []).toEqual([]);
  expect(await storage<unknown[]>(sw, "yoloQueue")).toHaveLength(1);
});

test("opens a posting whose application is collapsed in the page", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-collapsed.html`);
  await outcome(sw).toBe("submitted");
  // A résumé uploaded untailored is named by its document's label.
  expect((await saved(sw)).text).toContain("Résumé: Résumé\nCover letter: None");
});

test.describe("a résumé the site kept from another application", () => {
  /** What the application went out with, and how often a file was chosen. */
  const apply = async (sw: Worker, page: Page, mode: string, resumeUpload = "variants") => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true });
    if (resumeUpload === "tailor") {
      await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/documents`);
      await page.getByLabel("Résumé for AI tailoring (.tex)").setInputFiles("test/fixtures/latex/jake.tex");
      await expect.poll(() => storage(sw, "tailorResume"), { timeout: 30_000 }).toBeTruthy();
    }
    const url = `${BASE}yolo-held-resume.html?${mode}`;
    await queue(sw, url, { reviewFills: false, aiNavigation: false, resumeUpload });
    await outcome(sw).toBe("submitted");
    await page.goto(BASE + "no-form.html");
    const [sent, uploads] = await page.evaluate(() => ["sent", "uploads"].map((k) => localStorage.getItem(k)));
    return { sent: JSON.parse(sent!) as { name: string; text: string }[], uploads };
  };
  const ours = { name: "ada-resume.pdf", text: "%PDF-1.4" };

  for (const mode of ["plain", "eightfold", "icims"])
    test(`is replaced once (${mode})`, async ({ sw, page }) => {
      expect(await apply(sw, page, mode)).toEqual({ sent: [ours], uploads: "1" });
      expect((await saved(sw)).resume).toEqual(["Résumé"]);
    });

  test("is replaced by the one tailored for this job", async ({ sw, page }) => {
    const { sent, uploads } = await apply(sw, page, "eightfold", "tailor");
    expect([sent.length, sent[0].text.slice(0, 4), uploads]).toEqual([1, "%PDF", "1"]);
    expect((await saved(sw)).resume[0]).toMatch(/_Resume\.pdf|Untailored/);
  });

  test("is replaced through the box beside the account's résumés, without asking the AI", async ({
    sw,
    page,
    mock,
  }) => {
    expect(await apply(sw, page, "signedin")).toEqual({ sent: [ours], uploads: "1" });
    expect(JSON.stringify(mock.calls_("map"))).not.toContain("Upload new");
  });

  test("is replaced by a new letter where it is a cover letter", async ({ sw, page }) => {
    const { sent, uploads } = await apply(sw, page, "letter");
    expect([sent.length, sent[0].text, uploads]).toEqual([1, "%PDF-1.4", "1"]);
    expect((await saved(sw)).letter).toEqual([expect.stringMatching(/^Generated/)]);
  });

  for (const [mode, why] of [
    ["several", "in a box for several files (Workday)"],
    ["docx", "when the box refuses ours"],
  ])
    test(`goes out as before ${why}`, async ({ sw, page }) => {
      expect(await apply(sw, page, mode)).toEqual({ sent: [{ name: "ada-resume.pdf", text: "old" }], uploads: null });
    });
});

test("fills again a field the page rejected, though it holds what we typed", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-rejected-place.html`);
  await outcome(sw).toBe("submitted");
});

test("waits for a form's late section, and closes terms that were only to be read", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-late-section.html`);
  await outcome(sw).toBe("submitted");
});

test("replaces the work entries a site's résumé parser wrote with the profile's", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, profile: { ...PROFILE, experience: EXPERIENCE } });
  void page;
  await queue(sw, `${BASE}yolo-parsed-entries.html`);
  await outcome(sw).toBe("submitted");
  const { text } = await saved(sw);
  for (const want of ["Analytical Engines Ltd", "Software Engineer Intern", "Built analytics tooling.", "2025-01-01"])
    expect(text).toContain(`= ${want} [`);
  for (const want of ["Babbage & Co", "Lab Assistant Intern", "Kept the lab running.", "2022-06-01", "2022-08-01"])
    expect(text).toContain(`= ${want} [`);
  // The project listed as a job, and the third entry for a profile with two, are gone; no parsed value is kept.
  for (const parsed of [
    "Difference Engine",
    "Title Unknown",
    "A side project.",
    "Built tools.",
    "Fixed things.",
    "2026-04-01",
  ])
    expect(text).not.toContain(parsed);
  expect(text).not.toContain("[prefilled]");
  // Its past job as the current one was emptied by the profile, not by a second look of the AI review.
  expect(text).toContain("Current company = (blank)");
});

test("saves every job and degree where the save reads like the button that opened the entry (Oracle)", async ({
  sw,
  page,
}) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, profile: { ...PROFILE, experience: EXPERIENCE } });
  await queue(sw, `${BASE}yolo-timeline-entries.html`, { reviewFills: false, aiNavigation: false, tabFallback: false });
  await outcome(sw).toBe("submitted");
  await page.goto(BASE + "no-form.html");
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("entries")))!)).toEqual({
    experiences: [
      ["Analytical Engines Ltd", "Software Engineer Intern"],
      ["Babbage & Co", "Lab Assistant Intern"],
    ],
    educations: [["Massachusetts Institute of Technology"]],
  });
});

test("refills a site's fixed work slots from the profile and empties the one past it", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true, profile: { ...PROFILE, experience: EXPERIENCE } });
  void page;
  await queue(sw, `${BASE}yolo-parsed-slots.html`);
  await outcome(sw).toBe("submitted");
  const { text } = await saved(sw);
  const rows = text
    .split("\n")
    .map((l) => l.trim().replace(/ \[\w+\]$/, ""))
    .filter((l) => /^(Employer|Title|Start Date Month|Start Date Year) = /.test(l));
  expect(rows.sort()).toEqual(
    [
      "Employer = Analytical Engines Ltd",
      "Title = Software Engineer Intern",
      "Start Date Month = Jan",
      "Start Date Year = 2025",
      "Employer = Babbage & Co",
      "Title = Lab Assistant Intern",
      "Start Date Month = Jun",
      "Start Date Year = 2022",
      "Employer = (blank)",
      "Title = (blank)",
      "Start Date Month = (blank)",
      "Start Date Year = (blank)",
    ].sort(),
  );
});

test("parks a background tab at its CAPTCHA, then finishes it in place once the user opens it", async ({
  context,
  sw,
  page,
}) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true });
  const url = `${BASE}yolo-captcha.html`;
  await queue(sw, url);
  // The hidden frame met the bot check: the site's later jobs start in a tab.
  await expect.poll(() => storage(sw, "yoloTabHosts"), { timeout: 60_000 }).toEqual(["localhost"]);
  await expect
    .poll(() => context.pages().find((p) => p.url().includes("yolo-captcha")), { timeout: 30_000 })
    .toBeTruthy();
  const tab = context.pages().find((p) => p.url().includes("yolo-captcha"))!;
  await expect.poll(() => tabGroups(sw)).toEqual(["AutoApply"]);
  await collapseGroup(sw);
  // The form is filled first, so the challenge is all that's left for the user.
  await expect(tab.locator("#fn")).not.toHaveValue("", { timeout: 60_000 });
  // Parked: the user is told, the run slot is free for the next job, and the filled tab stays as it is.
  await expect
    .poll(() => sw.evaluate(async () => Object.keys(await chrome.notifications.getAll())), { timeout: 60_000 })
    .toContain(`yolo:${url}`);
  await outcome(sw).toBe("blocked");
  expect(await sw.evaluate(async () => (await chrome.storage.session.get("yoloRun")).yoloRun)).toBeUndefined();
  expect(tab.isClosed()).toBe(false);
  expect(await tabGroups(sw)).toEqual(["AutoApply Blocked"]);
  await collapseGroup(sw);
  const filled = await tab.locator("#fn").inputValue();
  // The site's own address for the job, reached after the CAPTCHA (SuccessFactors' sign-up): still the same entry.
  await sw.evaluate(async (url) => {
    const { yoloParked } = (await chrome.storage.session.get("yoloParked")) as { yoloParked: Record<string, object> };
    yoloParked[url] = { ...yoloParked[url], atsUrl: "https://boards.greenhouse.io/acme/jobs/123" };
    await chrome.storage.session.set({ yoloParked });
  }, url);
  // Opening it (the notification, or Open in Applications) drives the same page on: nothing starts over.
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  await page.evaluate((key) => chrome.runtime.sendMessage({ type: "YOLO_RESUME", key }), url);
  await expect
    .poll(() =>
      sw.evaluate(
        async () =>
          ((await chrome.storage.session.get("yoloRun")).yoloRun as { adopted?: boolean } | undefined)?.adopted,
      ),
    )
    .toBe(true);
  await expect.poll(() => tabGroups(sw)).toEqual(["AutoApply"]);
  expect(await tab.locator("#fn").inputValue()).toBe(filled);
  // The user solves it and leaves: the run submits and closes the tab.
  await tab.evaluate(() => document.querySelector("iframe")?.remove());
  await outcome(sw).toBe("submitted");
  await expect.poll(() => tab.isClosed(), { timeout: 10_000 }).toBe(true);
  const apps = (await storage(sw, "applications")) as { key: string }[];
  expect(apps.map((x) => x.key)).toEqual([url]);
});

test("a resumed run stuck on a page waits in its tab, then carries on there once the user presses Continue YOLO", async ({
  context,
  sw,
  page,
}) => {
  test.setTimeout(150_000);
  await seed(sw, { caps: true });
  const url = `${BASE}yolo-stuck.html`;
  await sw.evaluate(async (url) => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({
      yolo: { ...(yolo as object), aiNavigation: false },
      applications: [
        {
          key: url,
          alt: "",
          url,
          company: "Acme",
          title: "Data Intern",
          location: "",
          source: "test",
          doneUrl: "",
          mode: "yolo",
          status: "failed",
          reason: "No Next or Submit button",
          guesses: [],
          notes: [],
          at: 1,
        },
      ],
    });
  }, url);
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  await page.evaluate((key) => chrome.runtime.sendMessage({ type: "YOLO_RESUME", key }), url);
  await expect
    .poll(() => context.pages().find((p) => p.url().includes("yolo-stuck")), { timeout: 30_000 })
    .toBeTruthy();
  const tab = context.pages().find((p) => p.url().includes("yolo-stuck"))!;
  const go = tab.getByRole("button", { name: "Continue YOLO" });
  await expect(go).toBeVisible({ timeout: 90_000 });
  // Told again and recorded for them, the run slot free, and the filled page left as it is.
  await expect
    .poll(() => sw.evaluate(async () => Object.keys(await chrome.notifications.getAll())))
    .toContain(`yolo:${url}`);
  await outcome(sw).toBe("blocked");
  expect(await sw.evaluate(async () => (await chrome.storage.session.get("yoloRun")).yoloRun)).toBeUndefined();
  await expect(tab.locator("#fn")).not.toHaveValue("");
  // The user does the part YOLO couldn't, then hands it back: the run goes on from this page, nothing starts over.
  await tab.evaluate(() => (document.getElementById("go")!.hidden = false));
  await go.click();
  await outcome(sw).toBe("submitted");
  await expect.poll(() => tab.isClosed(), { timeout: 10_000 }).toBe(true);
});

test("waits out a challenge page in a background tab instead of failing", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-challenge.html`);
  await outcome(sw).toBe("submitted");
});

test("hands a DataDome CAPTCHA to the user instead of failing the hidden run", async ({ sw, page }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-datadome-captcha.html`);
  await expect
    .poll(() => sw.evaluate(async () => Object.keys(await chrome.notifications.getAll())), { timeout: 90_000 })
    .toContain(`yolo:${BASE}yolo-datadome-captcha.html`);
  // Parked for the user, not failed.
  await outcome(sw).toBe("blocked");
});

test("stops at the batch size", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  void page;
  await queue(sw, `${BASE}yolo-job.html`, { batchSize: 0 });
  await expect
    .poll(async () => (await storage<{ pauseReason: string }>(sw, "yoloState"))?.pauseReason)
    .toBe("Batch done");
  expect(await storage(sw, "yoloQueue")).toHaveLength(1);
});

test("force starts a fresh batch from the popup and schedules the next one a full interval later", async ({
  sw,
  page,
}) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  await sw.evaluate(async () => {
    const batchAt = Date.now() - 60_000;
    await chrome.storage.local.set({
      yoloState: { batchAt, batchJobs: ["previous"] },
      applications: [{ key: "previous", url: "https://example.com/previous", status: "submitted", at: batchAt + 1 }],
    });
  });
  await queue(sw, `${BASE}yolo-job.html`, { batchSize: 1, intervalMin: 120 });
  await expect
    .poll(async () => (await storage<{ pauseReason: string }>(sw, "yoloState"))?.pauseReason)
    .toBe("Batch done");
  // Give the old schedule a different deadline so retaining it would fail the test.
  await sw.evaluate(() => chrome.alarms.create("yolo", { delayInMinutes: 30, periodInMinutes: 120 }));
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  const toggle = page.getByRole("switch", { name: "YOLO Mode" });
  await expect(toggle).toBeChecked();
  await expect(toggle).toContainText("Last batch: 1 of 1 attempted · 1 submitted");

  const before = await sw.evaluate(() => Date.now());
  await page.getByRole("button", { name: "Force start batch" }).click();
  await expect
    .poll(async () => (await storage<{ batchAt: number }>(sw, "yoloState")).batchAt)
    .toBeGreaterThanOrEqual(before);
  const { batchAt } = await storage<{ batchAt: number }>(sw, "yoloState");
  const alarm = await sw.evaluate(() => chrome.alarms.get("yolo"));
  expect(alarm).toMatchObject({ scheduledTime: batchAt + 120 * 60_000, periodInMinutes: 120 });
  expect(await storage(sw, "yolo")).toMatchObject({ enabled: true, intervalMin: 120, batchSize: 1 });
  await expect(toggle).toBeChecked();
  await expect.poll(async () => (await storage<Application[]>(sw, "applications")).length, { timeout: 90_000 }).toBe(2);
  const apps = await storage<Application[]>(sw, "applications");
  expect(apps.find((a) => a.key === "previous")?.status).toBe("submitted");
  expect(apps.find((a) => a.key !== "previous")).toMatchObject({ status: "submitted", mode: "yolo" });
  await page.reload();
  await expect(toggle).toContainText("Last batch: 1 of 1 attempted · 1 submitted");

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Force start batch" })).toHaveCount(0);
  expect(await sw.evaluate(() => chrome.alarms.get("yolo"))).toBeUndefined();
});

test("force starts a batch during discovery while preserving an AI usage pause", async ({ context, sw, page }) => {
  await seed(sw, { caps: true });
  let release!: () => void;
  let started!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const discovering = new Promise<void>((resolve) => (started = resolve));
  let requests = 0;
  await context.route("https://autoapply.test/jobs.json", async (route) => {
    requests++;
    started();
    await held;
    await route.fulfill({ contentType: "application/json", body: "[]" });
  });
  await queue(sw, `${BASE}yolo-job.html`, {
    batchSize: 0,
    intervalMin: 120,
    feeds: ["https://autoapply.test/jobs.json"],
  });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  await page.evaluate(() => chrome.runtime.sendMessage({ type: "YOLO_CHECK_NOW" }));
  await discovering;
  const pausedUntil = await sw.evaluate(async () => {
    const pausedUntil = Date.now() + 60_000;
    const { yoloState } = await chrome.storage.local.get("yoloState");
    await chrome.storage.local.set({
      yoloState: { ...(yoloState as object), pausedUntil, pauseReason: "AI usage limit reached" },
    });
    return pausedUntil;
  });
  const before = await sw.evaluate(() => Date.now());
  try {
    await page.getByRole("button", { name: "Force start batch" }).click();
    await expect
      .poll(async () => (await storage<{ batchAt: number }>(sw, "yoloState")).batchAt)
      .toBeGreaterThanOrEqual(before);
    expect(await storage(sw, "yoloState")).toMatchObject({ pausedUntil, pauseReason: "AI usage limit reached" });
    expect(requests).toBe(1);
  } finally {
    release();
  }
  await expect
    .poll(async () => (await storage<{ lastCheckAt: number }>(sw, "yoloState")).lastCheckAt)
    .toBeGreaterThanOrEqual(before);
  expect(await storage(sw, "yoloState")).toMatchObject({ pausedUntil, pauseReason: "AI usage limit reached" });
  expect(await storage(sw, "yoloQueue")).toHaveLength(1);
});

test("force batch requires YOLO to be on with a search and leaves its off state alone", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  for (const yolo of [
    { enabled: false, queries: ["x"] },
    { enabled: true, queries: [] },
  ]) {
    await sw.evaluate(async (yolo) => {
      await chrome.storage.local.set({ yolo: { ...yolo, feeds: [], boards: [] } });
    }, yolo);
    const r = await page.evaluate(() => chrome.runtime.sendMessage({ type: "YOLO_FORCE_BATCH" }));
    expect(r.error.message).toMatch(/Turn on YOLO with a job search/);
    expect(await storage(sw, "yolo")).toMatchObject(yolo);
    expect(await sw.evaluate(() => chrome.alarms.get("yolo"))).toBeUndefined();
  }
  await page.reload();
  await expect(page.getByRole("button", { name: "Force start batch" })).toHaveCount(0);
});

for (const enabled of [false, true]) {
  test(`applies queued jobs from the popup without discovery with YOLO ${enabled ? "on" : "off"}`, async ({
    context,
    sw,
    page,
  }) => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true });
    let requests = 0;
    await context.route("https://autoapply.test/queued-batch.json", async (route) => {
      requests++;
      await route.fulfill({ contentType: "application/json", body: "[]" });
    });
    const batchAt = await sw.evaluate(async () => {
      const batchAt = Date.now() - 60_000;
      await chrome.storage.local.set({
        yoloState: { batchAt, batchJobs: ["previous"] },
        applications: [{ key: "previous", url: "https://example.com/previous", status: "submitted", at: batchAt + 1 }],
      });
      return batchAt;
    });
    await queue(sw, `${BASE}yolo-job.html`, {
      enabled,
      batchSize: 1,
      intervalMin: 120,
      feeds: ["https://autoapply.test/queued-batch.json"],
    });
    const id = new URL(sw.url()).host;
    await page.goto(`chrome-extension://${id}/src/popup/index.html`);
    const apply = page.getByRole("button", { name: "Apply queued jobs" });
    await expect(apply).toBeEnabled();
    await apply.click();
    const toggle = page.getByRole("switch", { name: "YOLO Mode" });
    await expect(toggle).toBeChecked();
    await expect
      .poll(async () => (await storage<Application[]>(sw, "applications")).length, { timeout: 90_000 })
      .toBe(2);
    const state = await storage<{ batchAt: number; queueOnlyBatch: boolean }>(sw, "yoloState");
    expect(state).toMatchObject({ queueOnlyBatch: true });
    expect(state.batchAt).toBeGreaterThan(batchAt);
    const alarm = () => sw.evaluate(() => chrome.alarms.get("yolo"));
    if (enabled) {
      await expect(toggle).toBeChecked();
      expect(await alarm()).toMatchObject({ scheduledTime: state.batchAt + 120 * 60_000, periodInMinutes: 120 });
    } else {
      // On only for the batch.
      await expect(toggle).not.toBeChecked();
      await expect.poll(alarm).toBeUndefined();
    }
    // An empty queue: disabled while YOLO is on, and gone once it's off.
    if (enabled) await expect(apply).toBeDisabled();
    else await expect(apply).toHaveCount(0);
    expect(requests).toBe(0);
    expect(await storage(sw, "applications")).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "previous", status: "submitted" })]),
    );
  });
}

test("queued-job batch action updates with the queue and explains a zero application limit", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-job.html`, { enabled: false, batchSize: 0 });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  const apply = page.getByRole("button", { name: "Apply queued jobs" });
  await expect(apply).toBeDisabled();
  await expect(page.locator("#queued-batch-help")).toContainText("Set Applications per batch above 0");
  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get<{ yolo: Record<string, unknown> }>("yolo");
    await chrome.storage.local.set({ yolo: { ...yolo, batchSize: 2 } });
  });
  await expect(apply).toBeEnabled();
  await sw.evaluate(() => chrome.storage.local.set({ yoloQueue: [] }));
  await expect(apply).toHaveCount(0);
});

test("with YOLO off, a fill leaves no alarm or hidden page behind", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await page.goto(`${BASE}plain.html`);
  await fillPage(page, sw);
  await waitDone(page);
  expect(await sw.evaluate(() => chrome.alarms.getAll())).toEqual([]);
  expect(await sw.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);
});

test("logs the user's own submission after a fill, and warns on jobs YOLO applied to", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  // The thanks page confirms the application YOLO-style forms send there.
  await page.goto(`${BASE}yolo-apply.html`);
  await fillPage(page, sw);
  await waitDone(page);
  await page.locator("#pw").fill("pw");
  await page.locator("#pw2").fill("pw");
  await page.locator("#tos").check();
  await page.getByRole("button", { name: "Create Account" }).click();
  for (const [heading, button] of [
    ["My Information", "Next"],
    ["Application Questions", "Review"],
    ["Review", "Submit application"],
  ]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await fillPage(page, sw);
    // The panel still says "Done" from the step before: wait for this step's fields instead.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            [...document.querySelectorAll<HTMLInputElement>("[required]")].filter((el) =>
              el.type === "file" ? !el.files?.length : el.type !== "radio" && el.type !== "checkbox" && !el.value,
            ).length,
        ),
      )
      .toBe(0);
    // Outside YOLO, what the profile can't answer is left to the user.
    if (heading === "My Information") await page.locator("input[name=dl][value=no]").check();
    await page.getByRole("button", { name: button, exact: true }).click();
  }
  await page.waitForURL(/yolo-thanks/);
  await expect
    .poll(async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0]?.mode, { timeout: 15_000 })
    .toBe("manual");
  // Every page's answers are saved with it, the first page's too (another document), the password masked.
  await expect.poll(async () => (await saved(sw)).text, { timeout: 15_000 }).toContain("= Ada [");
  expect((await saved(sw)).text).not.toMatch(/= pw\b/);

  await sw.evaluate(async (url) => {
    await chrome.storage.local.set({
      applications: [
        { key: `localhost/jobs/plain.html`, alt: "", url, mode: "yolo", status: "submitted", at: Date.UTC(2026, 9, 1) },
      ],
    });
  }, `${BASE}plain.html`);
  await page.goto(`${BASE}plain.html`);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("autoapply-root .panel .notice")).toHaveText(/YOLO already applied to this job on/);
});

test("AI tailor: uploads the résumé tailored for the job and frees the hidden page", async ({ sw, page, mock }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  await page.getByLabel("Résumé for AI tailoring (.tex)").setInputFiles("test/fixtures/latex/jake.tex");
  await expect.poll(() => storage(sw, "tailorResume"), { timeout: 30_000 }).toBeTruthy();
  await queue(sw, `${BASE}yolo-job.html`, { resumeUpload: "tailor" });
  await outcome(sw).toBe("submitted");
  const [a] = await storage<Application[]>(sw, "applications");
  expect(a.notes).toEqual([]);
  expect(mock.calls_("tailor")).toHaveLength(1);
  // The saved application keeps the tailored PDF that was uploaded.
  const log = await saved(sw);
  expect(log.text).toMatch(/Résumé: Tailored \(\w+_Resume\.pdf\)/);
  expect(log.text).toContain("Cover letter: None");
  expect(log.files).toHaveLength(1);
  expect(atob(log.files[0].base64)).toMatch(/^%PDF/);
  await expect.poll(() => sw.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);
});

test("AI tailor without a LaTeX résumé: YOLO refuses to turn on, and a queued job waits", async ({ sw, page }) => {
  await seed(sw, { caps: true });
  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({ yolo: { ...(yolo as object), queries: ["x"], resumeUpload: "tailor" } });
  });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/yolo`);
  const r = await page.evaluate(() => chrome.runtime.sendMessage({ type: "YOLO_SET", enabled: true }));
  expect(r.error.message).toMatch(/AI tailor is selected for YOLO, but no LaTeX résumé/);
  expect((await storage<{ enabled?: boolean }>(sw, "yolo")).enabled).toBeFalsy();

  await queue(sw, `${BASE}yolo-job.html`, { resumeUpload: "tailor" });
  await expect
    .poll(async () => (await storage<{ pauseReason?: string } | undefined>(sw, "yoloState"))?.pauseReason, {
      timeout: 30_000,
    })
    .toMatch(/AI tailor is selected for YOLO, but no LaTeX résumé/);
  expect(await storage<Application[] | undefined>(sw, "applications")).toBeFalsy();
});

test("shows in red in the popup, right after turn-on, a source YOLO can't read", async ({ context, sw, page }) => {
  await seed(sw, { caps: true });
  // Signed out of Jobright and of Indeed (whose profile page sends signed-out visitors to /auth).
  await context.route("https://jobright.ai/swan/**", (r) =>
    r.fulfill({ status: 401, contentType: "application/json", body: '{"success":false,"errorCode":41001}' }),
  );
  await context.route("https://profile.indeed.com/**", (r) =>
    new URL(r.request().url()).pathname === "/"
      ? r.fulfill({
          status: 302,
          headers: { location: "https://secure.indeed.com/auth?continue=https%3A%2F%2Fprofile.indeed.com%2F" },
        })
      : r.fulfill({ status: 200, contentType: "text/html", body: "<title>Sign in | Indeed</title>" }),
  );
  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({
      yolo: {
        ...(yolo as object),
        queries: ["x"],
        feeds: [],
        careerSites: [],
        boards: ["indeed"],
        jobright: ["recommendations"],
      },
    });
  });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/popup/index.html`);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("switch", { name: "YOLO Mode" }).click();
  // Well before the first batch, 30 s on.
  await expect(page.getByRole("alert")).toHaveText(
    ["Jobright: sign in to jobright.ai in this browser", "Indeed: sign in to indeed.com in this browser"],
    { timeout: 10_000 },
  );
  await expect(page.getByRole("alert")).toHaveClass([/err/, /err/]);
  // And under each source's toggle in settings.
  await page.goto(`chrome-extension://${id}/src/options/index.html#/yolo`);
  await expect(page.getByRole("status").filter({ hasText: "answered as signed out" })).toHaveText([
    /^Indeed answered as signed out at the last check/,
    /^Jobright answered as signed out at the last check/,
  ]);
});

test("warns under a source's toggle in settings as soon as it's turned on, YOLO off", async ({ context, sw, page }) => {
  await seed(sw, { caps: true });
  const asked: string[] = [];
  await context.route("https://jobright.ai/swan/**", (r) => {
    asked.push(r.request().url());
    return r.fulfill({ status: 401, contentType: "application/json", body: '{"success":false,"errorCode":41001}' });
  });
  await context.route("https://profile.indeed.com/**", (r) => {
    asked.push(`${r.request().method()} ${r.request().url()}`);
    return new URL(r.request().url()).pathname === "/"
      ? r.fulfill({
          status: 302,
          headers: { location: "https://secure.indeed.com/auth?continue=https%3A%2F%2Fprofile.indeed.com%2F" },
        })
      : r.fulfill({ status: 200, contentType: "text/html", body: "<title>Sign in | Indeed</title>" });
  });
  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({ yolo: { ...(yolo as object), queries: ["x"], boards: [], jobright: [] } });
  });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/yolo`);
  const notes = page.getByRole("status").filter({ hasText: "answered as signed out" });
  await expect(notes).toHaveCount(0);

  await page.getByLabel("Indeed", { exact: true }).check();
  await expect(notes).toHaveText([/^Indeed answered as signed out at the last check/]);
  await page.getByLabel("Jobright", { exact: true }).check();
  await expect(notes).toHaveText([
    /^Indeed answered as signed out at the last check/,
    /^Jobright answered as signed out at the last check/,
  ]);
  // Only the sign-in checks, one per source turned on: no search, and YOLO stays off.
  expect(asked).toEqual([
    // (The redirect to /auth is followed past Playwright's routing.)
    "HEAD https://profile.indeed.com/",
    "https://jobright.ai/swan/msg/has-unread",
  ]);
  expect((await storage<{ enabled?: boolean }>(sw, "yolo")).enabled).toBeFalsy();
});

test("a sign-in that shows no fields in the hidden page is tried in a tab", async ({ sw, mock }) => {
  // Taleo's hides itself when framed; the navigator said an account was needed, and the job was given up.
  mock.navigation = () => ({ action: "stop", state: "account", reason: "Sign-in required" });
  await seed(sw, { caps: true, settings: { reviewFills: false } });
  await queue(sw, `${BASE}no-form.html`, { reviewFills: false, aiNavigation: true });
  await outcome(sw).toBe("blocked");
  expect(mock.calls_("navigate")).toHaveLength(2);
});

for (const reviewFills of [false, true]) {
  test(`AI navigation on finds an unfamiliar Apply and submits with YOLO review ${reviewFills ? "on" : "off"}`, async ({
    sw,
    mock,
  }) => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true, settings: { reviewFills: false } });
    await queue(sw, `${BASE}yolo-job-odd-apply.html`, { reviewFills, aiNavigation: true });
    await outcome(sw).toBe("submitted");
    const [a] = await storage<Application[]>(sw, "applications");
    expect(a.doneUrl).toContain("yolo-thanks.html");
    expect(mock.calls_("navigate").length).toBeGreaterThanOrEqual(1);
    expect(mock.calls_("review").length > 0).toBe(reviewFills);
  });

  test(`AI navigation off leaves an unfamiliar page to standard navigation with YOLO review ${reviewFills ? "on" : "off"}`, async ({
    sw,
    mock,
  }) => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true, settings: { reviewFills: true } });
    await queue(sw, `${BASE}yolo-job-odd-apply.html`, { reviewFills, aiNavigation: false, tabFallback: false });
    await outcome(sw).toBe("failed");
    const [a] = await storage<Application[]>(sw, "applications");
    expect(a.reason).toBe("Unrecognized page");
    expect(mock.calls_("navigate")).toHaveLength(0);
    expect(mock.calls_("review")).toHaveLength(0);
  });
}

test("uploads the résumé to a site's second job too, though its page loaded itself again for the first", async ({
  sw,
  page,
}) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-reload-upload.html?jobid=1111`, { reviewFills: false, aiNavigation: false });
  await outcome(sw).toBe("submitted");
  await queue(sw, `${BASE}yolo-reload-upload.html?jobid=2222`, { reviewFills: false, aiNavigation: false });
  await expect.poll(async () => (await storage<Application[]>(sw, "applications")).length, { timeout: 60_000 }).toBe(2);
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sent")!) as unknown)).toEqual([
    ["1111", "ada-resume.pdf"],
    ["2222", "ada-resume.pdf"],
  ]);
});

test("applies with the browser's session storage full of earlier jobs' PDFs", async ({ sw }) => {
  test.setTimeout(60_000);
  await seed(sw, { caps: true });
  const free = await sw.evaluate(async () => {
    const s = chrome.storage.session;
    const room = async () => s.QUOTA_BYTES - (await s.getBytesInUse(null));
    for (let i = 0; (await room()) > 3000 && i < 100; i++)
      await s.set({
        [`tailordoc:tailor-${i}`]: {
          meta: { uploadedAt: i },
          base64: "A".repeat(Math.min(150_000, (await room()) - 1900)),
        },
      });
    return room();
  });
  expect(free).toBeLessThan(3000);
  await queue(sw, `${BASE}yolo-delayed-form.html`, { reviewFills: false, aiNavigation: false });
  await outcome(sw).toBe("submitted");
});

test("picks from a list whose fade-in never plays in the hidden page (SmartRecruiters)", async ({ sw, page }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-animated-list.html`, { reviewFills: false, aiNavigation: false, tabFallback: false });
  await outcome(sw).toBe("submitted");
  await page.goto(BASE + "no-form.html");
  expect(await page.evaluate(() => localStorage.getItem("city"))).toBe("Vancouver, BC, Canada");
});

test("reads a notice to its end for the acknowledgement it locks (Hammerco)", async ({ sw }) => {
  test.setTimeout(90_000);
  await seed(sw, { caps: true });
  await queue(sw, `${BASE}yolo-notice-scroll.html`, { reviewFills: false, aiNavigation: false, tabFallback: false });
  await outcome(sw).toBe("submitted");
});

// Initech's: a real click meant for Submit opened the YouTube link in the footer, in a tab that stayed (2026-12-28).
for (const [name, mode, front, sent] of [
  ["on a page that scrolls smoothly", "", true, "true"],
  ["on a page that moves under the pointer", "moves", true, "false"],
  ["in a background tab whose button opens the next step in a new tab", "next", false, undefined],
  ["in a background tab whose button also opens a video", "video", false, "true"],
] as const)
  test(`a real click reaches only its button and leaves no stray tab: ${name}`, async ({ sw, context }) => {
    test.setTimeout(90_000);
    const opened: string[] = [];
    const said: string[] = [];
    await context.route("https://www.youtube.com/**", (r) => r.fulfill({ contentType: "text/html", body: "Video" }));
    context.on("page", (p) => {
      opened.push(p.url());
      p.on("console", (m) => said.push(m.text()));
    });
    await seed(sw, { caps: true, settings: { reviewFills: false } });
    if (front)
      await sw.evaluate(() =>
        chrome.tabs.onCreated.addListener((t) => {
          if (/smooth/.test(t.pendingUrl || t.url || "")) void chrome.tabs.update(t.id!, { active: true });
        }),
      );
    await queue(sw, `${BASE}yolo-smooth-scroll.html${mode && `?${mode}`}`, {
      realInput: "clicks",
      aiNavigation: false,
      reviewFills: false,
    });
    await outcome(sw).toBe("submitted");
    expect(said.find((s) => s.startsWith("sent "))).toBe(sent && `sent ${sent}`);
    expect(opened.filter((u) => u.includes("no-form"))).toEqual([]);
    const left = () => sw.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.url));
    await expect.poll(async () => (await left()).filter((u) => /^http/.test(u ?? ""))).toEqual([]);
  });
