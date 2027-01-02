// What a posting asks every applicant to put in their application goes in an answer; what can't is shown to the user,
// and YOLO doesn't submit without it.
import type { Worker } from "@playwright/test";
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, fillPage, seed, storage, test, waitDone } from "./extension";

const PAGE = `${BASE}yolo-posting-request.html`;
const ASK = "To show you read this, please include the word heron in your application.";

const yolo = async (sw: Worker, url: string, settings = {}) => {
  await sw.evaluate(
    async ({ url, settings }) => {
      const job = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "Vancouver" };
      await chrome.storage.local.set({
        yoloQueue: [{ ...job, source: "test", postedAt: 1, addedAt: 1 }],
        yolo: { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false, ...settings }, // prettier-ignore
      });
    },
    { url, settings },
  );
  const app = async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
  await expect.poll(async () => (await app())?.status, { timeout: 90_000, intervals: [500] }).toBeTruthy();
  return (await app())!;
};

test("a fill puts it in an answer", async ({ page, sw, mock }) => {
  await seed(sw, { caps: true });
  await page.goto(`${PAGE}?box`);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#why")).toHaveValue(/heron/);
  await expect(page.locator("autoapply-root .asks")).toBeHidden();
  expect(mock.calls_("requests")).toHaveLength(1);
});

test("a fill with nowhere to put it tells the user", async ({ page, sw }) => {
  await seed(sw, { caps: true });
  await page.goto(PAGE);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("autoapply-root .asks q")).toHaveText(ASK);
  await expect(page.locator("autoapply-root .status")).toHaveText(/1 need you$/);
});

test("turned off, neither asks the AI nor tells the user", async ({ page, sw, mock }) => {
  await seed(sw, { caps: true, settings: { postingRequests: false } });
  await page.goto(`${PAGE}?box`);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#why")).toHaveValue(/./);
  await expect(page.locator("#why")).not.toHaveValue(/heron/);
  await expect(page.locator("autoapply-root .asks")).toBeHidden();
  expect(mock.calls_("requests")).toHaveLength(0);
});

test("YOLO submits with it in an answer", async ({ sw, mock }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  expect((await yolo(sw, `${PAGE}?box`)).status).toBe("submitted");
  expect(JSON.stringify(mock.calls_("essay").at(-1)!.payload)).toContain("heron");
});

test("YOLO writes an optional cover letter to hold it", async ({ sw, mock }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  expect((await yolo(sw, `${PAGE}?letter`)).status).toBe("submitted");
  expect(mock.calls_("essay")).toHaveLength(1);
});

test("YOLO leaves what belongs in the résumé to the user, and writes no letter for it", async ({ sw, mock }) => {
  test.setTimeout(120_000);
  await seed(sw, { caps: true });
  const a = await yolo(sw, `${PAGE}?letter&resume`);
  expect(a.status).toBe("blocked");
  expect(a.reason).toContain("the word heron in your resume");
  expect(mock.calls_("essay")).toHaveLength(0);
});

test("YOLO doesn't submit without it, unless turned off", async ({ sw }) => {
  test.setTimeout(200_000);
  await seed(sw, { caps: true });
  const a = await yolo(sw, PAGE);
  expect(a.status).toBe("blocked");
  expect(a.reason).toBe(`The posting asks for something no answer includes: “${ASK}”`);
  await sw.evaluate(() => chrome.storage.local.remove("applications"));
  expect((await yolo(sw, PAGE, { postingRequests: false })).status).toBe("submitted");
});
