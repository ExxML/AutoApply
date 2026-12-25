// What is laid over a control or its question: a blank box or picture people see in its place.
import { camouflage, opaque, pseudoSheet } from "./paint";
import { boxParent, composedContains, deepQueryAll } from "./traverse";

/** Bigger than a cover over one question: a loading mask, a dialog's backdrop. */
const MASK_AREA = 400_000;
const POPUP =
  "dialog,[role=dialog],[role=alertdialog],[role=listbox],[role=menu],[role=grid],[role=tree],[role=tooltip]";

/** In one that shows words: an open list or calendar, drawn over the page until it is closed. */
const isPopup = (el: Element, target: Element) => {
  const popup = el.closest(POPUP) ?? el.querySelector(POPUP);
  if (!popup || composedContains(popup, target)) return false;
  return [popup, ...popup.querySelectorAll("*")].some(
    (n) => [...n.childNodes].some((t) => t.nodeType === Node.TEXT_NODE && t.textContent?.trim()) && !camouflage(n),
  );
};
const BUSY =
  '[role=progressbar],[role=status],[aria-busy=true],[class*="spinner" i],[class*="loading" i],[class*="loader" i]';

/** Where an element paints among its siblings, and whether what is inside it stays at that level. */
function layer(el: Element): [number, boolean] {
  const cs = getComputedStyle(el);
  const z = parseInt(cs.zIndex);
  const parent = boxParent(el);
  const item = !!parent && /flex|grid/.test(getComputedStyle(parent).display);
  const placed = cs.position !== "static";
  const apart =
    Number(cs.opacity || 1) < 1 || (!!cs.transform && cs.transform !== "none") || cs.isolation === "isolate";
  const level = Number.isNaN(z) || !(placed || apart || item) ? (placed || apart ? 1 : 0) : z < 0 ? -1 : z + 1;
  return [level, apart || ((placed || item) && !Number.isNaN(z)) || /fixed|sticky/.test(cs.position)];
}

/** The level an element paints at inside `top`, through the boxes between them. */
function levelIn(el: Element, top: Element | null): number {
  let level = 0;
  for (let n: Element | null = el; n && n !== top; n = boxParent(n)) {
    const [own, apart] = layer(n);
    level = apart ? own : level < 0 ? level : Math.max(own, level);
  }
  return level;
}

/** In the flow, a block's background is painted before all text and boxes; an inline or flex one in its turn. */
const inTurn = (el: Element) =>
  /^inline/.test(getComputedStyle(el).display) ||
  /^(IMG|IFRAME|VIDEO|CANVAS|OBJECT|EMBED|svg)$/i.test(el.tagName) ||
  /flex|grid/.test(getComputedStyle(boxParent(el) ?? el).display);

interface Sheet {
  el: Element;
  r: DOMRect;
  /** Of a pseudo-element: its own level inside `el`. */
  pseudo?: number;
  /** Shows nothing of its own and takes no clicks: no part of a widget. */
  blank?: boolean;
}

const WIDGET = "a,button,input,select,textarea,label,[role],[tabindex],[onclick]";
/** Another box to type in counts too: people type in the one on top. */
const isBlank = (el: Element) =>
  el.matches("input,textarea") || (!el.textContent?.trim() && !el.matches(WIDGET) && !el.querySelector(WIDGET));

const touches = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const has = (r: DOMRect, [x, y]: number[]) => r.left <= x && x <= r.right && r.top <= y && y <= r.bottom;
/** Nine points across a box: covered at each, it is covered, by one sheet or several. */
const spots = (r: DOMRect) =>
  [0.15, 0.5, 0.85].flatMap((x) => [0.15, 0.5, 0.85].map((y) => [r.left + r.width * x, r.top + r.height * y]));

/** The page's boxes as laid out, read once per scan: what may lie over a control is looked up among them. */
export class Layout {
  private readonly boxes: Sheet[] = [];
  private readonly opaque = new Map<Element, boolean>();
  private readonly pseudos = new Map<Element, Sheet[]>();

  constructor(elements: Iterable<Element>) {
    for (const el of elements) {
      const r = el.getBoundingClientRect();
      if (r.width >= 5 && r.height >= 5) this.boxes.push({ el, r });
    }
  }

  /**
   * Whether a control, or the text at `text` in an element, lies under something opaque, or behind the background of a
   * box around it (z-index: -1). Not under what holds one of `others` (a floating label on its box), an open popup, or
   * a bar fixed to the window. "mask": under a sheet as big as a loading screen's.
   */
  covers(target: Element, others: Element[], text?: DOMRect): boolean | "mask" {
    const sheets = this.over(target, others, text);
    if (!sheets.length) return false;
    const mask = sheets.some(
      ({ el, r }) => el.matches(BUSY) || !!el.querySelector(BUSY) || r.width * r.height >= MASK_AREA,
    );
    return mask ? "mask" : true;
  }

  /** Whether a text box whose question shows lies under blank sheets alone, not a widget drawn over its own box. */
  blanked(target: Element, others: Element[]): boolean {
    const sheets = this.over(target, others);
    return sheets.length > 0 && sheets.every((s) => s.blank ?? isBlank(s.el));
  }

  /** What covers a control or text, sheet by sheet; none unless they cover all of it. */
  private over(target: Element, others: Element[], text?: DOMRect): Sheet[] {
    const r = text ?? target.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return [];
    const over = [...this.boxes, ...this.pseudosNear(target)].filter(
      (s) =>
        touches(s.r, r) &&
        // A widget's own parts are drawn over it.
        (text || s.el === target || !composedContains(target, s.el)) &&
        this.hides(s, target, [target, ...others]),
    );
    return spots(r).every((at) => over.some((s) => has(s.r, at))) ? over : this.sunk(target, r);
  }

  /** Whether a sheet is opaque and painted above the target. */
  private hides({ el, pseudo }: Sheet, target: Element, own: Element[]): boolean {
    const inside = pseudo !== undefined && composedContains(el, target);
    if (!inside && own.some((o) => composedContains(el, o))) return false;
    if (pseudo === undefined && !this.isOpaque(el)) return false;
    if (isPopup(el, target) || (!inside && stuck(el))) return false;
    // The nearest box holding both, and the level each paints at in it.
    let top: Element | null = inside ? el : boxParent(el);
    while (top && !composedContains(top, target)) top = boxParent(top);
    const mine = inside ? pseudo : Math.max(levelIn(el, top), pseudo ?? -1);
    const its = levelIn(target, top);
    if (mine !== its) return mine > its;
    if (inside) return pseudo === its && its > 0;
    const after = !!(target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    return after && (mine > 0 || inTurn(el));
  }

  private isOpaque(el: Element): boolean {
    let o = this.opaque.get(el);
    if (o === undefined) this.opaque.set(el, (o = opaque(el)));
    return o;
  }

  /** The background it was sent behind (z-index: -1): of a box around it that keeps no layers of its own. */
  private sunk(target: Element, r: DOMRect): Sheet[] {
    let level = 0;
    // The body's background is the window's, under everything, unless the root has one of its own.
    const bare = !this.isOpaque(document.documentElement);
    for (let n = target, p = boxParent(n); p && !(bare && p === document.body); n = p, p = boxParent(p)) {
      const [own, apart] = layer(n);
      level = apart ? own : level < 0 ? level : Math.max(own, level);
      if (level >= 0 || layer(p)[1] || !this.isOpaque(p)) continue;
      const pr = p.getBoundingClientRect();
      if (spots(r).every((at) => has(pr, at))) return [{ el: p, r: pr, blank: true }];
    }
    return [];
  }

  /** Solid pseudo-elements laid out over a box around the target, by that box or by an empty element in it. */
  private pseudosNear(target: Element): Sheet[] {
    const out: Sheet[] = [];
    for (let p = boxParent(target); p && p !== document.body; p = boxParent(p)) {
      const { width, height } = p.getBoundingClientRect();
      if (width * height >= MASK_AREA) break;
      for (const el of [p, ...p.children])
        if (el === p || (!el.firstElementChild && !el.textContent?.trim())) out.push(...this.pseudosOf(el));
    }
    return out;
  }

  private pseudosOf(el: Element): Sheet[] {
    let found = this.pseudos.get(el);
    if (found) return found;
    this.pseudos.set(el, (found = []));
    for (const name of ["::before", "::after"]) {
      const sheet = pseudoSheet(el, name);
      if (!sheet?.fill?.length || Number(sheet.cs.opacity || 1) <= 0.9) continue;
      const { cs } = sheet;
      const from = getComputedStyle(el).position === "static" ? (el as HTMLElement).offsetParent : el;
      if (!from) continue;
      const box = from.getBoundingClientRect();
      const [w, h] = [parseFloat(cs.width), parseFloat(cs.height)];
      const r = new DOMRect(box.left + from.clientLeft + (parseFloat(cs.left) || 0), box.top + from.clientTop + (parseFloat(cs.top) || 0), w, h); // prettier-ignore
      const z = parseInt(cs.zIndex);
      const pseudo = Number.isNaN(z) ? 1 : z < 0 ? -1 : z + 1;
      found.push({ el, r, pseudo, blank: /^""$/.test(cs.content) });
    }
    return found;
  }
}

/** The layout of the page as it stands, for a look outside a scan. */
export const pageLayout = () => new Layout(deepQueryAll("*"));

/** Held to the window: a header or footer bar the page scrolls under. Not one set in a box about its own size. */
function stuck(el: Element): boolean {
  for (let n: Element | null = el; n && n !== document.body; n = boxParent(n)) {
    const { position } = getComputedStyle(n);
    if (position === "fixed") return true;
    if (position !== "sticky") continue;
    const room = boxParent(n)?.getBoundingClientRect().height ?? 0;
    if (room > n.getBoundingClientRect().height * 3) return true;
  }
  return false;
}
