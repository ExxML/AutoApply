// §11.3 visibility rules: where an element is laid out, and whether that leaves anything to see. Its own clips and
// filters are cut.ts; what it is painted with, paint.ts; what lies over it, cover.ts; what makes a honeypot, traps.ts.
import { cutAway, matrixOf } from "./cut";
import { boxParent, parentOf } from "./traverse";

/** How far the scroll boxes around an element have moved it. */
function scrolled(el: Element): [number, number] {
  let [x, y] = [scrollX, scrollY];
  for (let n = boxParent(el); n; n = boxParent(n)) {
    if (n === (document.scrollingElement ?? document.documentElement)) continue; // the window's own, counted above
    x += n.scrollLeft;
    y += n.scrollTop;
  }
  return [x, y];
}

/** Whether a test of where an element lies on the page holds, also once the scroll boxes around it are scrolled back. */
const pastEdge = (el: Element, test: (x: number, y: number) => boolean) =>
  test(scrollX, scrollY) && test(...scrolled(el));

/** 1 px or less, or left of or above the page: the cheap part of outOfSight, for long lists read again and again. */
export function offPage(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width <= 1 || r.height <= 1 || pastEdge(el, (x, y) => r.right + x <= 0 || r.bottom + y <= 0);
}

/** Where an element's words are drawn. */
export function textBox(el: Element): DOMRect {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
}

/** An element's words drawn off the page, out of its own box (text-indent: -9999px). */
export function displaced(el: Element): boolean {
  const r = textBox(el);
  return r.width > 0 && pastEdge(el, (x, y) => r.right + x <= 0 || r.bottom + y <= 0);
}

export const isVisible = (el: Element): boolean => visible(el, true);

/**
 * isVisible, opacity aside: for reading links, never for fields (honeypots hide with opacity). Fade-in result cards
 * sit at opacity 0 until scrolled into view, and the hidden host never paints (jobs.sap.com, live 2026-11-07).
 */
export const isVisibleAnyOpacity = (el: Element): boolean => visible(el, false);

/** Whether the element itself is drawn on the page, whatever screen readers are told; not its ancestors' opacity. */
export function isPainted(el: Element): boolean {
  const cs = getComputedStyle(el);
  return (
    !!el.getClientRects().length &&
    !/hidden|collapse/.test(cs.visibility) &&
    Number(cs.opacity || 1) > 0.05 &&
    !concealed(el)
  );
}

/** Too transparent to see, by itself or with what holds it. */
export function faint(el: Element): boolean {
  let opacity = 1;
  for (let n: Element | null = el; n && opacity > 0.05; n = boxParent(n))
    opacity *= Number(getComputedStyle(n).opacity || 1);
  return opacity <= 0.05;
}

function visible(el: Element, byOpacity: boolean): boolean {
  if (!el.getClientRects().length) return false;
  if (typeof el.checkVisibility === "function" && !el.checkVisibility({ visibilityProperty: true })) return false;
  const cs = getComputedStyle(el);
  if (cs.visibility === "hidden" || cs.visibility === "collapse" || cs.display === "none") return false;
  for (let n: Element | null = el; n; n = parentOf(n)) if (n.getAttribute("aria-hidden") === "true") return false;
  if (byOpacity && faint(el)) return false;
  const r = el.getBoundingClientRect();
  return !pastEdge(el, (x, y) => r.right + x < -1000 || r.bottom + y < -1000);
}

/**
 * A box that passes isVisible yet no one could see or type in: (nearly) zero-size, left of or above the page, or
 * clipped away by an overflow-hidden ancestor. Bot traps (honeypots) hide their inputs this way. What a scroll box
 * holds shows wherever that box does: a consent below the fold of Eightfold's dialog, over a page locked to the window.
 */
export function concealed(el: Element): boolean {
  if (offPage(el)) return true;
  const r = el.getBoundingClientRect();
  let [across, down] = [r, r];
  for (const { box: p, hidesX, hidesY, scrollsX, scrollsY } of clippers(el)) {
    if (hidesX && Math.min(across.right, p.right) - Math.max(across.left, p.left) <= 1) return true;
    if (hidesY && Math.min(down.bottom, p.bottom) - Math.max(down.top, p.top) <= 1) return true;
    if (scrollsX) across = p;
    if (scrollsY) down = p;
  }
  return false;
}

interface Clipper {
  n: Element;
  cs: CSSStyleDeclaration;
  box: DOMRect;
  hidesX: boolean;
  hidesY: boolean;
  scrollsX: boolean;
  scrollsY: boolean;
}

/** The boxes around an element that cut off what overflows them, or scroll it. An absolute one escapes unplaced boxes. */
function* clippers(el: Element): Generator<Clipper> {
  let position = getComputedStyle(el).position;
  for (let n = boxParent(el); n; n = boxParent(n)) {
    const cs = getComputedStyle(n);
    const paint = /paint|strict|content/.test(cs.contain ?? "");
    const holds = paint || (!!cs.transform && cs.transform !== "none");
    if (!holds && (position === "fixed" || (position === "absolute" && (cs.position || "static") === "static")))
      continue;
    position = cs.position;
    const [ox, oy] = [cs.overflowX || cs.overflow, cs.overflowY || cs.overflow];
    const c = {
      hidesX: paint || /hidden|clip/.test(ox),
      hidesY: paint || /hidden|clip/.test(oy),
      scrollsX: /auto|scroll/.test(ox),
      scrollsY: /auto|scroll/.test(oy),
    };
    if (c.hidesX || c.hidesY || c.scrollsX || c.scrollsY) yield { n, cs, box: n.getBoundingClientRect(), ...c };
  }
}

/**
 * In a box 1 px or less (the screen-reader-only pattern), or one that hides its overflow and shows no more than a sliver
 * of this. Not in a scroll box or a collapsed "Show more", bigger than that.
 */
function shutIn(el: Element, r: DOMRect): boolean {
  // Too small to use, or to hold what lies wholly outside it: no carousel or scroll box.
  const shuts = (box: number, size: number, out: boolean) => box <= 1 || box < size / 4 || (out && box < size * 1.5);
  for (const { n, cs, box: p, hidesX, hidesY } of clippers(el)) {
    if (n === document.body) break;
    if (p.width <= 1 || p.height <= 1) return true;
    if (hidesX && shuts(p.width, r.width, r.left >= p.right || r.right <= p.left)) return true;
    if (hidesY && shuts(p.height, r.height, r.top >= p.bottom || r.bottom <= p.top)) return true;
    // Before a scroll box's start, where it can't be scrolled to.
    if (cs.direction === "rtl" || /reverse/.test(cs.flexDirection)) continue;
    if (r.right + n.scrollLeft <= p.left || r.bottom + n.scrollTop <= p.top) return true;
  }
  return false;
}

/** Whether a page's reader may open the shut box an element is in: an accordion's or a "Show more"'s, not a 1 px one. */
export function folded(el: Element): boolean {
  for (const { n, box } of clippers(el)) {
    if (box.width > 1 && box.height > 1) continue;
    if (box.width <= 1) return false;
    return !!n.parentElement?.querySelector('[aria-expanded],button,summary,[role=button],[role=tab],a[href^="#"]');
  }
  return true;
}

/** Placed far right of or below everything people look at: `left: 9999px`, `top: 9999px`, `translateY(9999px)`. */
function farAway(el: Element, r: DOMRect): boolean {
  const root = document.documentElement;
  let right = r.left + scrollX - Math.max(root.clientWidth, 1280);
  // Past the page's edge at all, on one that won't scroll there.
  if (right > 0 && [root, document.body].some((n) => /hidden|clip/.test(getComputedStyle(n).overflowX))) right += 200;
  for (let n: Element | null = el; n && n !== document.body; n = boxParent(n)) {
    const cs = getComputedStyle(n);
    // Beside a scroll box or carousel's own edge: its next slides sit there, but not thousands of pixels off.
    if (n !== el && right > 200 && /auto|scroll|hidden|clip/.test(cs.overflowX))
      right = r.left - n.getBoundingClientRect().right - 3000;
    const top = () => n!.getBoundingClientRect().top;
    if (cs.position === "fixed" && innerHeight > 200 && top() > innerHeight + 200) return true;
    const transformed = !!cs.transform && cs.transform !== "none" && typeof DOMMatrix !== "undefined";
    const moved =
      cs.position === "absolute" ||
      (cs.position === "relative" && parseFloat(cs.top) > 1000) ||
      parseFloat(/^\S+ (\S+)/.exec(cs.translate ?? "")?.[1] ?? "0") > 1000 ||
      (transformed && matrixOf(cs).m42 > 1000);
    if (!moved) continue;
    const parent = (n as HTMLElement).offsetParent ?? document.body;
    const form = n.closest("form");
    const bottoms = [parent, form, document.body].map((b) => b?.getBoundingClientRect().bottom ?? 0);
    // A popup drawn at the end of a page whose body is only as tall as the window has more room.
    if (top() > Math.max(...bottoms) + (form || parent !== document.body ? 1000 : 5000)) return true;
  }
  return right > 200;
}

/**
 * Unmistakably out of sight: 1 px or less, off the page, or clipped shut. Unlike concealed(), never a box a bigger one
 * merely scrolls or clips out of view (a scroll container's lower rows, a carousel's next step), which can be a real
 * question; so this alone marks a required box as a honeypot.
 */
export function outOfSight(el: Element): boolean {
  let known = look?.get(el);
  if (known === undefined) look?.set(el, (known = isOutOfSight(el)));
  return known ?? isOutOfSight(el);
}

let look: Map<Element, boolean> | null = null;
/** Runs `read`, which changes nothing on the page, remembering what is out of sight: a scan asks of each box many times. */
export function oneLook<T>(read: () => T): T {
  look ??= new Map();
  try {
    return read();
  } finally {
    look = null;
  }
}

function isOutOfSight(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width <= 1 || r.height <= 1 || shrunk(el, r)) return true;
  // All but a sliver of it past the page's edge: a hidden label's last letters can reach the margin.
  if (pastEdge(el, (x, y) => r.right + x <= r.width / 4 || r.bottom + y <= r.height / 4)) return true;
  return cutAway(el) || shutIn(el, r) || farAway(el, r);
}

/** Scaled or zoomed to under a third of its size: too small to read. */
function shrunk(el: Element, r: DOMRect): boolean {
  const { offsetWidth: w = 0, offsetHeight: h = 0, currentCSSZoom: zoom = 1 } = el as HTMLElement & { currentCSSZoom?: number }; // prettier-ignore
  return zoom < 0.3 || (w * h > 0 && r.width * r.height < w * h * 0.09);
}
