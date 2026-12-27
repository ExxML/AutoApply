// The preferred internship length: its settings, a manual fill, and YOLO stopping only at a required one it can't answer.
import type { Worker } from "@playwright/test";
import type { SavedApplication } from "../../src/shared/storage";
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, fillPage, PROFILE, seed, storage, test, waitDone } from "./extension";

const NONE = "No length offered fits your accepted lengths and dates";
const withCoop = (coop: Record<string, unknown>) => ({
  ...PROFILE,
  coop,
  preferences: { ...PROFILE.preferences, earliestStartDate: "2090-01-01", availableUntil: "2091-12-31" },
});
const RANKED = {
  acceptableTermLengths: ["4 months", "6 months", "8 months"],
  preferredTermLength: "ranking",
  termLengthRanking: ["4 months", "8 months", "6 months"],
};

test("the preferred length is chosen, and ranked by clicking in order", async ({ sw, page }) => {
  await seed(sw, { profile: withCoop({ acceptableTermLengths: ["4 months", "6 months", "8 months"] }) });
  const stored = async () => {
    const { coop } = (await storage<{ coop: Record<string, unknown> }>(sw, "profile"))!;
    return [coop.preferredTermLength, coop.termLengthRanking];
  };
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/profile/coop`);
  const mode = page.getByRole("radiogroup", { name: "Preferred internship length" });
  const rank = page.getByRole("group", { name: "Rank your internship lengths" });
  const lengths = page.getByRole("group", { name: "Acceptable internship lengths" });
  const button = (name: string) => rank.getByRole("button", { name, exact: true });
  await expect(mode.getByRole("radio", { name: "Longest" })).toBeChecked();
  await expect(rank).toHaveCount(0);
  // Its help shows on pointing at its label.
  await page.getByText("Preferred internship length", { exact: true }).hover();
  await expect(page.getByText("Employers typically prefer the longest internship length available.")).toBeVisible();
  await mode.getByRole("radio", { name: "Shortest" }).click();
  await expect.poll(stored).toEqual(["shortest", []]);
  await expect(rank).toHaveCount(0);

  await mode.getByRole("radio", { name: "Ranking" }).click();
  await expect(rank.getByRole("button")).toHaveCount(3);
  await expect(rank.getByRole("status")).toHaveText("No order yet: longest first.");
  await button("4 months").click();
  await button("6 months").click();
  // By keyboard too.
  await button("8 months").focus();
  await page.keyboard.press("Enter");
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 6, 8");
  await button("6 months, ranked 2").click();
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 8");
  await expect(button("8 months, ranked 2")).toHaveAttribute("aria-pressed", "true");
  await button("6 months").click();
  await expect.poll(stored).toEqual(["ranking", ["4 months", "8 months", "6 months"]]);

  // One no longer accepted leaves the ranking, and comes back to its place.
  await lengths.getByRole("button", { name: "8 months", exact: true }).click();
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 6");
  await lengths.getByRole("button", { name: "8 months", exact: true }).click();
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 8, 6");
  // Neither other choice forgets it.
  await mode.getByRole("radio", { name: "Longest" }).click();
  await expect(rank).toHaveCount(0);
  await mode.getByRole("radio", { name: "Ranking" }).click();
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 8, 6");
  await expect.poll(stored).toEqual(["ranking", ["4 months", "8 months", "6 months"]]);
  await page.reload();
  await expect(rank.getByRole("status")).toHaveText("Order: 4, 8, 6");

  // All 24 can be ranked; none to rank says so.
  const all = lengths.getByRole("button", { name: "All", exact: true });
  await all.click();
  await rank.getByRole("button", { name: "Clear" }).click();
  await expect(rank.getByRole("button")).toHaveCount(24);
  for (let n = 1; n <= 24; n++) await button(`${n} month${n === 1 ? "" : "s"}`).click();
  await expect(rank.getByRole("button", { name: /ranked/ })).toHaveCount(24);
  await expect(button("24 months, ranked 24")).toBeVisible();
  await all.click();
  await expect(rank.getByRole("status")).toHaveText("Select acceptable internship lengths first.");
});

const YEAR = [{ min: 3, max: 3 }, { min: 6, max: 6 }, { min: 8, max: 99 }]; // prettier-ignore

for (const [name, coop, want] of [
  ["ranked", RANKED, { plain: "4 months", worded: "Longer", most: "8 months" }],
  ["shortest", { ...RANKED, preferredTermLength: "shortest" }, { plain: "4 months", worded: "Two quarters", most: "8 months" }], // prettier-ignore
  ["longest", { ...RANKED, preferredTermLength: "" }, { plain: "8 months", worded: "Longer", most: "8 months" }],
] as const)
  test(`fills the preferred length: ${name}`, async ({ sw, page, mock }) => {
    mock.lengths = {
      "How much time would you like to spend with us?": YEAR,
      "Preferred placement length": [{ min: 3, max: 3 }, { min: 5, max: 5 }], // prettier-ignore
    };
    await seed(sw, { caps: true, profile: withCoop(coop), settings: { reviewFills: false } });
    await page.goto(`${BASE}term-length.html`);
    await fillPage(page, sw);
    await waitDone(page);
    await expect(page.locator("#plain")).toHaveValue(want.plain);
    await expect(page.locator("#worded")).toHaveValue(want.worded);
    await expect(page.locator("#most")).toHaveValue(want.most);
    // Neither length accepted: the user's.
    await expect(page.locator("#none")).toHaveValue("");
    await expect(page.locator("autoapply-root .panel")).toContainText(NONE);
  });

const app = async (sw: Worker) => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
const queue = (sw: Worker, url: string) =>
  sw.evaluate(async (url) => {
    const item = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "", source: "test", postedAt: 1, addedAt: 1 }; // prettier-ignore
    const yolo = { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false, reviewFills: true, aiNavigation: false }; // prettier-ignore
    await chrome.storage.local.set({ yoloQueue: [item], yolo });
  }, url);

for (const [name, accepted, query, status, answer] of [
  ["stops at a required one it can't answer", ["4 months"], "?required", "blocked", undefined],
  ["leaves an optional one it can't answer blank", ["4 months"], "", "submitted", "(blank)"],
  ["sends the length", ["4 months", "6 months"], "?required", "submitted", "Two quarters"],
] as const)
  test(`YOLO ${name}`, async ({ sw, page, mock }) => {
    test.setTimeout(120_000);
    void page;
    mock.lengths = { "How much time would you like to spend with us?": YEAR };
    await seed(sw, { caps: true, profile: withCoop({ acceptableTermLengths: accepted }) });
    await queue(sw, `${BASE}yolo-term-length.html${query}`);
    await expect.poll(async () => (await app(sw))?.status, { timeout: 90_000 }).toBe(status);
    const { key, reason } = (await app(sw))!;
    if (status === "blocked") return expect(reason).toContain("How much time would you like to spend with us?");
    const { answers } = await storage<SavedApplication>(sw, `saved:${key}`);
    expect(answers.find((x) => x.q.startsWith("How much time"))?.a.replace(/ \[.*/, "")).toBe(answer);
  });
