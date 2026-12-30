import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ServiceCtx } from "../../src/background/services/mapFields";
import type { Verdict } from "../../src/background/yolo/eligible";
import type { Run } from "../../src/background/yolo/runner";
import type { PageFacts } from "../../src/shared/messages";
import {
  ApplicationSchema,
  defaultYolo,
  QueueItemSchema,
  type LeftOut,
  type QueueItem,
  type Yolo,
  type YoloState,
} from "../../src/shared/yolo";
import { installChromeMock, installIndexedDbMock } from "./chromeMock";

let coordinator: typeof import("../../src/background/yolo");
let runner: typeof import("../../src/background/yolo/runner");
let discovery: typeof import("../../src/background/yolo/discover");
const job = (key: string, postedAt = 1) =>
  QueueItemSchema.parse({ key, url: `https://example.com/${key}`, company: key, postedAt });
const request = () => coordinator.yoloHandlers.YOLO_APPLY_QUEUED!({ type: "YOLO_APPLY_QUEUED" }, {});
const status = () => coordinator.yoloHandlers.YOLO_STATUS!({ type: "YOLO_STATUS" }, {});
const sender = (run: Run) =>
  ({
    url: run.item.url,
    ...(run.tabId === undefined ? {} : { tab: { id: run.tabId } }),
  }) as chrome.runtime.MessageSender;

async function setup(config: Partial<Yolo> = {}, state = {}, ctx = {} as ServiceCtx) {
  await chrome.storage.local.set({
    yolo: {
      ...defaultYolo(),
      queries: ["Engineer"],
      boards: ["indeed"],
      jobright: ["recommendations"],
      batchSize: 2,
      intervalMin: 120,
      ...config,
    },
    yoloQueue: [job("first", 3), job("second", 2), job("third")],
    yoloState: { lastCheckAt: 123, ...state },
    documentsIndex: [
      {
        id: "resume",
        label: "Résumé",
        kind: "resume",
        fileName: "resume.pdf",
        mimeType: "application/pdf",
        size: 1,
        isPrimaryResume: true,
        uploadedAt: 1,
      },
    ],
  });
  discovery = await import("../../src/background/yolo/discover");
  vi.spyOn(discovery, "discover").mockResolvedValue(0);
  coordinator = await import("../../src/background/yolo");
  runner = await import("../../src/background/yolo/runner");
  await coordinator.initYolo({ serviceCtx: async () => ctx });
}

async function running(key: string) {
  await vi.waitFor(async () => expect(await runner.getRun()).toMatchObject({ item: { key } }));
  return (await runner.getRun())!;
}

async function submitted(run: Run) {
  await coordinator.yoloHandlers.YOLO_RESULT!(
    { type: "YOLO_RESULT", runId: run.id, result: { status: "submitted", doneUrl: `${run.item.url}/thanks` } },
    sender(run),
  );
}

beforeEach(() => {
  vi.resetModules();
  installChromeMock();
  vi.stubGlobal("fetch", vi.fn());
  const events = () => ({ addListener: vi.fn(), removeListener: vi.fn() });
  const alarms = new Map<string, chrome.alarms.Alarm>();
  let tabId = 10;
  Object.assign(chrome, {
    tabs: {
      onRemoved: events(),
      onUpdated: events(),
      onCreated: events(),
      create: vi.fn(async () => ({ id: tabId++, windowId: 1 })),
      get: vi.fn(async (id: number) => ({ id, windowId: 1, active: false })),
      update: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      group: vi.fn(async () => 1),
      sendMessage: vi.fn(async () => ({ ready: true })),
    },
    tabGroups: { onUpdated: events(), query: vi.fn(async () => []), update: vi.fn(async () => undefined) },
    alarms: {
      onAlarm: events(),
      get: vi.fn(async (name: string) => alarms.get(name)),
      create: vi.fn(async (name: string, info: chrome.alarms.AlarmCreateInfo) => {
        alarms.set(name, {
          name,
          scheduledTime: info.when ?? Date.now() + (info.delayInMinutes ?? 0) * 60_000,
          periodInMinutes: info.periodInMinutes,
          persistAcrossSessions: true,
        });
      }),
      clear: vi.fn(async (name: string) => alarms.delete(name)),
      clearAll: vi.fn(async () => (alarms.clear(), true)),
    },
    notifications: { onClicked: events(), create: vi.fn(), clear: vi.fn(async () => true) },
    offscreen: {
      hasDocument: vi.fn(async () => false),
      createDocument: vi.fn(async () => undefined),
      closeDocument: vi.fn(async () => undefined),
    },
    declarativeNetRequest: { updateSessionRules: vi.fn(async () => undefined) },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("worker start", () => {
  it("a YOLO change made while the worker reads its settings wins over the stale read", async () => {
    const yolo = { ...defaultYolo(), queries: ["Engineer"], boards: [], feeds: [] };
    await chrome.storage.local.set({ yolo });
    coordinator = await import("../../src/background/yolo");
    runner = await import("../../src/background/yolo/runner");
    const get = chrome.storage.local.get.bind(chrome.storage.local);
    let turnOn = true;
    // The read sees YOLO off; the change turning it on lands before that read resolves.
    vi.spyOn(chrome.storage.local, "get").mockImplementation((async (keys: string | string[]) => {
      const out = await get(keys);
      if (turnOn && [keys].flat().includes("yolo")) {
        turnOn = false;
        await chrome.storage.local.set({ yolo: { ...yolo, enabled: true } });
      }
      return out;
    }) as typeof chrome.storage.local.get);
    await coordinator.initYolo({ serviceCtx: async () => ({}) as ServiceCtx });
    expect(await status()).toMatchObject({ enabled: true });
  });
});

describe("apply queued jobs", () => {
  it("applies to a board's listing on the employer's own posting, past one applied to there already", async () => {
    await setup({ enabled: true });
    const listing = (key: string, title: string, postedAt: number) =>
      QueueItemSchema.parse({ key, url: `https://www.indeed.com/viewjob?jk=${key.slice(7)}`, company: "Contoso", title, postedAt }); // prettier-ignore
    const own = (id: number, title: string) => ({ absolute_url: `https://boards.greenhouse.io/contoso/jobs/${id}`, title }); // prettier-ignore
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith("/boards/contoso/jobs")
        ? new Response(JSON.stringify({ jobs: [own(1001, "Data Intern"), own(1002, "Web Intern")] }))
        : new Response("", { status: 404 }),
    );
    await chrome.storage.local.set({
      yoloQueue: [listing("indeed:a1", "Data Intern", 2), listing("indeed:b2", "Web Intern", 1)],
      applications: [
        ApplicationSchema.parse({ key: "greenhouse:1001", url: "https://x/1001", status: "submitted", at: 1 }),
      ],
    });
    await request();
    const run = await running("greenhouse:1002");
    expect(run.item).toMatchObject({ url: "https://boards.greenhouse.io/contoso/jobs/1002", listing: "indeed:b2" });
    expect((await chrome.storage.local.get<{ yoloQueue: unknown[] }>("yoloQueue")).yoloQueue).toEqual([]);
  });

  it("stops and requeues an active application when the discovery title check hits a usage limit", async () => {
    // Import after resetModules, so the coordinator and test use the same error class.
    const { ClaudeLimitError } = await import("../../src/background/gemini/errors");
    const until = Date.now() + 300_000;
    await setup({ enabled: true, aiRelevanceCheck: true }, {}, {
      ai: {
        call: async () => {
          throw new ClaudeLimitError(until);
        },
      },
      settings: {},
      model: "m",
      fallback: null,
    } as unknown as ServiceCtx);
    await request();
    await running("first");
    vi.mocked(discovery.discover).mockImplementationOnce(async (d) => {
      await d.titles!(["candidate"]);
      return 0;
    });
    await coordinator.yoloHandlers.YOLO_CHECK_NOW!({ type: "YOLO_CHECK_NOW" }, {});
    await vi.waitFor(async () => expect((await status()).paused).toBe("AI usage limit reached"));
    await vi.waitFor(async () => expect(await runner.getRun()).toBeNull());
    expect(
      (await chrome.storage.local.get<{ yoloQueue: { key: string }[] }>("yoloQueue")).yoloQueue.map((j) => j.key),
    ).toEqual(["first", "second", "third"]);
    expect((await chrome.storage.local.get("applications")).applications ?? []).toEqual([]);
    expect((await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState")).yoloState.pausedUntil).toBe(until);
    // A later scheduled check retains the warning while the limit is active.
    await coordinator.yoloHandlers.YOLO_CHECK_NOW!({ type: "YOLO_CHECK_NOW" }, {});
    await vi.waitFor(() => expect(discovery.discover).toHaveBeenCalledTimes(2));
    expect(await status()).toMatchObject({ paused: "AI usage limit reached", phase: "paused" });
  });

  it.each([false, true])(
    "starts without source checks with YOLO enabled=%s and respects the batch limit",
    async (enabled) => {
      await setup({ enabled });
      expect(await request()).toEqual({ ok: true });
      const first = await running("first");
      const { yoloState } = await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState");
      expect(await status()).toMatchObject({ enabled: true, batchSize: 2, queueOnlyBatch: true, phase: "applying" });
      expect(yoloState).toMatchObject({ lastCheckAt: 123, queueOnlyBatch: true });
      expect(await chrome.alarms.get("yolo")).toMatchObject({
        scheduledTime: yoloState.batchAt + 120 * 60_000,
        periodInMinutes: 120,
      });
      await submitted(first);
      await submitted(await running("second"));
      // Done: YOLO is as it was before the click, with a job still queued.
      if (enabled) await vi.waitFor(async () => expect((await status()).paused).toBe("Batch done"));
      await vi.waitFor(async () => expect(!!(await chrome.alarms.get("yolo"))).toBe(enabled));
      expect(await status()).toMatchObject({ enabled, phase: "waiting" });
      expect(await runner.getRun()).toBeNull();
      expect((await chrome.storage.local.get("yoloQueue")).yoloQueue).toEqual([job("third")]);
      expect(discovery.discover).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("counts every attempt toward the batch, submitted or not, but no skipped or resumed one", async () => {
    await setup({ enabled: true });
    const result = async (run: Run, status: "blocked" | "failed" | "skipped") =>
      coordinator.yoloHandlers.YOLO_RESULT!(
        { type: "YOLO_RESULT", runId: run.id, result: { status, reason: status } },
        sender(run),
      );
    await request();
    await result(await running("first"), "skipped");
    await result(await running("second"), "failed");
    const third = await running("third");
    expect(await status()).toMatchObject({ attemptedBatch: 1, submittedBatch: 0, resumedRun: false });
    await chrome.storage.local.set({ yoloQueue: [job("fourth")] });
    await result(third, "blocked");
    await vi.waitFor(async () => expect((await status()).paused).toBe("Batch done"));
    expect(await status()).toMatchObject({ attemptedBatch: 2, submittedBatch: 0, phase: "waiting", queued: 1 });

    // Resumed and submitted: the same attempt, now submitted.
    await coordinator.yoloHandlers.YOLO_RESUME!({ type: "YOLO_RESUME", key: "third" }, {});
    const again = await running("third");
    expect(await status()).toMatchObject({ attemptedBatch: 2, resumedRun: true });
    await submitted(again);
    await vi.waitFor(async () => expect((await status()).submittedBatch).toBe(1));
    expect((await status()).attemptedBatch).toBe(2);

    // Clearing the list frees no place in the batch, and leaves nothing that names the job.
    await coordinator.yoloHandlers.YOLO_FORGET_ALL!({ type: "YOLO_FORGET_ALL", status: "failed" }, {});
    const { yoloState } = await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState");
    expect(yoloState.batchJobs).toEqual(["", "third"]);
    expect(await runner.getRun()).toBeNull();
    expect(await status()).toMatchObject({ attemptedBatch: 2, queued: 1 });

    // The next batch counts from zero.
    await request();
    await running("fourth");
    expect((await status()).attemptedBatch).toBe(0);
  });

  it("reports finding jobs only while a batch's discovery runs, and a Gmail notice doesn't read as paused", async () => {
    await setup({ enabled: true, batchSize: 0 }, { gmailNeedsAuth: true });
    let found = (_: number) => {};
    vi.mocked(discovery.discover).mockImplementationOnce(() => new Promise((r) => (found = r)));
    void coordinator.yoloHandlers.YOLO_CHECK_NOW!({ type: "YOLO_CHECK_NOW" }, {});
    await vi.waitFor(() => expect(discovery.discover).toHaveBeenCalled());
    expect(await status()).toMatchObject({ phase: "finding", paused: "Reconnect Gmail in Settings" });
    found(0);
    await vi.waitFor(async () => expect((await status()).phase).toBe("waiting"));
  });

  it("never tops up a queue shorter than the batch, including after a worker restart", async () => {
    await setup();
    await chrome.storage.local.set({ yoloQueue: [job("first")] });
    await request();
    const first = await running("first");
    // Modules reload while local and session storage survive, as they do when Chrome restarts the worker.
    vi.resetModules();
    discovery = await import("../../src/background/yolo/discover");
    vi.spyOn(discovery, "discover").mockResolvedValue(0);
    coordinator = await import("../../src/background/yolo");
    runner = await import("../../src/background/yolo/runner");
    await coordinator.initYolo({ serviceCtx: async () => ({}) as ServiceCtx });
    await submitted(first);
    await vi.waitFor(() =>
      expect(chrome.declarativeNetRequest.updateSessionRules).toHaveBeenCalledWith({ removeRuleIds: [9001] }),
    );
    expect(await runner.getRun()).toBeNull();
    expect((await status()).queueOnlyBatch).toBe(true);
    expect((await chrome.storage.local.get("yoloQueue")).yoloQueue).toEqual([]);
    expect(discovery.discover).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves an in-flight application and an active AI usage pause", async () => {
    await setup({ enabled: true });
    await request();
    const first = await running("first");
    const pausedUntil = Date.now() + 60_000;
    const { yoloState } = await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState");
    await chrome.storage.local.set({ yoloState: { ...yoloState, pausedUntil, pauseReason: "AI usage limit reached" } });
    await request();
    expect((await runner.getRun())?.id).toBe(first.id);
    expect((await chrome.storage.local.get("yoloState")).yoloState).toMatchObject({
      pausedUntil,
      pauseReason: "AI usage limit reached",
      queueOnlyBatch: true,
    });
    expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(1);
    expect(discovery.discover).not.toHaveBeenCalled();
  });

  const fire = async (name: string) =>
    vi.mocked(chrome.alarms.onAlarm.addListener).mock.calls[0][0]({
      ...(await chrome.alarms.get(name))!,
      scheduledTime: Date.now(),
    });

  it("held up in a batch that turned YOLO on, starts no other batch, then does what's left and turns off", async () => {
    await setup();
    await request();
    await submitted(await running("first"));
    const second = await running("second");
    await coordinator.yoloHandlers.YOLO_RESULT!(
      {
        type: "YOLO_RESULT",
        runId: second.id,
        result: { status: "failed", reason: "limit", retryAt: Date.now() + 60_000 },
      },
      sender(second),
    );
    await vi.waitFor(async () => expect((await status()).paused).toBe("AI usage limit reached"));
    const { batchAt } = (await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState")).yoloState;
    // The schedule comes round meanwhile.
    await fire("yolo");
    await new Promise((r) => setTimeout(r, 50));
    expect(await status()).toMatchObject({ enabled: true, phase: "paused", attemptedBatch: 1, nextCheckAt: null });
    expect((await chrome.storage.local.get("yoloState")).yoloState).toMatchObject({ batchAt, queueOnlyBatch: true });
    await fire("yolo-resume");
    await submitted(await running("second"));
    await vi.waitFor(async () => expect((await status()).enabled).toBe(false));
    expect(await status()).toMatchObject({ attemptedBatch: 2, queued: 1 });
    expect(await runner.getRun()).toBeNull();
    expect(discovery.discover).not.toHaveBeenCalled();
  });

  it("turns YOLO off when the batch's last job reaches the review limit, or none left is worth attempting", async () => {
    await setup({ submissionReview: { ...defaultYolo().submissionReview, mode: "all", maxPending: 1 } });
    const pending = ApplicationSchema.parse({ key: "r", url: "https://x/r", status: "review", review: {}, at: 1 });
    const done = ApplicationSchema.parse({
      key: "first",
      url: "https://example.com/first",
      status: "submitted",
      at: 1,
    });
    await chrome.storage.local.set({ applications: [pending], yoloQueue: [job("first")] });
    await request();
    await vi.waitFor(async () => expect((await status()).paused).toMatch(/^Review limit reached/));
    expect((await status()).enabled).toBe(true);
    // The batch's places are used up: the limit no longer holds anything.
    const { yoloState } = await chrome.storage.local.get<{ yoloState: YoloState }>("yoloState");
    await chrome.storage.local.set({ yoloState: { ...yoloState, batchJobs: ["r", "x"] } });
    await fire("yolo");
    await vi.waitFor(async () => expect((await status()).enabled).toBe(false));

    await chrome.storage.local.set({ applications: [done] });
    await request();
    await vi.waitFor(async () => expect(await status()).toMatchObject({ enabled: false, queued: 0 }));
    expect(await runner.getRun()).toBeNull();
  });

  it("clicked again during its batch, still turns YOLO off after; turned on by the user since, leaves it on", async () => {
    await setup({ batchSize: 1, boards: [], jobright: [] });
    await request();
    const first = await running("first");
    await request();
    await submitted(first);
    await vi.waitFor(async () => expect((await status()).enabled).toBe(false));
    await request();
    const second = await running("second");
    await coordinator.yoloHandlers.YOLO_SET!({ type: "YOLO_SET", enabled: true }, {});
    await submitted(second);
    await vi.waitFor(async () => expect((await status()).paused).toBe("Batch done"));
    expect((await status()).enabled).toBe(true);
  });

  it.each(["scheduled", "forced"])("returns to normal discovery for the next %s batch", async (next) => {
    await setup({ enabled: true });
    await request();
    await running("first");
    if (next === "forced") {
      await coordinator.yoloHandlers.YOLO_FORCE_BATCH!({ type: "YOLO_FORCE_BATCH" }, {});
    } else {
      await fire("yolo");
    }
    await vi.waitFor(() => expect(discovery.discover).toHaveBeenCalledTimes(1));
    expect((await status()).queueOnlyBatch).toBe(false);
  });

  it.each(["empty queue", "zero batch size", "missing résumé", "missing search"])(
    "refuses %s without enabling YOLO",
    async (problem) => {
      await setup(
        problem === "zero batch size" ? { batchSize: 0 } : problem === "missing search" ? { queries: [] } : {},
      );
      if (problem === "empty queue") await chrome.storage.local.set({ yoloQueue: [] });
      if (problem === "missing résumé") await chrome.storage.local.set({ documentsIndex: [] });
      expect(await request()).toHaveProperty("error.message");
      expect((await status()).enabled).toBe(false);
      expect(await chrome.alarms.get("yolo")).toBeUndefined();
      expect(await runner.getRun()).toBeNull();
      expect(discovery.discover).not.toHaveBeenCalled();
    },
  );

  it("forgets the password of a sign-up its site never took (Dayforce)", async () => {
    await setup();
    const account = { email: "me@x.com", iv: "", ct: "", createdAt: 1 };
    await chrome.storage.local.set({ vault: { "a.com": account, "b.com": account } });
    await request();
    const run = await running("first");
    await runner.saveRun({ ...run, madeAccounts: ["a.com"], steps: ["job|/", "signup|/join", "signup|/join"] });
    await coordinator.yoloHandlers.YOLO_RESULT!(
      { type: "YOLO_RESULT", runId: run.id, result: { status: "failed", reason: "Stuck at the same signup step" } },
      sender(run),
    );
    expect(Object.keys((await chrome.storage.local.get("vault")).vault as object)).toEqual(["b.com"]);
    await running("second");
  });

  describe("site accounts", () => {
    const vaulted = { email: "me@x.com", iv: "", ct: "", createdAt: 1 };
    const states = async () => (await chrome.storage.local.get("accountState")).accountState as Record<string, object>;
    const queued = async () =>
      ((await chrome.storage.local.get("yoloQueue")).yoloQueue as { key: string; account?: string }[]).map((i) => [
        i.key,
        i.account,
      ]);
    const say = <T extends keyof typeof coordinator.yoloHandlers>(run: Run, m: { type: T } & Record<string, unknown>) =>
      (coordinator.yoloHandlers[m.type] as (m: unknown, s: unknown) => Promise<unknown>)(m, sender(run));
    const credential = (run: Run, create = false) => say(run, { type: "YOLO_CREDENTIAL", site: "example.com", create });
    const stop = (run: Run, reason: string) =>
      say(run, { type: "YOLO_RESULT", runId: run.id, result: { status: "blocked", reason } });

    it("puts a job back to wait for a locked account, and goes on with the others", async () => {
      const until = Date.now() + 60_000;
      await setup({ enabled: true });
      await chrome.storage.local.set({
        vault: { "example.com|first": vaulted },
        accountState: { "example.com|first": { resetAt: 0, until, why: "locked", locked: true } },
      });
      await request();
      const first = await running("first");
      expect(await credential(first)).toEqual({ held: "locked" });
      expect(await credential(first, true)).toEqual({ held: "locked" });
      await stop(first, "locked");
      // Another company's account on the same site is its own.
      const second = await running("second");
      expect(await credential(second)).toBeNull();
      expect(await queued()).toEqual([
        ["first", "example.com|first"],
        ["third", undefined],
      ]);
      expect((await chrome.storage.local.get("applications")).applications ?? []).toEqual([]);
      await submitted(second);
      await submitted(await running("third"));
      await vi.waitFor(async () =>
        expect(await chrome.alarms.get("yolo-accounts")).toMatchObject({ scheduledTime: until }),
      );
      expect(await runner.getRun()).toBeNull();
      expect((await status()).phase).toBe("waiting");
    });

    it("saves an account's company at sign-up, and learns it for one saved without", async () => {
      const saved = globalThis.indexedDB;
      onTestFinished(() => void Object.assign(globalThis, { indexedDB: saved }));
      installIndexedDbMock();
      await setup();
      await chrome.storage.local.set({ vault: { "example.com|first": vaulted } });
      const vault = async () => (await chrome.storage.local.get("vault")).vault as Record<string, object>;
      await request();
      const first = await running("first");
      await credential(first);
      expect(await vault()).toEqual({ "example.com|first": { ...vaulted, company: first.item.company } });
      await submitted(first);
      const second = await running("second");
      await credential(second, true);
      expect((await vault())["example.com|second"]).toMatchObject({ company: second.item.company });
    });

    it("asks a site for one password reset a day, unless the user starts it, and never while locked", async () => {
      await setup();
      await chrome.storage.local.set({ vault: { "example.com|first": vaulted } });
      await request();
      const run = await running("first");
      const reset = async () =>
        say((await runner.getRun())!, { type: "YOLO_ACCOUNT", site: "example.com", event: "reset" });
      await credential(run);
      await say(run, { type: "YOLO_ACCOUNT", site: "example.com", event: "taken" });
      expect((await states())["example.com|first"]).toMatchObject({ refused: true, exists: true });
      expect(await reset()).toEqual({});
      expect(await reset()).toEqual({}); // the same one, its page read again
      // The same job started over in a tab, then another job, the same day.
      const again = { ...(await runner.getRun())!, resets: undefined };
      await runner.saveRun(again);
      expect(await reset()).toEqual({});
      const later = { ...again, item: { ...again.item, key: "another" } };
      await runner.saveRun(later);
      expect(await reset()).toHaveProperty("held");
      await runner.saveRun({ ...later, host: "visible" });
      expect(await reset()).toEqual({});
      const { "example.com|first": s } = await states();
      await chrome.storage.local.set({
        accountState: { "example.com|first": { ...s, until: Date.now() + 60_000, why: "locked", locked: true } },
      });
      await runner.saveRun({ ...later, host: "visible" });
      expect(await reset()).toEqual({ held: "locked" });
    });

    it("holds an account whose reset came to nothing, and not one whose application failed", async () => {
      await setup({ batchSize: 3 });
      await chrome.storage.local.set({ vault: { "example.com|first": vaulted, "example.com|second": vaulted } });
      await request();
      const first = await running("first");
      await credential(first);
      await say(first, { type: "YOLO_ACCOUNT", site: "example.com", event: "refused" });
      await stop((await runner.getRun())!, "No verification email arrived");
      const second = await running("second");
      expect((await states())["example.com|first"]).toMatchObject({
        refused: true,
        why: "No verification email arrived",
        locked: false,
      });
      await credential(second);
      await stop((await runner.getRun())!, "Couldn't fill: Salary");
      await running("third");
      expect(Object.keys(await states())).toEqual(["example.com|first"]);
      const apps = (await chrome.storage.local.get("applications")).applications as { key: string; status: string }[];
      expect(apps.map((a) => `${a.key} ${a.status}`).sort()).toEqual(["first blocked", "second blocked"]);
    });
  });

  it("never tries a job again in a tab once its Submit was pressed", async () => {
    await setup();
    await request();
    const run = await running("first");
    await runner.saveRun({ ...run, steps: ["form|/apply|3", "unknown|/apply|0"], sent: { path: "/apply", step: 1 } });
    await coordinator.yoloHandlers.YOLO_RESULT!(
      { type: "YOLO_RESULT", runId: run.id, result: { status: "hostBlocked", reason: "Unrecognized page" } },
      sender(run),
    );
    await running("second");
    expect((await chrome.storage.local.get("applications")).applications).toMatchObject([
      { key: "first", status: "blocked", reason: expect.stringMatching(/^Submit was pressed/) },
    ]);
  });

  it("retains duplicate protection and submission-review limits", async () => {
    await setup({ submissionReview: { ...defaultYolo().submissionReview, mode: "all", maxPending: 1 } });
    await chrome.storage.local.set({
      applications: [ApplicationSchema.parse({ ...job("first"), status: "submitted" })],
    });
    await request();
    const second = await running("second");
    expect(second.reviewPolicy?.mode).toBe("all");
    await coordinator.yoloHandlers.YOLO_BEFORE_SUBMIT!(
      { type: "YOLO_BEFORE_SUBMIT", runId: second.id, hasGuessedAnswers: false, guesses: [] },
      sender(second),
    );
    await vi.waitFor(async () => expect((await status()).paused).toContain("Review limit reached"));
    expect(discovery.discover).not.toHaveBeenCalled();
  });
});

describe("a posting a link led to in another language", () => {
  const facts: PageFacts = {
    text: "Ingénierie, stage. Postuler maintenant",
    title: "Ingénierie, stage",
    path: "/job/Montreal-Stage/1616-fr_CA/",
    headings: "Ingénierie, stage",
    alerts: "",
    fields: 0,
    passwords: 0,
    codeInput: false,
    captcha: false,
    scored: false,
    embedded: false,
    apply: true,
    applyKind: "entry",
    applyInForm: false,
    requiredFields: 0,
    onward: false,
  };
  const step = async (path: string) => {
    const url = `https://careers.example.com${path}`;
    const run = (await runner.getRun())!;
    const msg = { type: "YOLO_STEP" as const, facts: { ...facts, path }, url, guesses: [] };
    return coordinator.yoloHandlers.YOLO_STEP!(msg, { ...sender(run), url });
  };

  it("is opened in English, once (Torgue's, behind a job list's own link)", async () => {
    await setup({ enabled: true });
    await request();
    await running("first");
    expect(await step("/job/Montreal-Stage/1616-fr_CA/")).toMatchObject({
      kind: "job",
      goto: "https://careers.example.com/job/Montreal-Stage/1616-en_US/",
    });
    // The site sends its English address back: applied to as it is, not opened over and over.
    expect(await step("/job/Montreal-Stage/1616-fr_CA/")).not.toHaveProperty("goto");
  });

  it("leaves an English posting where it is", async () => {
    await setup({ enabled: true });
    await request();
    await running("first");
    expect(await step("/job/Toronto-Intern/1616-en_GB/")).not.toHaveProperty("goto");
  });
});

describe("a run back at the same step", () => {
  const facts: PageFacts = {
    text: "Your application. Signed in as ada@example.com",
    title: "Apply",
    path: "/apply",
    headings: "Your application",
    alerts: "Something is missing",
    fields: 4,
    passwords: 0,
    codeInput: false,
    captcha: false,
    scored: false,
    embedded: false,
    apply: false,
    applyKind: "none",
    applyInForm: false,
    requiredFields: 4,
    onward: true,
  };
  const step = async (over: Partial<PageFacts> = {}) => {
    const run = (await runner.getRun())!;
    const { url } = run.item;
    const msg = { type: "YOLO_STEP" as const, facts: { ...facts, ...over }, url, guesses: [] };
    return coordinator.yoloHandlers.YOLO_STEP!(msg, { ...sender(run), url });
  };
  const attempts = async () => (await chrome.storage.local.get("yoloAttempts")).yoloAttempts;
  const fail = (run: Run) =>
    coordinator.yoloHandlers.YOLO_RESULT!(
      { type: "YOLO_RESULT", runId: run.id, result: { status: "failed", reason: "Stuck at the same form step" } },
      sender(run),
    );
  const start = async () => {
    await setup({ enabled: true });
    await request();
    return running("first");
  };

  it("waits for the page once before it stops, for all its looks meanwhile", async () => {
    await start();
    const clock = vi.spyOn(Date, "now");
    const at = Date.now();
    clock.mockReturnValue(at);
    for (const _ of [1, 2]) expect(await step()).not.toHaveProperty("wait");
    const third = await step();
    expect(third).toMatchObject({ kind: "form", wait: 15_000 });
    expect(third).not.toHaveProperty("stop");
    clock.mockReturnValue(at + 4000);
    expect(await step()).toMatchObject({ wait: 11_000 });
    expect((await runner.getRun())!.steps).toHaveLength(2);
    clock.mockReturnValue(at + 15_000);
    const last = await step();
    expect(last).toMatchObject({ stop: "Stuck at the same form step" });
    expect(last).not.toHaveProperty("wait");
    clock.mockRestore();
  });

  it("goes on when the page moves on meanwhile", async () => {
    await start();
    for (const _ of [1, 2]) await step();
    expect(await step()).toHaveProperty("wait");
    const next = await step({ headings: "Review", fields: 6 });
    expect(next).not.toHaveProperty("wait");
    expect(next).not.toHaveProperty("stop");
  });

  it("never waits on a page flagging it as automated", async () => {
    await start();
    const flagged = { text: "Flagged as possible spam", alerts: "", fields: 0, requiredFields: 0, onward: false };
    await chrome.storage.session.set({ yoloRun: { ...(await runner.getRun())!, host: "visible" } });
    for (const _ of [1, 2]) await step(flagged);
    expect(await step(flagged)).toMatchObject({ stop: "The site kept flagging it as automated" });
  });

  it("logs every attempt, and keeps nothing naming the job once it is forgotten", async () => {
    const run = await start();
    await step();
    await fail(run);
    await submitted(await running("second"));
    const failed = {
      key: "first",
      company: "first",
      first: true,
      status: "failed",
      site: "example.com",
      steps: ["form|/apply|Your application|4"],
      page: "Something is missing\nYour application. Signed in as ada@example.com",
    };
    expect(await attempts()).toMatchObject([failed, { key: "second", first: true, status: "submitted", page: "" }]);
    // Another run of the job adds to the log, where the Applications list replaces its outcome.
    await coordinator.yoloHandlers.YOLO_RESUME!({ type: "YOLO_RESUME", key: "first" }, {});
    await submitted(await running("first"));
    expect(await attempts()).toMatchObject([failed, {}, { key: "first", first: false, status: "submitted" }]);
    await coordinator.yoloHandlers.YOLO_FORGET!({ type: "YOLO_FORGET", key: "first" }, {});
    const log = (await attempts()) as object[];
    expect(log[0]).toMatchObject({ first: true, status: "failed", steps: ["form"] });
    expect(JSON.stringify([log[0], log[2]])).not.toMatch(/example|first"[^:]|ada|Your application|Stuck/);
    expect(log[1]).toMatchObject({ key: "second" });
  });
});

describe("jobs with unclear titles", () => {
  const maybe = (key: string, o: Partial<QueueItem> = {}) => ({ ...job(key), maybe: "Title may not match a search", title: "Engineering Intern", ...o }); // prettier-ignore
  const text = "You will join one of our many teams, learn how we work and help wherever you are needed most. ".repeat(
    4,
  );
  /** What YOLO_TERM answers for a queued job whose posting the AI reads as `role`; null = the AI fails. */
  async function opened(
    unclearTitles: Yolo["unclearTitles"],
    role: Verdict["role"] | null,
    { item = {}, posting = text, quote = "" }: { item?: Partial<QueueItem>; posting?: string; quote?: string } = {},
  ) {
    await setup();
    await chrome.storage.local.set({ yoloQueue: [maybe("opened", item)] });
    await request();
    const run = await running("opened");
    // Changed once it runs: the setting as it is when the posting is read counts.
    const { yolo } = await chrome.storage.local.get<{ yolo: Yolo }>("yolo");
    await chrome.storage.local.set({ yolo: { ...yolo, unclearTitles } });
    const { url } = run.item;
    const context = { url, company: "Contoso", jobTitle: "", title: "Engineering Intern", location: "", text: posting, capturedAt: Date.now() }; // prettier-ignore
    const ask = vi.fn(async () => (role === null ? null : { needs: [], role, quote }));
    const reason = await coordinator.yoloTerm(sender(run), context, async () => ({ term: [], open: true }), ask);
    return { reason, unfit: (await runner.getRun())!.unfit, asked: ask.mock.calls.length };
  }
  const NOT_CLEARLY = "Its title is unclear, and its posting doesn't clearly match your searches";

  it.each(["unsure", "field", "level"] as const)(
    "applies to one read as %s without proof when only clearly different ones are skipped",
    async (role) => {
      expect(await opened("apply", role)).toEqual({ reason: "", unfit: undefined, asked: 1 });
    },
  );

  it.each(["unsure", "field", "level"] as const)("skips one read as %s when it must clearly match", async (role) => {
    const { reason, unfit } = await opened("only", role);
    expect(reason).toBe(NOT_CLEARLY);
    expect(JSON.parse(unfit!).at(-1)).toBe("only");
  });

  it.each(["apply", "only"] as const)("quotes a posting that shows another kind of job, on “%s”", async (setting) => {
    const quote = "learn how we work and help wherever";
    expect((await opened(setting, "field", { quote })).reason).toMatch(/^Another kind of job than you search for/);
  });

  it.each([
    ["it matches", "same", {}, 1],
    ["the AI fails", null, {}, 1],
    ["the AI gives no role", undefined, {}, 1],
    ["the posting has no text", "unsure", { posting: "" }, 0],
    ["the posting is hardly there", "unsure", { posting: "Loading…" }, 1],
    ["the user added it too", "unsure", { item: { wanted: true } }, 1],
    ["the user queued it anyway", "unsure", { item: { anyTerm: true } }, 0],
    ["the user added it", "unsure", { item: { source: "added" } }, 0],
    ["its title is clear", "unsure", { item: { maybe: undefined } }, 0],
  ] as const)("applies when only clear matches should be and %s", async (_, role, o, asked) => {
    expect(await opened("only", role, o)).toEqual({ reason: "", unfit: undefined, asked });
  });

  it("moves queued ones to the jobs left out once the user skips them, but not one checked or wanted", async () => {
    await setup({ batchSize: 0 });
    const had = { key: "old", url: "https://x/old", reason: "Location" };
    const yoloQueue = [job("clear"), maybe("unclear"), maybe("checked", { anyTerm: true }), maybe("mine", { wanted: true })]; // prettier-ignore
    await chrome.storage.local.set({ yoloQueue, yoloLeftOut: [had] });
    const left = async () => {
      const s = await chrome.storage.local.get<{ yoloQueue: QueueItem[]; yoloLeftOut: LeftOut[] }>(null);
      return [s.yoloQueue.map((i) => i.key), s.yoloLeftOut.map((l) => [l.key, l.reason])];
    };
    const { yolo } = await chrome.storage.local.get<{ yolo: Yolo }>("yolo");
    await chrome.storage.local.set({ yolo: { ...yolo, unclearTitles: "only" } });
    await status();
    expect((await left())[0]).toHaveLength(4);
    await chrome.storage.local.set({ yolo: { ...yolo, unclearTitles: "skip" } });
    await vi.waitFor(async () =>
      expect(await left()).toEqual([
        ["clear", "checked", "mine"],
        [
          ["old", "Location"],
          ["unclear", discovery.UNCLEAR],
        ],
      ]),
    );
  });

  it("looks a LinkedIn job the user queues anyway up on the employer's own board", async () => {
    await setup({ enabled: true });
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith("/boards/contoso/jobs")
        ? new Response(JSON.stringify({ jobs: [{ absolute_url: "https://boards.greenhouse.io/contoso/jobs/1001", title: "Engineering Intern" }] })) // prettier-ignore
        : new Response("", { status: 404 }),
    );
    const l = { key: "linkedin:1", url: "https://www.linkedin.com/jobs/view/1", company: "Contoso", title: "Engineering Intern", source: "linkedin", reason: discovery.UNCLEAR }; // prettier-ignore
    await chrome.storage.local.set({ yoloQueue: [], yoloLeftOut: [l] });
    await coordinator.yoloHandlers.YOLO_QUEUE_LEFT!({ type: "YOLO_QUEUE_LEFT", key: "linkedin:1" }, {});
    expect((await running("greenhouse:1001")).item).toMatchObject({ listing: "linkedin:1", anyTerm: true });
  });
});
