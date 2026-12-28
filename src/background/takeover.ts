// Takes the user to a CAPTCHA (Autofill > Click CAPTCHAs for me): its tab in front and the mouse on it, all input
// blocked until then by the CAPTCHA helper (src/native/takeover.*). The helper clicks it once, the user solves any
// puzzle that opens, and giveBack() returns them after.
import type { CaptchaPoint, Message } from "../shared/messages";
import { expandGroup } from "./tabStrip";

export const TAKEOVER_HOST = "com.autoapply.takeover";
/** Longer than the longest wait on the user (content/yolo/takeover.ts): a page that never says it's done. */
const FORGET_MS = 150_000;

/** How long a checkbox gets to be drawn before input is blocked, and once it is (within the helper's 1 s limit). */
const DRAW_MS = 5000;
const HELD_MS = 600;

type Reply = { ok: boolean; why?: string; wayland?: boolean };
interface Helper {
  ask(...msg: (string | number)[]): Promise<Reply>;
  close(): void;
}

/** Thrown with the text for the Test button; a run falls back to its notification. */
export class TakeoverError extends Error {}

const SETUP = "run the setup command above";
const WHY: Record<string, string> = {
  fullscreen: "A full-screen app is in front, which AutoApply leaves alone. Close it and try again.",
  blocked: "The computer didn't let the helper hold the mouse and keyboard.",
};
/** Why the mouse got there but the helper didn't click, for the Test button. */
const NO_CLICK: Record<string, string> = {
  permission:
    "macOS needs your permission for the click: allow your browser in System Settings > Privacy & Security > Accessibility, then test again.",
  unsupported: "The click needs libXtst (the libxtst6 package on Debian and Ubuntu). Install it, then test again.",
  unknown: `The CAPTCHA helper is an older version that can't click: ${SETUP} again.`,
};

function connect(): Helper {
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connectNative(TAKEOVER_HOST);
  } catch {
    // Missing without the nativeMessaging permission.
    throw new TakeoverError(
      "AutoApply isn't allowed to reach the CAPTCHA helper yet: click Test in Settings → Autofill.",
    );
  }
  let waiting: { resolve: (r: Reply) => void; reject: (e: Error) => void } | undefined;
  let gone: Error | undefined;
  port.onMessage.addListener((r: Reply) => waiting?.resolve(r));
  port.onDisconnect.addListener(() => {
    const m = chrome.runtime.lastError?.message ?? "";
    gone = new TakeoverError(
      /not found/i.test(m)
        ? `The CAPTCHA helper isn't installed: ${SETUP}.`
        : /forbidden/i.test(m)
          ? `The CAPTCHA helper was set up for another copy of AutoApply: ${SETUP} again.`
          : `The CAPTCHA helper stopped (${m || "it disconnected"}): ${SETUP} again.`,
    );
    waiting?.reject(gone);
  });
  return {
    ask: (...msg) =>
      new Promise((resolve, reject) => {
        if (gone) return reject(gone);
        waiting = { resolve, reject };
        port.postMessage(msg);
      }),
    close: () => port.disconnect(),
  };
}

interface Held {
  tabId: number;
  /** The tab shown before; the user's to return to. */
  before?: number;
  helper: Helper;
  forget: ReturnType<typeof setTimeout>;
  over: Promise<void>;
  end: () => void;
}
let held: Held | undefined;

/** The CAPTCHA as the helper takes it: physical pixels in the page area, and on screen by the window's own account. */
export function aim(p: CaptchaPoint, zoom: number, linux: boolean): number[] {
  // shortcut: takes the page area to start at the window's left and end at its bottom, so a left sidebar shifts it on
  // macOS and Linux (Windows finds the page area itself); ask the window system there if that shows up.
  const beside = p.outerWidth - p.innerWidth * zoom;
  const border = beside < 20 ? beside / 2 : 0; // more is a side panel
  const x = p.screenX + border + p.x * zoom;
  const y = p.screenY + p.outerHeight - border - (p.innerHeight - p.y) * zoom;
  // X11 counts physical pixels, macOS and the browser logical ones.
  const scale = linux ? p.dpr / zoom : 1;
  return [p.x * p.dpr, p.y * p.dpr, p.innerWidth * p.dpr, p.innerHeight * p.dpr, x * scale, y * scale];
}

/** Where a CAPTCHA is; null: none shown; undefined: the page was too busy to say. */
type Look = CaptchaPoint | null | undefined;

/** Where the frame's CAPTCHA is in the tab's page area. */
async function locate(tabId: number, frameId: number, url: string, shown: boolean): Promise<Look> {
  const ask = (msg: Message, frameId: number): Promise<Look> =>
    Promise.race([
      chrome.tabs.sendMessage(tabId, msg, { frameId }).then(
        (p) => p ?? null,
        () => null,
      ),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 500)),
    ]);
  const p = await ask({ type: "CAPTCHA_POINT", shown }, frameId);
  if (!p || !frameId) return p;
  const at = await ask({ type: "FRAME_ORIGIN", url }, 0);
  return at && { ...at, x: at.x + p.x, y: at.y + p.y, box: p.box };
}

/** A checkbox still loading would lose the user's click. Others say nothing of themselves: taken as ready. */
const ready = async (tabId: number, p: CaptchaPoint) =>
  !p.box || !!(await chrome.tabs.sendMessage(tabId, { type: "CAPTCHA_DRAWN" }).catch(() => false));

/** Where the CAPTCHA is, `ready` once a click would count, waited on for up to `ms`. Throws if it passes meanwhile. */
async function settled(at: () => Promise<Look>, tabId: number, ms: number) {
  const end = Date.now() + ms;
  let p = await at();
  while (p) {
    if (await ready(tabId, p)) return { p, ready: true };
    let now: Look;
    // Too busy to say: asked again, as only this question has a time limit.
    do {
      if (Date.now() > end) return { p, ready: false };
      await new Promise((r) => setTimeout(r, 30));
      now = await at();
    } while (now === undefined);
    if (!now) throw new TakeoverError("The CAPTCHA passed by itself.");
    p = now;
  }
  return { p, ready: false };
}

/**
 * Brings `tabId` forward with the mouse on the CAPTCHA in its frame `frameId` (at `url`). That is measured before the tab
 * shows and again after: the mouse goes first, so the page never sees it jump, and is corrected only if the page moved.
 * It waits for the checkbox to be drawn before blocking anything, and a moment longer once shown for one drawn only then:
 * the user is let go on the CAPTCHA only when one click will do. `last`: even if it never says so.
 * `pointed` false: the page shows no CAPTCHA ready (yet). `why`: what kept the helper from clicking. Throws TakeoverError when the helper can't.
 */
export async function takeOver(
  tabId: number,
  frameId = 0,
  url = "",
  last = false,
): Promise<{ pointed: boolean; clicked: boolean; why?: string; ms: number; wayland: boolean }> {
  // One at a time: another tab's CAPTCHA waits until the user is done with this one.
  while (held && held.tabId !== tabId) {
    // A closed tab never says it's done.
    if (await chrome.tabs.get(held.tabId).catch(() => null))
      await Promise.race([held.over, new Promise((r) => setTimeout(r, 1000))]);
    else await giveBack(held.tabId);
  }
  if (!held) {
    const helper = connect();
    let end = () => {};
    const over = new Promise<void>((r) => (end = r));
    held = { tabId, helper, over, end, forget: setTimeout(() => void giveBack(tabId), FORGET_MS) };
  }
  const h = held;
  const find = (shown: boolean, ms: number) => settled(() => locate(tabId, frameId, url, shown), tabId, ms);
  try {
    const first = await find(false, DRAW_MS);
    const [tab, zoom, { os }] = await Promise.all([
      chrome.tabs.get(tabId),
      chrome.tabs.getZoom(tabId),
      chrome.runtime.getPlatformInfo(),
    ]);
    // A tab never shown yet gives its page's size as its window's on Linux: ask the browser.
    const { left, top, width, height } = await chrome.windows.get(tab.windowId);
    if (first.p) Object.assign(first.p, { screenX: left, screenY: top, outerWidth: width, outerHeight: height });
    if (h.before === undefined) h.before = (await chrome.tabs.query({ windowId: tab.windowId, active: true }))[0]?.id;
    await expandGroup(tab.groupId);
    // From here the user waits: nothing that can be done before or after belongs in between.
    const hold = await h.helper.ask("hold");
    if (!hold.ok) throw new TakeoverError(WHY[hold.why ?? ""] ?? "The CAPTCHA helper couldn't take over.");
    const t0 = performance.now();
    let pointed = false;
    let clicked = false;
    let why: string | undefined;
    let ms: number;
    try {
      const point = async (f: Awaited<ReturnType<typeof find>>) => {
        if (!f.p || !(f.ready || last)) return false;
        await h.helper.ask("point", ...aim(f.p, zoom, os === "linux"));
        return true;
      };
      await point(first);
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      pointed = await point(await find(true, HELD_MS));
    } finally {
      // Click only when the final point succeeded; both requests unblock input.
      const done = await h.helper.ask(pointed ? "click" : "release");
      clicked = pointed && done.ok && !hold.wayland;
      if (pointed && !done.ok)
        why = NO_CLICK[done.why ?? ""] ?? "The mouse moved, but the helper couldn't click. Test again.";
      ms = Math.round(performance.now() - t0);
    }
    return { pointed, clicked, why, ms, wayland: !!hold.wayland };
  } catch (e) {
    await giveBack(tabId);
    throw e;
  }
}

/** Done with the tab's CAPTCHA, solved or not: the user's tab and app again, unless they moved on themselves. */
export async function giveBack(tabId: number | undefined): Promise<void> {
  const h = held;
  if (!h || h.tabId !== tabId) return;
  held = undefined;
  clearTimeout(h.forget);
  try {
    const tab = await chrome.tabs.get(h.tabId);
    if (tab.active && (await chrome.windows.get(tab.windowId)).focused) {
      if (h.before !== undefined && h.before !== h.tabId) await chrome.tabs.update(h.before, { active: true });
      await h.helper.ask("back");
    }
  } catch {
    // The tab, the one before it or the helper is gone: the user stays where they are.
  } finally {
    h.helper.close();
    h.end();
  }
}
