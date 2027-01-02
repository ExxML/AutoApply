// "Promises that no AI was used" (YOLO Mode): accepted as any required consent, or left to the user.
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, fillPage, seed, storage, test, waitDone } from "./extension";

for (const aiPledges of ["accept", "ask"] as const)
  test(`YOLO ${aiPledges === "accept" ? "submits a form with promises that no AI was used" : "leaves promises that no AI was used to the user"}`, async ({
    sw,
    mock,
  }) => {
    test.setTimeout(120_000);
    await seed(sw, { caps: true });
    const url = `${BASE}yolo-ai-pledge.html`;
    await sw.evaluate(
      async ({ url, aiPledges }) => {
        const job = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "Vancouver" };
        await chrome.storage.local.set({
          yoloQueue: [{ ...job, source: "test", postedAt: 1, addedAt: 1 }],
          yolo: { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false, aiPledges }, // prettier-ignore
        });
      },
      { url, aiPledges },
    );
    const app = async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
    await expect
      .poll(async () => (await app())?.status, { timeout: 90_000, intervals: [500] })
      .toBe(aiPledges === "accept" ? "submitted" : "blocked");
    if (aiPledges === "accept") return;
    expect((await app())!.reason).toBe(
      "Asks about AI’s part in this application: “I certify that no AI tool was used to fill out this application”; “Did you use AI to write your answers?”",
    );
    // It won't be sent: no tokens spent on reviewing it.
    expect(mock.calls_("review")).toHaveLength(0);
  });

test("a fill of the user's own follows Autofill's consents, whatever YOLO's setting", async ({ page, sw }) => {
  await seed(sw, { caps: true });
  await sw.evaluate(() => chrome.storage.local.set({ yolo: { enabled: false, aiPledges: "ask" } }));
  await page.goto(`${BASE}yolo-ai-pledge.html`);
  await fillPage(page, sw);
  await waitDone(page);
  await expect(page.locator("#pledge")).toBeChecked();
  await expect(page.locator("#true")).toBeChecked();
});
