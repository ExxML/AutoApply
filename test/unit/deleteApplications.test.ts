import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordApplication } from "../../src/background/yolo/applicationStore";
import { discover } from "../../src/background/yolo/discover";
import { yoloHandlers } from "../../src/background/yolo";
import { nextPendingResume, queuePendingResumes } from "../../src/background/yolo/pendingResumes";
import { initReviewTabs, retainReview, reviewList } from "../../src/background/yolo/reviewTabs";
import { ApplicationSchema, defaultYolo, QueueItemSchema, type Application } from "../../src/shared/yolo";
import { installChromeMock } from "./chromeMock";

const application = (key: string, status: Application["status"], review = false) =>
  ApplicationSchema.parse({
    key: `lever:${key}`,
    url: `https://jobs.lever.co/co/${key}`,
    company: `Co ${key}`,
    title: "Software Engineer Intern",
    status,
    ...(review && { review: { reasons: ["Review requested"], preparedAt: 1 } }),
    at: 1,
  });
const remove = (keys: string[], clearJobs = false) =>
  yoloHandlers.YOLO_DELETE_APPLICATIONS!({ type: "YOLO_DELETE_APPLICATIONS", keys, clearJobs }, {});
const stored = async (key: string) => (await chrome.storage.local.get(key))[key];

const yoloQueue = [QueueItemSchema.parse({ key: "queued", url: "https://example.com/queued" })];
const yoloLeftOut = [{ key: "left", url: "https://example.com/left" }];
const yoloSourceCheck = { at: 1, doneAt: 2, groups: [] };

beforeEach(async () => {
  installChromeMock();
  const events = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
  Object.assign(chrome, {
    tabs: {
      onRemoved: events(),
      onUpdated: events(),
      get: vi.fn(async (id: number) => ({ id, windowId: 1, groupId: -1, active: false })),
      update: vi.fn(async () => undefined),
      ungroup: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      group: vi.fn(async () => 1),
      sendMessage: vi.fn(async () => ({ ready: true })),
    },
    tabGroups: { query: vi.fn(async () => []), update: vi.fn(async () => undefined) },
  });
  await initReviewTabs(() => undefined);
});

describe("delete applications", () => {
  it("deletes only the ones named, whatever their status, with their saved data and attempt details", async () => {
    const gone = [application("sent", "submitted"), application("held", "review", true)];
    const kept = [application("other", "submitted"), application("failed", "failed")];
    await chrome.storage.local.set({
      applications: [...gone, ...kept],
      yoloQueue,
      yoloLeftOut,
      yoloSourceCheck,
      "saved:lever:sent": { at: 1 },
      "saved:lever:other": { at: 1 },
      savedIndex: { "lever:sent": 10, "lever:other": 20 },
      yoloAttempts: [{ key: "lever:sent", company: "Co sent", title: "Engineer", status: "submitted", at: 1 }],
      yoloState: { batchJobs: ["lever:sent", "lever:other"] },
    });
    await retainReview("lever:held", 7);

    expect(await remove(gone.map((a) => a.key))).toEqual({ ok: true, deleted: 2 });
    expect(await stored("applications")).toEqual(kept);
    expect(await stored("saved:lever:sent")).toBeUndefined();
    expect(await stored("saved:lever:other")).toBeTruthy();
    expect(await stored("savedIndex")).toEqual({ "lever:other": 20 });
    expect(JSON.stringify(await stored("yoloAttempts"))).not.toMatch(/Co sent|lever:sent/);
    // Still counted toward the batch's limit, unnamed.
    expect(((await stored("yoloState")) as { batchJobs: string[] }).batchJobs).toEqual(["", "lever:other"]);
    // Its tab is the user's again, not closed.
    expect((await reviewList()).live).toEqual([]);
    expect(chrome.tabs.ungroup).toHaveBeenCalledWith(7);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(await stored("yoloQueue")).toEqual(yoloQueue);
    expect(await stored("yoloLeftOut")).toEqual(yoloLeftOut);
    expect(await stored("yoloSourceCheck")).toEqual(yoloSourceCheck);
  });

  it("clears the queue, source check and left-out jobs when asked", async () => {
    await chrome.storage.local.set({
      applications: [application("a", "submitted")],
      yoloQueue,
      yoloLeftOut,
      yoloSourceCheck,
    });
    await remove(["lever:a"], true);
    expect(await stored("applications")).toEqual([]);
    expect(await stored("yoloQueue")).toEqual([]);
    expect(await stored("yoloLeftOut")).toEqual([]);
    expect(await stored("yoloSourceCheck")).toBeNull();
  });

  it("keeps an application recorded while deleting", async () => {
    await recordApplication(application("old", "submitted"));
    const fresh = application("new", "submitted");
    await Promise.all([remove(["lever:old"]), recordApplication(fresh)]);
    expect(await stored("applications")).toEqual([fresh]);
  });

  it("never resumes a deleted application", async () => {
    await chrome.storage.local.set({ applications: [application("a", "failed")] });
    await queuePendingResumes(["lever:a"]);
    await remove(["lever:a"]);
    expect(await nextPendingResume()).toBeNull();
  });

  it("a source check cancelled midway lists and queues nothing", async () => {
    const rows = [
      {
        company_name: "Co",
        title: "Software Engineer Intern",
        url: "https://jobs.lever.co/co/x",
        locations: ["Remote"],
        active: true,
      },
      { company_name: "Co", title: "Chef", url: "https://jobs.lever.co/co/y", locations: ["Remote"], active: true },
    ];
    const yolo = {
      ...defaultYolo(),
      queries: ["Software Engineer Intern"],
      feeds: ["https://example.com/feed.json"],
      boards: [],
    };
    let cancelled = false;
    const fetch = vi.fn(async () => {
      cancelled = true;
      await chrome.storage.local.set({ yoloQueue: [], yoloLeftOut: [], yoloSourceCheck: null });
      return new Response(JSON.stringify(rows));
    });
    expect(await discover({ yolo, fetch, cancelled: () => cancelled })).toBe(0);
    expect(await stored("yoloQueue")).toEqual([]);
    expect(await stored("yoloLeftOut")).toEqual([]);
    expect(await stored("yoloSourceCheck")).toBeNull();
    // The same check, not cancelled, does both.
    expect(
      await discover({ yolo, fetch: async () => new Response(JSON.stringify(rows)), cancelled: () => false }),
    ).toBe(1);
    expect(await stored("yoloLeftOut")).toHaveLength(1);
  });
});
