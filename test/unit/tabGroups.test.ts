import { beforeEach, describe, expect, it, vi } from "vitest";
import { GROUPS, joinGroup } from "../../src/background/tabStrip";
import { park, takeParked } from "../../src/background/yolo/parked";
import { retainReview } from "../../src/background/yolo/reviewTabs";
import type { Run } from "../../src/background/yolo/runner";
import { initYolo } from "../../src/background/yolo";
import { ApplicationSchema, defaultYolo } from "../../src/shared/yolo";
import { installChromeMock } from "./chromeMock";

/** A tab strip that keeps its groups as the browser does: an emptied one is gone. */
let tabs: { id: number; windowId: number; groupId: number; active: boolean }[];
let groups: { id: number; windowId: number; title: string; collapsed: boolean }[];
let updated: (g: chrome.tabGroups.TabGroup) => void;
const groupOf = (id: number) => groups.find((g) => g.id === tabs.find((t) => t.id === id)!.groupId);
const run = (tabId: number, own = false) =>
  ({ id: `r${tabId}`, mode: "apply", host: "tab", tabId, item: own ? { tabId } : {} }) as Run;

/** The user collapses the tab's group. */
async function collapse(tabId: number) {
  const g = groupOf(tabId)!;
  g.collapsed = true;
  updated({ ...g } as chrome.tabGroups.TabGroup);
  await new Promise((r) => setTimeout(r, 20));
  return g.collapsed;
}

beforeEach(async () => {
  installChromeMock();
  tabs = [1, 2, 3, 4].map((id) => ({ id, windowId: id === 4 ? 2 : 1, groupId: -1, active: false }));
  groups = [];
  let next = 100;
  const events = () => ({ addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) });
  const prune = () => (groups = groups.filter((g) => tabs.some((t) => t.groupId === g.id)));
  Object.assign(chrome, {
    tabs: {
      onRemoved: events(),
      onUpdated: events(),
      onCreated: events(),
      get: vi.fn(async (id: number) => {
        const t = tabs.find((t) => t.id === id);
        if (!t) throw new Error(`No tab with id: ${id}.`);
        return { ...t };
      }),
      query: vi.fn(async ({ groupId }: { groupId: number }) => tabs.filter((t) => t.groupId === groupId)),
      update: vi.fn(async () => undefined),
      sendMessage: vi.fn(async () => ({ ready: true })),
      group: vi.fn(async (o: { tabIds: number; groupId?: number; createProperties?: { windowId: number } }) => {
        const id = o.groupId ?? next++;
        if (o.groupId === undefined)
          groups.push({ id, windowId: o.createProperties!.windowId, title: "", collapsed: false });
        tabs.find((t) => t.id === o.tabIds)!.groupId = id;
        prune();
        return id;
      }),
      ungroup: vi.fn(async (id: number) => {
        tabs.find((t) => t.id === id)!.groupId = -1;
        prune();
      }),
    },
    tabGroups: {
      onUpdated: { addListener: (l: typeof updated) => (updated = l) },
      query: vi.fn(async (q: { title: string; windowId: number }) =>
        groups.filter((g) => g.title === q.title && g.windowId === q.windowId),
      ),
      update: vi.fn(async (id: number, change: object) =>
        Object.assign(
          groups.find((g) => g.id === id)!,
          change,
        ),
      ),
    },
    alarms: { onAlarm: events(), get: vi.fn(), create: vi.fn(), clear: vi.fn(async () => true) },
    notifications: { onClicked: events(), create: vi.fn(), clear: vi.fn(async () => true) },
  });
  await chrome.storage.local.set({ yolo: { ...defaultYolo(), boards: [], feeds: [] } });
  await initYolo({ serviceCtx: async () => ({ error: { kind: "other", message: "unused" } }) });
});

describe("YOLO's tab groups", () => {
  it("keeps one group of each name per window, even for tabs joining at once", async () => {
    await Promise.all([1, 2, 4].map((id) => joinGroup(id, GROUPS.running)));
    expect(groups.map((g) => [g.title, g.windowId])).toEqual([
      ["AutoApply", 1],
      ["AutoApply", 2],
    ]);
    expect(groupOf(1)).toBe(groupOf(2));
  });

  it("never fails an application over a group", async () => {
    await expect(joinGroup(99, GROUPS.running)).resolves.toBeUndefined();
  });

  it("moves a parked tab to Needs You, and out again once it is no longer held", async () => {
    await joinGroup(1, GROUPS.running);
    await park("job", run(1), "solve the CAPTCHA");
    expect(groups.map((g) => [g.title, g.collapsed])).toEqual([["AutoApply Needs You", false]]);
    await takeParked("job");
    expect(groups).toEqual([]);
  });

  it("leaves the user's own job tab where it is when parked and after", async () => {
    groups = [{ id: 50, windowId: 1, title: "Jobs", collapsed: false }];
    tabs[0].groupId = 50;
    await park("job", run(1, true), "solve the CAPTCHA");
    await takeParked("job");
    expect(groupOf(1)?.title).toBe("Jobs");
  });

  it("starts the review group collapsed and leaves one the user opened open", async () => {
    await retainReview("a", 1);
    expect(groupOf(1)).toMatchObject({ title: "AutoApply Review", collapsed: true });
    groupOf(1)!.collapsed = false;
    await retainReview("b", 2);
    expect(groups).toHaveLength(1);
    expect(groups[0].collapsed).toBe(false);
  });
});

describe("a group the user collapses", () => {
  it("opens again while the running job's tab is in it, whatever it is called", async () => {
    await joinGroup(1, GROUPS.running);
    groupOf(1)!.title = "Renamed";
    await chrome.storage.session.set({ yoloRun: run(1) });
    expect(await collapse(1)).toBe(false);
  });

  it("opens again while a parked tab is in it, until that is no longer held", async () => {
    await park("job", run(1), "solve the CAPTCHA");
    await joinGroup(2, GROUPS.waiting);
    expect(await collapse(1)).toBe(false);
    await takeParked("job");
    expect(await collapse(2)).toBe(true);
  });

  it("opens again when another job joins it", async () => {
    await joinGroup(1, GROUPS.running);
    expect(await collapse(1)).toBe(true); // nothing runs there
    await joinGroup(2, GROUPS.running);
    expect(groupOf(2)?.collapsed).toBe(false);
  });

  it("stays collapsed for review tabs and the user's own groups", async () => {
    await chrome.storage.local.set({
      applications: [ApplicationSchema.parse({ key: "a", url: "https://example.com/a", status: "review" })],
    });
    await retainReview("a", 1);
    groups.push({ id: 50, windowId: 1, title: "Shopping", collapsed: false });
    tabs[1].groupId = 50;
    await chrome.storage.session.set({ yoloRun: run(3) });
    expect(await collapse(1)).toBe(true);
    expect(await collapse(2)).toBe(true);
  });
});
