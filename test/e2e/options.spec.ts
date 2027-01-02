import { chromium } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PROFILE_GROUPS } from "../../src/options/profileFields";
import { MockGemini } from "../mockGemini";
import type { Profile } from "../../src/shared/types";
import { expect, PROFILE, seed, storage, test } from "./extension";

const EXT = path.resolve(process.env.AA_EXT ?? "dist");

test("manual review, YOLO review and YOLO navigation controls save independently", async ({ sw, page }) => {
  await seed(sw);
  await page.setViewportSize({ width: 1280, height: 900 });
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  await page.goto(`${options}#/behavior`);
  const manual = page.getByRole("checkbox", { name: "Double-check answers with AI", exact: true });
  await expect(manual).toBeChecked();
  // Only the switch itself is clickable, not its text.
  await page.getByText("Double-check answers with AI", { exact: true }).click();
  await expect(manual).toBeChecked();
  await manual.click();
  await expect(manual).not.toBeChecked();
  await page.goto(`${options}#/yolo`);
  const yolo = page.getByRole("checkbox", { name: "Double-check answers with AI", exact: true });
  const navigation = page.getByRole("checkbox", { name: "Use AI navigation when stuck", exact: true });
  await expect(yolo).toBeChecked();
  await expect(navigation).toBeChecked();
  const reviewBox = (await yolo.boundingBox())!;
  const navigationBox = (await navigation.boundingBox())!;
  // A setting per row, their controls in one column.
  expect(navigationBox.x).toBeCloseTo(reviewBox.x, 0);
  expect(navigationBox.y).toBeGreaterThan(reviewBox.y);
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

test("every panel and card has even space around what it holds", async ({ sw, page }) => {
  const one = [{}];
  const profile = {
    ...PROFILE,
    personal: { ...PROFILE.personal, links: { other: [{ label: "Kaggle", url: "" }] } },
    experience: one,
    projects: one,
    extracurriculars: one,
    skills: { languages: [{ language: "English" }], certifications: [{ name: "Made up" }] },
    referral: { references: one },
  };
  await seed(sw, { profile, settings: { captchaTakeover: true } });
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  /** Panels whose space above what is drawn first, or below what is drawn last, isn't that at their sides. */
  const uneven = () =>
    page.locator("main :is(.panel-box, .card)").evaluateAll((boxes) =>
      boxes.flatMap((box) => {
        const outer = box.getBoundingClientRect();
        const drawn = [...box.querySelectorAll("*")]
          // Text, controls and borders: a box around them can have blank space of its own.
          .filter(
            (e) =>
              !e.childElementCount ||
              parseFloat(getComputedStyle(e).borderBottomWidth) ||
              [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()),
          )
          // Not drawn in the flow, or a click area larger than its text.
          .filter((e) => !e.closest(".help:has(> .tip), .sr-only, summary") || e.matches("summary h2"))
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width && r.height);
        const side = parseFloat(getComputedStyle(box).paddingLeft);
        const top = Math.min(...drawn.map((r) => r.top)) - outer.top - 1;
        const bottom = outer.bottom - 1 - Math.max(...drawn.map((r) => r.bottom));
        // Links and icons in a line of text reach a little past its letters.
        const off = Math.max(top, bottom, side) - Math.min(top, bottom, side) > 6;
        return off ? [`${location.hash} ${box.querySelector("h2, b")?.textContent}: ${top} ${bottom}`] : [];
      }),
    );
  const found: string[] = [];
  const pages = [
    ...[0, 1, 2, 3, 4].map((step) => `setup/${step}`),
    "guide",
    ...PROFILE_GROUPS.map((g) => `profile/${g.id}`),
    "documents",
    "behavior",
    "yolo",
    "ai",
    "data",
  ];
  const visit = async (hash: string) => {
    // Loaded anew, or the page before could be the one read.
    await page.goto("about:blank");
    await page.goto(`${options}#/${hash}`);
    await expect(page.locator("main .panel-box").first()).toBeVisible();
    // Each panel is drawn as its own settings load.
    await page.waitForTimeout(100);
    // Closed, a panel's last line is its summary's; open, all of it shows.
    await page
      .locator("main details")
      .evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await page.evaluate(() => new Promise(requestAnimationFrame));
    found.push(...(await uneven()));
  };
  for (const hash of pages) await visit(hash);
  // What these settings add ends a panel in place of what did.
  for (const mode of ["all", "matching"]) {
    await sw.evaluate(
      (mode) =>
        chrome.storage.local.set({
          settings: { aiProvider: "claude" },
          yolo: { queueBySource: true, submissionReview: { mode } },
        }),
      mode,
    );
    for (const hash of ["yolo", "ai"]) await visit(hash);
  }
  expect(found).toEqual([]);
});

test("site accounts are listed and found by company", async ({ sw, page }, testInfo) => {
  await seed(sw);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/yolo`);
  const add = (url: string, company: string, password: string) =>
    page.evaluate((m) => chrome.runtime.sendMessage(m) as Promise<unknown>, {
      type: "YOLO_ADD_ACCOUNT",
      url,
      company,
      email: "ada@example.com",
      password,
    });
  const sf = "https://career2.successfactors.eu/career?company=lvlace";
  for (const [url, company, password] of [
    ["https://recruiting.ultipro.ca/x", "Zuse Works", "made-up-1"],
    [sf, "", "made-up-2"],
    ["https://babbage.wd3.myworkdayjobs.com/jobs", "Babbage Mills", "made-up-3"],
  ])
    expect(await add(url, company, password)).toEqual({ ok: true });
  // Saved without its company: its application names it.
  await sw.evaluate(async (url) => {
    const a = { key: "job", url, company: "Lovelace Power", title: "Engineer", status: "submitted", at: 1 };
    await chrome.storage.local.set({ applications: [a] });
  }, sf);
  await page.reload();
  const names = page.getByRole("columnheader", { name: "Company" }).locator("xpath=ancestor::table//tbody/tr/td[1]");
  await expect(names).toHaveText([
    "Babbage MillsWorkday · babbage",
    "Lovelace Powercareer2.successfactors.eu · lvlace",
    "Zuse Worksultipro.ca",
  ]);
  const panel = page.locator(".panel-part", { has: page.getByRole("heading", { name: "Site accounts" }) });
  await panel.screenshot({ path: testInfo.outputPath("accounts.png") });
  await page.setViewportSize({ width: 600, height: 900 });
  await panel.screenshot({ path: testInfo.outputPath("accounts-narrow.png") });
  const search = page.getByRole("searchbox", { name: "Search site accounts", exact: true });
  for (const q of ["lovelace", "successfactors.eu", "sf:career2.successfactors.eu:lvlace"]) {
    await search.fill(q);
    await expect(names).toHaveText([/^Lovelace Power/]);
  }
  await page.getByRole("button", { name: "Reveal password for Lovelace Power", exact: true }).click();
  await expect(panel.getByText("made-up-2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Forget Lovelace Power", exact: true }).click();
  await expect(panel.getByText("No matches.", { exact: true })).toBeVisible();
  await search.fill("");
  await expect(names).toHaveText([/^Babbage Mills/, /^Zuse Works/]);
});

test("every YOLO setting saves what its control says, and rare ones start closed", async ({ sw, page }) => {
  await seed(sw);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/yolo`);
  const saved = () => sw.evaluate(async () => (await chrome.storage.local.get("yolo")).yolo as Record<string, unknown>);
  const box = (name: string) => page.getByRole("checkbox", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const tag = async (name: string, value: string) => {
    await field(name).fill(value);
    await field(name).press("Enter");
    await expect(page.getByRole("button", { name: `Remove ${value}`, exact: true })).toBeVisible();
  };
  await expect(field("Search queries")).toBeVisible();
  await expect(box("Retry in a background tab")).toBeHidden();
  await expect(field("Gmail OAuth client ID")).toBeHidden();
  await expect(page.getByText("Not set up (optional)")).toBeVisible();
  await page.locator("summary", { hasText: "Advanced" }).click();
  await page.getByText("Set up Gmail (once, about 5 minutes)").click();

  await sw.evaluate(async () => {
    const { yolo } = await chrome.storage.local.get("yolo");
    await chrome.storage.local.set({ yolo: { ...(yolo as object), excludeTitleWords: [], feeds: [] } });
  });
  await tag("Search queries", "software intern");
  await tag("Locations", "Canada");
  await tag("Skip titles with", "senior");
  await tag("Skip companies", "Acme");
  await tag("GitHub job lists", "https://example.com/listings.json");
  await tag("Company career sites", "https://jobs.example.com/search?q={q}");
  for (const [name, value] of [
    ["Run a batch every (minutes)", "60"],
    ["Applications per batch", "5"],
    ["Posted within (days)", "7"],
  ]) {
    await field(name).fill(value);
    await field(name).press("Tab");
  }
  await expect(page.getByText("At most 120 a day on this schedule.")).toBeVisible();
  await field("YOLO email").fill("ada@example.com");
  await field("Gmail OAuth client ID").fill("1234-abc.apps.googleusercontent.com");
  await field("Gmail OAuth client secret").fill("made-up");
  await expect(page.getByRole("button", { name: "Connect Gmail" })).toBeEnabled();
  await field("Apply order").selectOption("oldest");
  await field("Jobs you queue").selectOption("end");
  await field("Upload résumés").selectOption("tailor");
  await field("Promises that no AI was used").selectOption("ask");
  await field("Jobs that partly fit my availability").selectOption("start");
  await field("Jobs with unclear titles").selectOption("apply");
  await field("Human-like input on bot-checked pages").selectOption("clicks");
  for (const name of [
    "Include remote jobs",
    "Check job titles with AI",
    "Skip jobs I’m not eligible for",
    "LinkedIn",
    "Double-check answers with AI",
    "Follow instructions in the job posting",
    "Use AI navigation when stuck",
    "Use emailed access codes",
    "Open emailed verification links",
    "Retry in a background tab",
    "Warn me on jobs already applied to",
  ])
    await box(name).uncheck();
  for (const name of [
    "Jobright",
    "Rank by source first",
    "Write optional cover letters",
    "Re-apply to jobs I submitted myself",
  ])
    await box(name).check();
  await page.getByRole("button", { name: "Move GitHub job lists up" }).click();
  await field("Require my review").selectOption("matching");
  await field("Maximum pending reviews").fill("4");
  await field("Maximum pending reviews").press("Tab");
  await page.locator(".review-sources").getByRole("checkbox", { name: "Glassdoor" }).check();
  await field("Company ranking").selectOption("500");
  await tag("Also review these companies", "Globex");
  await box("Review whenever YOLO guesses an answer").check();

  await expect.poll(saved).toEqual({
    enabled: false,
    intervalMin: 60,
    batchSize: 5,
    queries: ["software intern"],
    locations: ["Canada"],
    remoteOk: false,
    postedWithinDays: 7,
    excludeTitleWords: ["senior"],
    skipCompanies: ["Acme"],
    skipOutsideAvailability: true,
    partialAvailability: "start",
    aiRelevanceCheck: false,
    unclearTitles: "apply",
    skipIneligible: false,
    boards: ["indeed", "glassdoor", "ziprecruiter"],
    feeds: ["https://example.com/listings.json"],
    jobright: ["recommendations"],
    careerSites: ["https://jobs.example.com/search?q={q}"],
    queueSort: "oldest",
    queueBySource: true,
    addedPlacement: "end",
    sourceOrder: ["feeds", "careers", "linkedin", "indeed", "glassdoor", "ziprecruiter", "jobright", "added"],
    email: "ada@example.com",
    gmailClientId: "1234-abc.apps.googleusercontent.com",
    gmailClientSecret: "made-up",
    emailCodes: false,
    verifyLinks: false,
    reapplyManual: true,
    warnOnYoloApplied: false,
    tabFallback: false,
    realInput: "clicks",
    optionalCoverLetters: true,
    resumeUpload: "tailor",
    aiPledges: "ask",
    postingRequests: false,
    reviewFills: false,
    aiNavigation: false,
    submissionReview: {
      mode: "matching",
      sources: ["glassdoor"],
      fortune: "500",
      companies: ["Globex"],
      guessedAnswers: true,
      maxPending: 4,
    },
  });
});

test("Autofill keeps its technical numbers closed and explains the chosen résumé mode", async ({ sw, page }) => {
  await seed(sw);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/behavior`);
  const saved = (key: string) =>
    expect.poll(() =>
      sw.evaluate(
        async (k) => ((await chrome.storage.local.get("settings")).settings as Record<string, unknown>)[k],
        key,
      ),
    );
  const mode = page.getByLabel("Upload résumés");
  await expect(page.getByText("The résumé in Documents that best fits the job.")).toBeVisible();
  await mode.selectOption("flag");
  await expect(page.getByText("Résumé uploads are left for you.")).toBeVisible();
  await saved("resumeUpload").toBe("flag");
  const parallel = page.getByLabel("Parallel AI requests");
  await expect(parallel).not.toBeVisible();
  await page.getByRole("heading", { name: "Advanced" }).click();
  // The page is drawn again when these first land, which would undo a number still being typed.
  await expect
    .poll(() => sw.evaluate(async () => Object.keys((await chrome.storage.local.get("resumeTexts")).resumeTexts ?? {})))
    .toEqual(["resume"]);
  await parallel.fill("99");
  await parallel.blur();
  await saved("maxConcurrentRequests").toBe(16);
  const review = page.getByLabel("AI review timeout (ms)");
  await expect(review).toHaveValue("180000");
  await review.fill("5000");
  await review.blur();
  await saved("reviewTimeoutMs").toBe(60000);
  await review.fill("240000");
  await review.blur();
  await saved("reviewTimeoutMs").toBe(240000);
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

test("profile answers are picked from lists, keep what was typed before them, and take only fitting characters", async ({
  sw,
  page,
}) => {
  await seed(sw, {
    profile: {
      personal: { phone: { countryCode: "1" }, address: { country: "canada", region: "BC", regionCode: "ON" } },
      workAuthorization: { entries: [{ country: "Narnia", status: "Bridging visa" }] },
      preferences: { employmentTypes: ["co-op", "Seasonal"], desiredCompensation: { currency: "cad" } },
      demographics: { gender: "Man", raceEthnicity: ["decline"] },
    },
  });
  const stored = (at: string) =>
    sw.evaluate(async (at) => {
      const { profile } = await chrome.storage.local.get("profile");
      return at.split(".").reduce((o, k) => (o as Record<string, unknown>)?.[k], profile as unknown);
    }, at);
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  const combo = (name: string) => page.getByRole("combobox", { name, exact: true });
  const option = (name: string | RegExp) => page.getByRole("option", { name });

  // Typed in before the lists: shown as the option it means.
  await page.goto(`${options}#/profile/personal`);
  await expect(combo("Country")).toHaveValue("Canada");
  await expect(combo("Province / state")).toHaveValue("British Columbia");
  await expect(combo("Phone country code")).toHaveValue(/^\+1 United States, Canada/);
  await expect(page.getByLabel("Province / state code")).toHaveCount(0);
  // Keyboard alone; the province's list follows the country, and its old answer goes.
  await combo("Country").focus();
  await page.keyboard.type("usa");
  await expect(option("United States")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(combo("Country")).toHaveValue("United States");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(combo("Province / state")).toHaveValue("");
  await combo("Province / state").click();
  await option("Washington").click();
  await expect.poll(() => stored("personal.address.region")).toBe("Washington");
  await expect.poll(() => stored("personal.address.country")).toBe("United States");
  // A half-typed or unlisted answer isn't taken, by blur or Enter; Escape leaves it too.
  for (const leave of ["Tab", "Enter", "Escape"]) {
    await combo("Country").fill("Canadia");
    await expect(page.getByText("No match")).toBeVisible();
    await page.keyboard.press(leave);
    await page.keyboard.press("Tab");
    await expect(combo("Country")).toHaveValue("United States");
  }
  // Nothing typed and nothing highlighted: Enter picks nothing.
  await combo("Province / state").fill("");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect.poll(() => stored("personal.address.region")).toBe("");
  // Another country's region is typed, with its code.
  await combo("Country").fill("germany");
  await option("Germany").click();
  await page.getByLabel("Province / state", { exact: true }).fill("Bavaria");
  await page.getByLabel("Province / state code").fill("BY");
  await expect.poll(() => stored("personal.address.regionCode")).toBe("BY");
  await page.getByLabel("Phone number").pressSequentially("(604) abc555-1234");
  await expect(page.getByLabel("Phone number")).toHaveValue(/\(604\) 555-1234$/);

  await page.goto(`${options}#/profile/workAuthorization`);
  await expect(page.getByText("“Narnia” isn't in the list")).toBeVisible();
  const status = page.getByLabel("Status", { exact: true });
  const typed = page.getByLabel("Status: your answer");
  await expect(typed).toHaveValue("Bridging visa");
  await status.selectOption("Citizen");
  await expect(typed).toHaveCount(0);
  await status.selectOption({ label: "Other…" });
  await typed.fill("Working holiday visa");
  await typed.blur();
  await expect(typed).toHaveValue("Working holiday visa");
  await expect.poll(() => stored("workAuthorization.entries.0.status")).toBe("Working holiday visa");
  await expect.poll(() => stored("workAuthorization.entries.0.country")).toBe("Narnia");

  await page.goto(`${options}#/profile/preferences`);
  await expect(combo("Currency")).toHaveValue("CAD – Canadian Dollar");
  const pay = page.getByLabel("Lowest pay");
  await pay.pressSequentially("$27a.5.0");
  await expect(pay).toHaveValue("27.50");
  const start = page.getByLabel("Full-time start", { exact: true });
  const day = page.getByLabel("Full-time start: your answer");
  await expect(day).toHaveCount(0);
  await start.selectOption("Immediately after graduation");
  await expect.poll(() => stored("preferences.fullTimeStart")).toBe("graduation");
  await start.selectOption("On a date…");
  await day.fill("2028-09-04");
  await expect.poll(() => stored("preferences.fullTimeStart")).toBe("2028-09-04");
  await page.reload();
  await expect(day).toHaveValue("2028-09-04");
  const types = page.getByRole("group", { name: "Employment types" });
  await expect(types.getByRole("checkbox", { name: "Co-op" })).toBeChecked();
  await expect(types.getByText("Seasonal")).toBeVisible();
  await types.getByRole("checkbox", { name: "Internship" }).check();
  await expect.poll(() => stored("preferences.employmentTypes")).toEqual(["co-op", "Seasonal", "Internship"]);
  await types.getByRole("checkbox", { name: "Other…" }).uncheck();
  await types.getByRole("checkbox", { name: "Co-op" }).uncheck();
  await expect.poll(() => stored("preferences.employmentTypes")).toEqual(["Internship"]);

  await page.goto(`${options}#/profile/skills`);
  await page.getByRole("button", { name: "+ Add language" }).click();
  await combo("Language").fill("Klingon");
  await option("Use “Klingon”").click();
  await expect.poll(() => stored("skills.languages.0.language")).toBe("Klingon");

  await page.goto(`${options}#/profile/demographics`);
  await expect(page.getByLabel("Gender", { exact: true })).toHaveValue("Male");
  await page.getByLabel("Gender", { exact: true }).selectOption("Decline to answer");
  await expect.poll(() => stored("demographics.gender")).toBe("decline");
  const race = page.getByRole("group", { name: "Race / ethnicity" });
  await expect(race.getByRole("checkbox", { name: "Decline to answer" })).toBeChecked();
  await race.getByRole("checkbox", { name: "South Asian", exact: true }).check();
  await expect(race.getByRole("checkbox", { name: "Decline to answer" })).not.toBeChecked();
  await expect.poll(() => stored("demographics.raceEthnicity")).toEqual(["South Asian"]);
});

test("each reference has its own boxes, in the order a form gets them", async ({ sw, page }) => {
  // The text box from before the cards is read as no references.
  await seed(sw, { profile: { referral: { referrerName: "Ada Lovelace", references: "Alan Turing, manager" } } });
  const stored = () =>
    sw.evaluate(async () => {
      const { profile } = await chrome.storage.local.get("profile");
      return (profile as { referral: { references: unknown } }).referral.references;
    });
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/profile/referral`);
  await expect(page.getByLabel("Referrer name")).toHaveValue("Ada Lovelace");
  await expect(page.locator(".card")).toHaveCount(0);
  const alan = { name: "Alan Turing", relationship: "Former manager", title: "Lead", company: "Acme Labs", email: "alan@example.com", phone: "604-555-0142" }; // prettier-ignore
  const grace = { name: "Grace Hopper", relationship: "Professor", title: "Dean", company: "Example University", email: "grace@example.com", phone: "604-555-0143" }; // prettier-ignore
  const labels = ["Name", "Relationship", "Job title", "Company", "Email", "Phone"];
  for (const [i, r] of [alan, grace].entries()) {
    await page.getByRole("button", { name: "+ Add reference" }).click();
    const card = page.locator(".card").nth(i);
    await expect(card.getByText(`Reference ${i + 1}`, { exact: true })).toBeVisible();
    for (const [j, v] of Object.values(r).entries()) await card.getByLabel(labels[j], { exact: true }).fill(v);
  }
  await expect.poll(stored).toEqual([alan, grace]);
  await page.getByRole("button", { name: "Move up" }).last().click();
  await expect.poll(stored).toEqual([grace, alan]);
  await page.getByRole("button", { name: "Remove" }).first().click();
  await expect.poll(stored).toEqual([alan]);
  await page.reload();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Alan Turing");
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

    // Still on the step it finished, whose model is already chosen.
    expect(page.url()).toMatch(/#\/setup\/1$/);
    await page.getByText("Change model (optional): using gemini-2.5-flash-lite").click();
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

test("a choice shows at once, and the next one keeps it, however late Chrome reports the save", async ({
  sw,
  page,
}) => {
  await seed(sw);
  await page.addInitScript(() => {
    const { onChanged } = chrome.storage;
    const add = onChanged.addListener.bind(onChanged);
    onChanged.addListener = (fn) => add((...args) => void setTimeout(() => fn(...args), 1500));
  });
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  await page.goto(`${options}#/ai`);
  const primary = page.getByRole("radiogroup", { name: "Primary model (required)" });
  await primary.getByRole("radio", { name: /gemini-2\.5-pro/ }).check();
  await expect(page.getByText("✓ gemini-2.5-pro works")).toBeVisible();
  await expect(primary.getByRole("radio", { name: /gemini-2\.5-pro/ })).toBeChecked();

  await page.goto(`${options}#/behavior`);
  const boxes = page.getByRole("checkbox");
  await expect(boxes.first()).toBeVisible();
  const before = [await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()];
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await page.waitForTimeout(2000); // both late reports are in
  expect([await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()]).toEqual(before.map((b) => !b));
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

test("a skill's experience and how far to round it up are set in the Profile, and saved", async ({ sw, page }) => {
  await seed(sw);
  const options = `chrome-extension://${new URL(sw.url()).host}/src/options/index.html`;
  await page.goto(`${options}#/profile/skills`);
  const rows = page.getByRole("group", { name: "Experience with each skill" });
  await expect(page.getByLabel("Technical skills")).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.getByLabel("Technical skills").fill("Python, Node.js,");
  await page.getByLabel("Technical skills").press("Enter");
  await expect(rows.getByRole("combobox")).toHaveCount(2);
  await rows.getByLabel("Node.js").selectOption("3 years");
  await rows.getByLabel("Python").selectOption("6 months");
  await rows.getByLabel("Python").selectOption({ label: "Not set" });
  const profile = async () => storage<Profile>(sw, "profile");
  await expect.poll(async () => (await profile()).skills?.experience).toEqual({ "Node.js": "3 years" });
  await page.goto("about:blank");
  await page.goto(`${options}#/profile/experience`);
  const round = page.getByLabel("Round up my experience");
  await expect(round).toHaveValue("1 year");
  await round.selectOption({ label: "Never" });
  await expect.poll(async () => (await profile()).preferences?.experienceRoundUp).toBe("none");
});
