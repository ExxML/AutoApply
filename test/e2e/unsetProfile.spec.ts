// YOLO stops at a required question a blank Profile field is for, though the AI and the review would answer it.
import type { ReviewField } from "../../src/shared/review";
import type { Application } from "../../src/shared/yolo";
import { BASE, expect, PROFILE, seed, storage, test } from "./extension";

const NOTICE = "How much notice must you give?";
const CHECK = "I consent to a background check";

for (const complete of [false, true])
  test(`YOLO ${complete ? "submits with the Profile filled in" : "blocks, naming every blank Profile field a page asks for"}`, async ({
    sw,
    mock,
  }) => {
    test.setTimeout(120_000);
    mock.unset = { [NOTICE]: "preferences.noticePeriod", [CHECK]: "background.consentToBackgroundCheck" };
    mock.review = (payload) => ({
      fields: (payload.fields as ReviewField[]).map((f) =>
        f.shown || !f.required
          ? { fieldId: f.id, verdict: "ok" }
          : { fieldId: f.id, verdict: "fill", answer: "Lovelace", sources: ["resume"] },
      ),
      missed: [],
      reveal: [],
    });
    await seed(sw, {
      caps: true,
      profile: {
        ...PROFILE,
        personal: { ...PROFILE.personal, ...(!complete && { lastName: "" }) },
        ...(complete && {
          preferences: { ...PROFILE.preferences, noticePeriod: "2 weeks" },
          background: { consentToBackgroundCheck: "yes" },
        }),
      },
    });
    const url = `${BASE}yolo-unset-profile.html`;
    await sw.evaluate(async (url) => {
      const job = { key: url, alt: "", url, company: "Acme", title: "Developer Intern", location: "Vancouver" };
      await chrome.storage.local.set({
        yoloQueue: [{ ...job, source: "test", postedAt: 1, addedAt: 1 }],
        yolo: { enabled: true, queries: ["Developer Intern"], feeds: [], boards: [], aiRelevanceCheck: false },
      });
    }, url);
    const app = async () => (await storage<Application[] | undefined>(sw, "applications"))?.[0];
    await expect
      .poll(async () => (await app())?.status, { timeout: 90_000, intervals: [500] })
      .toBe(complete ? "submitted" : "blocked");
    if (complete) return;
    const { reason } = (await app())!;
    expect(reason).toMatch(/^Missing from your Profile: /);
    expect(reason).toContain("Last name");
    expect(reason).toContain("Set Notice period in Preferences in your Profile");
    expect(reason).toContain("Set Consent to background check in Background in your Profile");
    expect(reason).not.toContain("Saturdays"); // optional
    expect(mock.calls_("review")).toHaveLength(0);
    expect(mock.calls_("guess")).toHaveLength(0);
  });
