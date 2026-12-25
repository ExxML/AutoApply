// What an element is painted with: whether its text can be read on what is behind it, and whether it hides what it covers.
import { boxParent } from "./traverse";
import { blended, blends, channels, COLOR, filtered, RE_PICTURE, solid, tints } from "./color";
import { drawnScale } from "./visibility";

const clipsToText = (cs: CSSStyleDeclaration) => /\btext\b/.test(cs.backgroundClip || cs.webkitBackgroundClip || "");

/** The colors an element paints behind its text, none if it lets what is behind it show, null for a picture. */
function fillOf(cs: CSSStyleDeclaration, letters = false): number[][] | null {
  if (!letters && clipsToText(cs)) return [];
  const image = cs.backgroundImage && cs.backgroundImage !== "none" ? cs.backgroundImage : "";
  if (RE_PICTURE.test(image)) return null;
  const stops = (image.match(COLOR) ?? []).map(channels);
  if (stops.length && stops.every(solid)) return stops;
  const c = channels(cs.backgroundColor);
  return solid(c) ? [c] : [];
}

/** Drawn by something other than its CSS, or by another page. */
const EMBEDDED = /^(IMG|IFRAME|VIDEO|CANVAS|OBJECT|EMBED)$/;

/** An element's own background, or picture, hides what is behind it (a see-through picture still takes the clicks). */
export function opaque(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (Number(cs.opacity || 1) <= 0.9 || cs.visibility === "hidden") return false;
  if (el instanceof SVGElement) {
    if (el.tagName.toLowerCase() === "svg") return [...el.querySelectorAll("rect,path,polygon,circle")].some(opaque);
    return solid(channels(cs.fill));
  }
  if (Number(/blur\(([\d.]+)px\)/.exec(cs.backdropFilter ?? "")?.[1] ?? 0) >= 10) return true;
  const fill = EMBEDDED.test(el.tagName) ? null : fillOf(cs);
  return fill ? fill.length > 0 : cs.pointerEvents !== "none";
}

/** Whether a pseudo-element is drawn out of the flow, and with what. */
export function pseudoSheet(el: Element, pseudo: string): { cs: CSSStyleDeclaration; fill: number[][] | null } | null {
  const cs = getComputedStyle(el, pseudo);
  if (!cs.content || /^(none|normal)$/.test(cs.content) || cs.position !== "absolute") return null;
  return { cs, fill: fillOf(cs) };
}

/** What a box laid behind the text from elsewhere paints there: its pseudo-elements', a sibling's, a sibling's child's. */
function behind(n: Element, p: Element | null, at: DOMRect): number[][] | null {
  let found: number[][] = [];
  for (const pseudo of ["::before", "::after"]) {
    const sheet = pseudoSheet(n, pseudo);
    if (sheet && !sheet.fill) return null;
    if (sheet?.fill?.length) found = sheet.fill;
  }
  for (const o of p && p !== document.documentElement ? p.children : []) {
    if (o === n) continue;
    for (const x of [o, ...o.children]) {
      const r = x.getBoundingClientRect();
      if (r.left > at.left + 1 || r.right < at.right - 1 || r.top > at.top + 1 || r.bottom < at.bottom - 1) continue;
      const c = /^(IMG|VIDEO|CANVAS|PICTURE|SVG)$/i.test(x.tagName) ? null : fillOf(getComputedStyle(x));
      if (!c) return null;
      if (c.length) found = c;
    }
  }
  return found;
}

/** Whether the page fills its window: its bare background is then white, not what a site's own page draws behind it. */
const OWN_WINDOW = window === window.top || /^(chrome-)?extension:/.test(location.ancestorOrigins?.[0] ?? "");

/**
 * Text drawn so no one can read it where it stands: tiny, transparent, or the color of its background. Where that
 * can't be told: "picture" over one, "page" on a page that gives no background of its own (a see-through frame, dark
 * mode). `pseudo`: for the text of a pseudo-element (::placeholder) in place of the element's.
 */
export function camouflage(el: Element, root: Element = document.body, pseudo?: string): boolean | "picture" | "page" {
  const own = getComputedStyle(el, pseudo);
  if (parseFloat(own.fontSize) * drawnScale(el) < 4) return true;
  let opacity = pseudo ? Number(own.opacity || 1) : 1;
  const tinting: Element[] = [];
  for (let n: Element | null = el; n && n !== root.parentElement; n = boxParent(n)) {
    const cs = getComputedStyle(n);
    if ((opacity *= parseFloat(cs.opacity || "1")) < 0.1) return true;
    if (tints(cs)) tinting.push(n);
  }
  let text = [channels(own.webkitTextFillColor || own.color)];
  if ((text[0][3] ?? 1) < 0.1) {
    // Clear letters read by their shadow.
    if ((own.textShadow?.match(COLOR) ?? []).map(channels).some(solid)) return false;
    // Gradient text: clear letters showing a background cut to their shape.
    let n: Element | null = el;
    while (n && !clipsToText(getComputedStyle(n))) n = boxParent(n);
    const shown = n ? fillOf(getComputedStyle(n), true) : [];
    if (!shown) return "picture";
    if (!shown.length) return true;
    text = shown;
  }
  if (text.some((t) => t.length < 3)) return false;
  let fill: number[][] | null = [];
  const chain: Element[] = [];
  for (let n: Element | null = el; n; n = boxParent(n)) {
    chain.push(n);
    fill = fillOf(getComputedStyle(n));
    if (!fill || fill.length) break;
  }
  if (!fill) return "picture";
  // Those above what paints the background; a tint among them changes the text alone, one further out both.
  const above = fill.length ? chain.slice(0, -1) : chain;
  const bare = !fill.length; // nothing there to blend with
  const lost = (on: number[]) =>
    text.every((t) => {
      let [a, b] = [t, on];
      for (const n of tinting) {
        const cs = getComputedStyle(n);
        a = filtered(a, cs);
        if (above.includes(n)) a = bare ? a : blended(a, on, cs);
        else b = filtered(b, cs);
      }
      return blends(a, b, opacity);
    });
  if (!(fill.length ? fill : [[255, 255, 255]]).every(lost)) return false;
  // Slower, so only for text that seems hidden: a box from elsewhere may be what it is read on.
  const at = el.getBoundingClientRect();
  for (const n of above) {
    const c = behind(n, boxParent(n), at);
    if (!c) return "picture";
    if (c.length && !c.every(lost)) return false;
    if (n.parentElement?.shadowRoot && !n.assignedSlot) return "picture"; // its host may draw anything there
  }
  if (fill.length) return true;
  return OWN_WINDOW && !/dark/.test(getComputedStyle(document.documentElement).colorScheme) ? true : "page";
}
