// Taking the user to the page's CAPTCHA (background/takeover.ts), and where on it the mouse goes. The helper
// clicks it; a puzzle, or a click it couldn't make, is the user's.
import { CAPTCHA_SELF_CLEAR_MS } from "../../shared/constants";
import { send, type CaptchaPoint } from "../../shared/messages";
import { sleep } from "../fill/events";
import { deepQueryAll } from "../scan/traverse";
import { isVisible } from "../scan/visibility";
import { challenge } from "./classify";

/** How long the user has to click the CAPTCHA, and then to solve what it opens. */
const CLICK_MS = 10_000;
const SOLVE_MS = 120_000;
/** How long a challenge page has to draw its widget once shown. */
const DRAW_MS = 5000;

/** Polls, unlike waitFor, which sees nothing of the user leaving the tab. */
async function until(fn: () => boolean, ms: number, every = 100): Promise<boolean> {
  for (const end = performance.now() + ms; !fn() && performance.now() < end;) await sleep(every);
  return fn();
}

/** Checks that aren't a known CAPTCHA frame: "Press & Hold", GeeTest, Amazon's, Arkose. For aiming only. */
const OTHER_CHECKS =
  '#px-captcha,.geetest_btn_click,.geetest_radar_tip,#amzn-captcha-verify-button,iframe[src*="arkoselabs.com"],iframe[src*="funcaptcha.com"]';

const target = (): HTMLElement | undefined => challenge() ?? deepQueryAll(OTHER_CHECKS).find(isVisible);

const RE_CHECKBOX = /recaptcha\/(api2|enterprise)\/anchor|hcaptcha\.com.*frame=checkbox|challenges\.cloudflare\.com/;

/** reCAPTCHA answers a tick through a second frame, loaded after the checkbox: clicked before that, it spins for seconds. */
const answers = () =>
  !location.pathname.startsWith("/recaptcha/") ||
  Array.from({ length: parent.length }, (_, i) => parent[i]).some((w) => {
    try {
      return /\/bframe/.test(w.location.pathname) && w.document.readyState === "complete";
    } catch {
      return false; // another site's frame
    }
  });

/** In a CAPTCHA's own frame: its checkbox is drawn, so a click ticks it. Before, the frame is blank or "Verifying…". */
export const checkboxDrawn = () =>
  RE_CHECKBOX.test(location.href) &&
  answers() &&
  deepQueryAll("#recaptcha-anchor,#checkbox,input[type=checkbox]").some((el) =>
    // The box itself, or what stands in for it.
    [el, el.parentElement].some(
      (e) => !!e && e.offsetWidth > 8 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
    ),
  );

const RE_CLOUDFLARE = /challenges\.cloudflare\.com/;

/** In Cloudflare's own frame: it shows nothing at all, where a live check always says something ("Verifying…"). */
export const checkBlank = () =>
  RE_CLOUDFLARE.test(location.href) &&
  !deepQueryAll("*").some(
    (el) =>
      !el.children.length &&
      !!el.textContent?.trim() &&
      el.offsetWidth > 0 &&
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  );

/** Blank for this long, a check is dead: one still loading is blank for a moment. */
const DEAD_MS = 4000;
/** How long a check is watched once met, and again each time its tab is shown. */
const WATCH_MS = 20_000;
/** A restarted check's frame may be gone for a moment, which is no sign that it passed. */
const RESTART_MS = 3000;
const MAX_RESTARTS = 3;
let watch: AbortController | undefined;

/**
 * Restarts a Cloudflare check that died, through its own public reset (pageTimers.ts): the user still answers it. Its
 * frame reloads, cut off from the page and blank for good, when the page moves it after it started. UKG's sign-up does:
 * its card component re-parents the form in an animation frame, late in a hidden tab, so the user came to a grey box.
 * Watched again once the tab is shown, when frames held back until then can move it too. Returns `cleared`, false while
 * the check restarts.
 */
export function reviveCheck(cleared: () => boolean): () => boolean {
  watch?.abort();
  if (!RE_CLOUDFLARE.test(challenge()?.src ?? "")) return cleared;
  const { signal } = (watch = new AbortController());
  let restarts = 0;
  let restarted = -Infinity;
  let looking = false;
  const passed = () => performance.now() - restarted > RESTART_MS && cleared();
  const look = async () => {
    if (looking) return;
    looking = true;
    let blank: number | undefined; // since when
    for (const end = performance.now() + WATCH_MS; performance.now() < end && restarts < MAX_RESTARTS;) {
      if (signal.aborted || passed()) break;
      if (!(await send({ type: "CAPTCHA_LOOK" }).catch(() => null))?.blank) blank = undefined;
      else if (blank === undefined) blank = performance.now();
      else if (performance.now() - blank >= DEAD_MS) {
        blank = undefined;
        restarts++;
        restarted = performance.now();
        document.dispatchEvent(new Event("autoapply-check-restart"));
      }
      // A hidden tab's own timer is good for once a second; sleep() would ask the background each time.
      await new Promise((r) => setTimeout(r, 1000));
    }
    looking = false;
  };
  document.addEventListener("visibilitychange", () => !document.hidden && void look(), { signal });
  void look();
  return passed;
}

/** A checkbox that waits for a click, never passing by itself as Cloudflare's often does. */
export const needsClick = () =>
  /recaptcha\/(api2|enterprise)\/anchor|hcaptcha\.com.*frame=checkbox/.test(challenge()?.src ?? "");

/** The user clicked into the CAPTCHA: its frame (or the shadow host around it) holds the focus. */
function clicked(): boolean {
  const el = document.activeElement;
  return !document.hidden && !!el && (el.tagName === "IFRAME" || (el !== document.body && !!target() && holds(el)));
}
function holds(el: Element): boolean {
  let n: Node | undefined = target();
  while (n) {
    if (el.contains(n)) return true;
    const root = n.getRootNode();
    n = root instanceof ShadowRoot ? root.host : undefined;
  }
  return false;
}

/** On the checkbox of reCAPTCHA, hCaptcha and Turnstile alike, in their two sizes (measured 2026-12-21): a row, and a square with it at the top left. */
export function spot(r: { width: number; height: number }, checkbox: boolean): { x: number; y: number } {
  if (checkbox && r.height < 100) return { x: 26, y: r.height / 2 };
  if (checkbox && r.width < 200 && r.height < 200) return { x: 26, y: 36 };
  return { x: r.width / 2, y: r.height / 2 };
}

/** A place in this page, with what puts it on screen. */
const place = (x: number, y: number, box = false): CaptchaPoint => ({
  box,
  x,
  y,
  innerWidth,
  innerHeight,
  outerWidth,
  outerHeight,
  screenX,
  screenY,
  dpr: devicePixelRatio,
});

/** Scrolls to the element and gives the point on it for the mouse. */
export async function pointAt(el: HTMLElement, checkbox: boolean, shown: boolean): Promise<CaptchaPoint> {
  // Once shown, the page takes its window's size within a frame or two.
  if (shown) {
    await until(() => !document.hidden, 300, 10);
    await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(60)]);
  }
  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  const r = el.getBoundingClientRect();
  const at = spot(r, checkbox);
  return place(r.left + at.x, r.top + at.y, checkbox && RE_CHECKBOX.test((el as HTMLIFrameElement).src));
}

export async function captchaPoint(shown: boolean): Promise<CaptchaPoint | null> {
  const el = target();
  return el ? pointAt(el, el === challenge(), shown) : null;
}

/** Where the frame at `url` starts in this page: an embedded form's CAPTCHA is measured from its own frame. */
export function frameOrigin(url: string): CaptchaPoint | null {
  const frames = (deepQueryAll("iframe") as HTMLIFrameElement[]).filter(isVisible);
  const same = frames.filter((f) => f.src && new URL(f.src, location.href).origin === new URL(url).origin);
  // shortcut: a form's frame that redirected to another site is taken to be the largest; match frames exactly if a
  // page with several gets it wrong.
  const area = (f: Element) => f.clientWidth * f.clientHeight;
  const [f] = (same.length ? same : frames).sort((a, b) => area(b) - area(a));
  if (!f) return null;
  const r = f.getBoundingClientRect();
  return place(r.left + f.clientLeft, r.top + f.clientTop);
}

/**
 * Takes the user to the CAPTCHA and waits while they do it, then puts them back. "off": not taken (the setting is off,
 * the helper can't, or they're at it already); "left": they didn't solve it.
 */
export async function takeToCaptcha(cleared: () => boolean): Promise<"cleared" | "left" | "off"> {
  if (clicked() && document.hasFocus()) return "off";
  const take = (last?: boolean) =>
    send({ type: "CAPTCHA_TAKEOVER", last }).catch(() => ({ shown: false, pointed: false }));
  const r = await take();
  if (!r.shown) return "off";
  // Not ready even once shown: the mouse stayed where it was, and goes there as soon as it is.
  if (!r.pointed && (await until(() => cleared() || !!target(), DRAW_MS)) && !cleared()) await take(true);
  // A check drawn in the page itself (Press & Hold) takes no focus, but the page sees the press.
  let pressed = false;
  const onPress = (e: Event) => (pressed ||= e.isTrusted);
  addEventListener("pointerdown", onPress, true);
  const over = () => cleared() || document.hidden;
  const started = () => pressed || clicked();
  await until(() => over() || started(), CLICK_MS);
  if (!over() && started()) await until(over, SOLVE_MS);
  removeEventListener("pointerdown", onPress, true);
  const done = cleared();
  await send({ type: "CAPTCHA_DONE" }).catch(() => undefined);
  return done ? "cleared" : "left";
}

/** Outside a run: takes the user to the check unless it passes by itself first. */
export async function askUser(cleared: () => boolean): Promise<"cleared" | "left" | "off"> {
  if (!needsClick() && (await until(cleared, CAPTCHA_SELF_CLEAR_MS))) return "cleared";
  return takeToCaptcha(cleared);
}
