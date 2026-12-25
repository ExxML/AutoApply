// Styles that cut an element away where it stands: clip, clip-path, mask, filter, backface-visibility.
import { channels, COLOR, RE_PICTURE } from "./color";
import { boxParent } from "./traverse";

/** The least of an element that must be left to see it by: a tenth, and more than a sliver. */
const sliver = (left: number, size: number) => left <= 2 || left < size / 10;

/** The computed `clip` (absolute boxes only): rect(0, 0, 0, 0). */
function clippedOut({ clip }: CSSStyleDeclaration): boolean {
  const [top, right, bottom, left] = (/^rect\((.+)\)$/.exec(clip)?.[1] ?? "").split(/[\s,]+/).map(parseFloat);
  return right - left <= 1 || bottom - top <= 1;
}

/** A mask of nothing but clear colors, or drawn at no size. */
function maskedOut({ maskImage = "", maskSize = "" }: CSSStyleDeclaration): boolean {
  if (!maskImage.includes("(")) return false;
  const stops = RE_PICTURE.test(maskImage) ? [] : (maskImage.match(COLOR) ?? []).map(channels);
  return (stops.length > 0 && stops.every((c) => (c[3] ?? 1) < 0.1)) || /^0(px|%)?( |$)/.test(maskSize);
}

/** A `clip-path` that leaves next to nothing: inset(50%), circle(0), a polygon with no width, an empty SVG shape. */
function pathedOut({ clipPath = "" }: CSSStyleDeclaration, box: DOMRect): boolean {
  const [, shape, args] = /^(\w+)\((.*)\)/.exec(clipPath) ?? [];
  const px = (s = "0", size: number) => (parseFloat(s) || 0) * (s.endsWith("%") ? size / 100 : 1);
  const span = (at: number[]) => Math.max(...at) - Math.min(...at);
  const words = (s: string) => s.trim().split(/\s+/);
  switch (shape) {
    case "url": {
      const ref = document.getElementById(args.replace(/["#]/g, ""));
      return ref?.tagName.toLowerCase() === "clippath" && !ref.childElementCount;
    }
    case "path":
      return span([0, ...(args.match(/-?[\d.]+/g) ?? []).map(Number)]) <= 2;
    case "polygon": {
      const points = args.replace(/^(nonzero|evenodd),/, "").split(",").map(words); // prettier-ignore
      const side = (i: number, size: number) => sliver(span(points.map((p) => px(p[i], size))), size);
      return side(0, box.width) || side(1, box.height);
    }
    case "circle":
    case "ellipse":
      // "closest-side" and the like leave a full shape.
      return words(args.split(/ ?at /)[0]).some((r) => /^[\d.]/.test(r) && sliver(2 * px(r, box.width), box.width));
    case "inset": {
      const [t, r = t, b = t, l = r] = words(args.split(" round ")[0]);
      const left = box.width - px(l, box.width) - px(r, box.width);
      return sliver(left, box.width) || sliver(box.height - px(t, box.height) - px(b, box.height), box.height);
    }
    default:
      return false;
  }
}

/** A filter that leaves nothing to make out. */
function filteredOut({ filter = "" }: CSSStyleDeclaration): boolean {
  const [, amount, percent] = /opacity\(([\d.]+)(%?)\)/.exec(filter) ?? [];
  if (amount && Number(amount) / (percent ? 100 : 1) < 0.1) return true;
  return Number(/blur\(([\d.]+)px\)/.exec(filter)?.[1] ?? 0) >= 20;
}

/** Turned away: a card's back, whose `backface-visibility: hidden` draws nothing. */
function facesAway(n: Element, cs: CSSStyleDeclaration): boolean {
  if (cs.backfaceVisibility !== "hidden" || typeof DOMMatrix === "undefined") return false;
  let m = matrixOf(cs);
  for (let p = boxParent(n); p; p = boxParent(p)) {
    const ps = getComputedStyle(p);
    if (ps.transformStyle !== "preserve-3d") break;
    m = matrixOf(ps).multiply(m);
  }
  return m.m33 < 0;
}

export const matrixOf = (cs: CSSStyleDeclaration) =>
  new DOMMatrix(cs.transform && cs.transform !== "none" ? cs.transform : undefined);

/** Drawn as nothing where it stands, by its own style or that of a box around it. */
export function cutAway(el: Element): boolean {
  for (let n: Element | null = el; n && n !== document.body; n = boxParent(n)) {
    const cs = getComputedStyle(n);
    if (/absolute|fixed/.test(cs.position) && clippedOut(cs)) return true;
    if (filteredOut(cs) || maskedOut(cs) || facesAway(n, cs)) return true;
    if (cs.clipPath && cs.clipPath !== "none" && pathedOut(cs, n.getBoundingClientRect())) return true;
  }
  return false;
}
