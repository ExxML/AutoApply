// One YOLO run at a time: a queued job (or a page read for discovery) loaded in a host and driven by the content
// script inside it (src/content/yolo), which reports each step and the outcome. The run lives in session storage, so
// a service-worker restart mid-application loses nothing but in-memory waiters.
import {
  CAPTCHA_SELF_CLEAR_MS,
  CAPTCHA_WAIT_MS,
  EMAIL_WAIT_MS,
  isSocialUrl,
  topLevelUrl,
} from "../../shared/constants";
import type { YoloResult } from "../../shared/messages";
import { createStorage, session } from "../../shared/storage";
import type { Guess, QueueItem, SubmissionReview } from "../../shared/yolo";
import { expandGroup, GROUPS, leaveGroup } from "../tabStrip";
import { giveBack } from "../takeover";
import { serial } from "./applicationStore";
import { closeTab, openFrame, openTab } from "./host";
import { applyUrl } from "./jobKey";
import type { Link } from "./sources";
import type { Term } from "./termText";

export interface Run {
  id: string;
  item: QueueItem;
  mode: "apply" | "scrape";
  host: "frame" | "tab" | "visible";
  tabId?: number;
  startedAt: number;
  /** Last sign of progress: the driver's hello or a step. */
  stepAt: number;
  helloAt: number;
  steps: string[];
  /** The last page it read, for the attempt log (attempts.ts). */
  page?: { site: string; text: string };
  /** The step it came back to too often, and until when it may still change (YOLO_STEP). */
  stuck?: { step: string; until: number };
  guesses: Guess[];
  /** The employer's posting the run reached, when the queued link was a job board's. */
  atsUrl?: string;
  /** An embedded ATS form's own address, loaded from the company page that framed it: where a tab retry starts. */
  embedUrl?: string;
  /** Debug logging: every field the run filled and its answer, by document and field. */
  answers?: Record<string, Guess>;
  /** The documents fetched for upload, in order (addUpload). */
  uploads?: string[];
  /** What the confirmation page said. */
  confirmation?: string;
  /** For the application's record (Application.notes). */
  notes?: string[];
  /** The page a final Submit was last pressed on, and the run's steps by then. */
  sent?: { path: string; step: number };
  /** Submitted, but held until the emailed link or code: the page after it confirms it, unless it says it failed. */
  confirming?: boolean;
  /** An emailed link was just handed out: the sites its page must land on. */
  linkSites?: string[];
  /** Sent back to the posting once, after an account step left the application (YOLO_STEP): its steps by then. */
  returned?: number;
  /** Its steps when a sign-up was first turned down for an address that has an account (YOLO_STEP). */
  taken?: number;
  /** Account keys this run made a password for (YOLO_CREDENTIAL): asked again, it gets the same one. */
  madeAccounts?: string[];
  /** The account its site's sign-in is for (YOLO_CREDENTIAL). */
  account?: string;
  /** Accounts it asked a password reset for, and those it then made a password for. */
  resets?: string[];
  resetsMade?: string[];
  /** Its account is left alone for now (accounts.ts): the job waits in the queue. */
  accountHeld?: boolean;
  /** When the computer last woke from sleeping during the run. */
  wokeAt?: number;
  reviewPolicy?: SubmissionReview;
  reviewKey?: string;
  /** An application explicitly queued by Resume all, independently of automatic YOLO batches. */
  resumeKey?: string;
  hasGuessedAnswers?: boolean;
  reviewTab?: boolean;
  documentId?: string;
  /** Its job is skipped for these dates (YOLO_TERM). */
  term?: Term[];
  /** Its job is skipped for a requirement the user doesn't meet, or for another role (YOLO_TERM). */
  unfit?: string;
  /** Carries on a run parked at a CAPTCHA (parked.ts), in its own tab, once the user opens it. */
  adopted?: boolean;
}

const KEY = "yoloRun";
const store = createStorage("background");
export const WATCHDOG = "yolo-watchdog";
/** No driver within this long: the page didn't load, or refused to run hidden. */
const HELLO_MS = 45_000;
const STEP_MS = 180_000;
const RUN_MS = 12 * 60_000;
/** With AI review or navigation, an application can take several times as long. */
export const REVIEW_RUN_MS = 45 * 60_000;

/**
 * The run's uploads, kept apart from it: handlers save the whole run as they read it, and one answering another message
 * at that moment dropped an upload.
 */
const UPLOADS = "yoloUploads";
const uploadWrites = serial();
const uploadsOf = async (runId: string) => {
  const u = await session.get<{ run: string; ids: string[] }>(UPLOADS);
  return u && u.run === runId ? u.ids : [];
};

export const getRun = async (): Promise<Run | null> => {
  const run = await session.get<Run>(KEY);
  const ids = run ? await uploadsOf(run.id) : [];
  return run && ids.length ? { ...run, uploads: [...new Set([...(run.uploads ?? []), ...ids])] } : run;
};
export const saveRun = (r: Run) => session.set(KEY, r);
export const addUpload = (runId: string, id: string) =>
  uploadWrites(async () => {
    const ids = await uploadsOf(runId);
    if (!ids.includes(id)) await session.set(UPLOADS, { run: runId, ids: [...ids, id] });
  });

/** Messages from the run's page: any frame of the hidden host (no tab), or of the run's tab. */
export function fromRun(run: Run | null, s: chrome.runtime.MessageSender): run is Run {
  if (!run) return false;
  return run.host === "frame" ? !s.tab && /^https?:/.test(s.url ?? "") : s.tab?.id === run.tabId;
}

const scrapes = new Map<string, (links: Link[] | null) => void>();

export async function start(
  item: QueueItem,
  mode: Run["mode"],
  host: Run["host"],
  review?: {
    policy: SubmissionReview;
    key?: string;
    tab: boolean;
  },
  resumeKey?: string,
): Promise<Run> {
  const now = Date.now();
  const run: Run = {
    id: crypto.randomUUID(),
    item,
    mode,
    host,
    startedAt: now,
    stepAt: now,
    helloAt: 0,
    steps: [],
    guesses: [],
    ...(resumeKey ? { resumeKey } : {}),
    ...(review ? { reviewPolicy: review.policy, reviewKey: review.key, reviewTab: review.tab } : {}),
  };
  const url = mode !== "apply" ? item.url : host === "frame" ? applyUrl(item.url) : topLevelUrl(applyUrl(item.url));
  // Saved before the page loads: its driver says hello as soon as it starts.
  await saveRun(run);
  // Survives a browser restart, which loses the run: the job goes back in the queue (index.ts initYolo).
  if (mode === "apply" && host !== "visible") await store.set({ yoloInFlight: item });
  if (host === "frame") await openFrame(url);
  else {
    // The user's own tab (popup "YOLO apply to job tabs"): it starts where a tab of YOLO's would, left in the background.
    if (item.tabId === undefined) run.tabId = await openTab(url, host === "tab" ? GROUPS.running : undefined);
    else {
      run.tabId = item.tabId;
      await chrome.tabs.update(run.tabId, { url });
    }
    if (review?.tab) await chrome.tabs.update(run.tabId, { autoDiscardable: false });
    await saveRun(run);
    watchTab(run);
  }
  await chrome.alarms.create(WATCHDOG, { periodInMinutes: 0.5 });
  return run;
}

/** The run's tab is the user's own, opened before it (or none): never YOLO's to close. */
export const ownTab = (run: Run) => run.tabId === undefined || run.tabId === run.item.tabId;

/** Drives a page already open in `run.tabId` (a parked one) from where it stands. */
export async function adoptTab(run: Run) {
  await saveRun(run);
  watchTab(run);
  await chrome.alarms.create(WATCHDOG, { periodInMinutes: 0.5 });
}

/** Reads a page's links in the hidden host (Indeed results, career sites without an API); null = a bot check stood in. */
export async function scrape(url: string, timeoutMs = 40_000): Promise<Link[] | null> {
  const run = await start(
    { key: url, alt: "", listing: "", url, company: "", title: "", location: "", source: "", postedAt: 0, addedAt: 0 },
    "scrape",
    "frame",
  );
  return new Promise((resolve) => {
    const t = setTimeout(() => void end(run.id).then(() => resolve([])), timeoutMs);
    scrapes.set(run.id, (links) => (clearTimeout(t), resolve(links)));
  });
}

/** Clears the run if it is still `id`; returns it, so its result is handled once. */
export async function end(id: string, keepTab = false): Promise<Run | null> {
  const run = await getRun();
  if (run?.id !== id) return null;
  // Before the run: a worker dying in between leaves no marker to requeue a finished job by.
  await store.set({ yoloInFlight: null });
  await session.remove(KEY);
  unwatchTab();
  await chrome.alarms.clear(WATCHDOG);
  await giveBack(run.tabId);
  if (keepTab || ownTab(run)) return run;
  if (run.host === "tab" || (run.reviewKey && run.reviewTab)) await closeTab(run.tabId!);
  else if (run.adopted) await leaveGroup(run.tabId!);
  return run;
}

/** A scrape's links reach the discovery that waits for them; an application's result is the caller's to record. */
export function resolveScrape(run: Run, r: YoloResult) {
  scrapes.get(run.id)?.(r.status !== "scraped" ? [] : r.walled ? null : r.links);
  scrapes.delete(run.id);
}

/** The run's failure when it is overdue; null while it is on time. */
export function overdue(run: Run, now = Date.now(), limitMs = RUN_MS): YoloResult | null {
  const status = run.host === "frame" ? "hostBlocked" : "failed";
  if (!run.helloAt && now - run.startedAt > HELLO_MS) return { status, reason: "The page didn't load" };
  // A tab waits on the user: a CAPTCHA step gets the driver's whole wait (and its moment to pass by itself), and the
  // run no time limit meanwhile. A visible tab has none at all.
  const visible = run.host === "visible";
  const captcha = run.host !== "frame" && run.steps.at(-1)?.startsWith("captcha|");
  // A verification step waits on the inbox without stepping.
  const wait = captcha
    ? CAPTCHA_SELF_CLEAR_MS + CAPTCHA_WAIT_MS
    : run.steps.at(-1)?.startsWith("verify|")
      ? EMAIL_WAIT_MS
      : 0;
  if (now - run.stepAt > wait + STEP_MS) {
    // The hidden frame went quiet before any form (Los Pollos's apply page never loaded there; a tab's did): nothing
    // was filled or sent yet, so a tab retry can't apply twice.
    if (run.host === "frame" && !run.steps.some((s) => s.startsWith("form|")))
      return { status: "hostBlocked", reason: "The page stopped responding" };
    return { status: "failed", reason: captcha ? "The CAPTCHA wasn't solved" : "No progress for 3 minutes" };
  }
  if (!visible && !captcha && now - run.startedAt > limitMs)
    return { status: "failed", reason: `Took over ${Math.round(limitMs / 60_000)} minutes` };
  return null;
}

/**
 * Counts the time the computer slept (from `asleepSince` until `now`) as paused: the run's clocks that started before
 * it move on by as much, so the limits above count awake time only. Progress made since waking stays as it is.
 */
export function credit(run: Run, asleepSince: number, now = Date.now()) {
  const shift = (t: number) => (t <= asleepSince ? t + now - asleepSince : t);
  run.startedAt = shift(run.startedAt);
  run.stepAt = shift(run.stepAt);
  run.wokeAt = now;
}

/** The computer woke during the run moments ago: a failure now is likely the sleep's (an expired session, no network). */
export const woke = (run: Run, now = Date.now()) => !!run.wokeAt && now - run.wokeAt < STEP_MS;

// ---------- tab hosts ----------
// A tab's content script waits to be told it runs YOLO (a hidden frame knows from its ancestors). Listening only
// while a tab run exists keeps tab events from waking the worker otherwise.
let tabListener: ((id: number, info: chrome.tabs.OnUpdatedInfo) => void) | null = null;
let openedListener: ((tab: chrome.tabs.Tab) => void) | null = null;

export function watchTab(run: Run) {
  unwatchTab();
  // YOLO's group the run's tab is in. A tab opened from a background tab names the one in front of the user as its
  // opener, but joins the group of the one it came from. The user's own tab may be in a group with their other tabs.
  let group: number | undefined;
  const inGroup = (groupId = -1) => void (group = groupId < 0 || ownTab(run) ? undefined : groupId);
  tabListener = (id, info) => {
    if (id !== run.tabId) return;
    if (info.groupId !== undefined) inGroup(info.groupId);
    if (info.status === "complete") void attach(id);
  };
  // A page opening its next step in a new tab: carry on in the run's tab instead.
  openedListener = (tab) => {
    const id = tab.id;
    if (id === undefined || (tab.openerTabId !== run.tabId && (group === undefined || tab.groupId !== group))) return;
    const follow = (url: string | undefined) => {
      void closeTab(id);
      if (url && !isSocialUrl(url) && run.tabId !== undefined) void chrome.tabs.update(run.tabId, { url });
    };
    const url = tab.pendingUrl || tab.url;
    // The browser's own new tab page: the user, in the run's tab (at its CAPTCHA), opened a tab for themselves.
    if (url && !/^(https?:|about:blank)/.test(url)) return;
    if (url && url !== "about:blank") return follow(url);
    // A blank window the page gives its address next (Glassdoor's apply: about:blank, then its link to the employer).
    const addressed = (tabId: number, _: unknown, t: chrome.tabs.Tab) => {
      const u = t.pendingUrl || t.url;
      if (tabId !== id || !u || u === "about:blank") return;
      chrome.tabs.onUpdated.removeListener(addressed);
      follow(u);
    };
    chrome.tabs.onUpdated.addListener(addressed);
    setTimeout(() => {
      if (!chrome.tabs.onUpdated.hasListener(addressed)) return;
      chrome.tabs.onUpdated.removeListener(addressed);
      follow(undefined);
    }, 5000);
  };
  chrome.tabs.onUpdated.addListener(tabListener);
  chrome.tabs.onCreated.addListener(openedListener);
  if (run.tabId === undefined) return;
  void attach(run.tabId);
  // The user's own job tab may start in a collapsed group; one collapsed later is index.ts's (keepExpanded).
  void chrome.tabs
    .get(run.tabId)
    .then((t) => {
      inGroup(t.groupId);
      return expandGroup(t.groupId);
    })
    .catch(() => undefined);
}

function unwatchTab() {
  if (tabListener) chrome.tabs.onUpdated.removeListener(tabListener);
  if (openedListener) chrome.tabs.onCreated.removeListener(openedListener);
  tabListener = openedListener = null;
}

/** Retries until the page's content script listens (it loads at document_idle, after "complete" at times). */
async function attach(tabId: number) {
  for (let i = 0; i < 40; i++) {
    if (await chrome.tabs.sendMessage(tabId, { type: "YOLO_ATTACH" }, { frameId: 0 }).catch(() => null)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}
