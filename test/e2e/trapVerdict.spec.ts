// A trap only the AI recognizes by its words: emptied, never filled again, and no YOLO application sent over a required one.
import type { ReviewField } from "../../src/shared/review";
import type { Application } from "../../src/shared/yolo";
import type { MockGemini } from "../mockGemini";
import { BASE, expect, fillPage, seed, storage, test, waitDone } from "./extension";

/** The review calls these fields traps, quoting `words` from the page. */
const trapped = (mock: MockGemini, question: RegExp, words: string) => {
  mock.review = (payload) => ({
    fields: (payload.fields as ReviewField[]).map((f) => ({
      fieldId: f.id,
      verdict: question.test(f.question) ? "trap" : "ok",
      reason: words,
    })),
    missed: [],
    reveal: [],
  });
};

test("empties an optional trap a local rule filled, and a second fill leaves it empty", async ({ page, sw, mock }) => {
  const words = "Machines go here, people move along.";
  trapped(mock, /linkedin/i, words);
  await seed(sw, { caps: true });
  await page.goto(BASE + "review.html");
  await page
    .locator("#apply")
    .evaluate(
      (form, words) =>
        form.insertAdjacentHTML("beforeend", `<label for="li">LinkedIn</label><p>${words}</p><input id="li">`),
      words,
    );
  await page
    .locator("#li")
    .evaluate((el: HTMLInputElement) =>
      el.addEventListener("input", () => (el.dataset.seen = `${el.dataset.seen ?? ""}|${el.value}`)),
    );
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#fn")).toHaveValue("Ada");
  await expect(page.locator("#li")).toHaveValue("");
  const seen = await page.locator("#li").getAttribute("data-seen");
  expect(seen).toContain("linkedin.com/in/ada"); // it was filled, then emptied
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#li")).toHaveValue("");
  expect(await page.locator("#li").getAttribute("data-seen")).toBe(seen);
});

test("YOLO doesn't send an application whose required field is a trap", async ({ sw, mock }) => {
  test.setTimeout(120_000);
  trapped(mock, /first name/i, "Developer Intern at Acme"); // any words on the page will do
  await seed(sw, { caps: true });
  const url = `${BASE}yolo-term-length.html`;
  await sw.evaluate(async (url) => {
    const job = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "Vancouver" };
    await chrome.storage.local.set({
      yoloQueue: [{ ...job, source: "test", postedAt: 1, addedAt: 1 }],
      yolo: { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false },
    });
  }, url);
  const app = async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
  await expect.poll(async () => (await app())?.status, { timeout: 90_000, intervals: [500] }).toBe("blocked");
  expect((await app())!.reason).toBe('First name: Looks like a trap for bots: "Developer Intern at Acme"');
});
