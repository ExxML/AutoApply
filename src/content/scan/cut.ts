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

/** The SVG shape a style names on this page: null where it names none, or one there isn't. */
const shapeOf = (style: string) => {
  const id = /^url\("?#([^")]+)"?\)/.exec(style)?.[1];
  return id === undefined ? undefined : document.getElementById(id);
};

/** A mask of nothing but clear colors, drawn at no size, or of an SVG shape that is empty or not there. */
function maskedOut({ maskImage = "", maskSize = "" }: CSSStyleDeclaration): boolean {
  if (!maskImage.includes("(")) return false;
  const shape = shapeOf(maskImage);
  if (shape !== undefined && !shape?.childElementCount) return true;
  const stops = RE_PICTURE.test(maskImage) ? [] : (maskImage.match(COLOR) ?? []).map(channels);
  return (stops.length > 0 && stops.every((c) => (c[3] ?? 1) < 0.1)) || /^0(px|%)?( |$)/.test(maskSize);
}

type Span = [number, number];
/** Along each side of a box, from where to where a `clip-path` shape leaves it. Null: all of it, as far as can be told. */
function shapeSpans(clipPath: string, { width: w, height: h }: DOMRect): [Span, Span] | null {
  const [, shape, args] = /^(\w+)\((.*)\)/.exec(clipPath) ?? [];
  const px = (s = "0", size: number) => (parseFloat(s) || 0) * (s.endsWith("%") ? size / 100 : 1);
  const words = (s: string) => s.trim().split(/\s+/);
  const span = (at: number[]): Span => [Math.min(...at), Math.max(...at)];
  if (shape === "path") {
    const at = span([0, ...(args.match(/-?[\d.]+/g) ?? []).map(Number)]);
    return [at, at];
  }
  if (shape === "polygon") {
    const points = args.replace(/^(nonzero|evenodd),/, "").split(",").map(words); // prettier-ignore
    return [span(points.map((p) => px(p[0], w))), span(points.map((p) => px(p[1], h)))];
  }
  if (shape === "inset") {
    const [t, r = t, b = t, l = r] = words(args.split(" round ")[0]);
    return [[px(l, w), w - px(r, w)], [px(t, h), h - px(b, h)]]; // prettier-ignore
  }
  if (shape === "circle" || shape === "ellipse") {
    const [size, at = "50% 50%"] = args.split(/ ?at /);
    const [rx, ry = rx] = words(size);
    if (!/^[\d.]/.test(rx)) return null; // "closest-side" and the like leave a full shape
    const [x, y] = words(at);
    const round = (c: number, r: number): Span => [c - r, c + r];
    return [round(px(x, w), px(rx, w)), round(px(y, h), px(ry, h))];
  }
  return null;
}

/** A `clip-path` that leaves next to nothing: inset(50%), circle(0), a shape beside the box, an empty SVG one. */
function pathedOut({ clipPath = "" }: CSSStyleDeclaration, box: DOMRect): boolean {
  const shape = shapeOf(clipPath);
  if (shape) return shape.tagName.toLowerCase() === "clippath" && !shape.childElementCount;
  const left = ([from, to]: Span, size: number) => sliver(Math.min(to, size) - Math.max(from, 0), size);
  const spans = shapeSpans(clipPath, box);
  return !!spans && (left(spans[0], box.width) || left(spans[1], box.height));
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

/** An element's transform, its `rotate` first: "y 180deg", "0 1 0 180deg", "90deg". */
export function matrixOf({ rotate = "", transform }: CSSStyleDeclaration): DOMMatrix {
  const [angle, ...axis] = /\d/.test(rotate) ? rotate.split(" ").reverse() : [];
  const about = { x: "1,0,0", y: "0,1,0" }[axis[0]] ?? (axis.length === 3 ? axis.reverse().join() : "0,0,1");
  return new DOMMatrix(`${angle ? `rotate3d(${about},${angle}) ` : ""}${/^(none)?$/.test(transform) ? "" : transform}`);
}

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
