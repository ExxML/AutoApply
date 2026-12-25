// Computed CSS colors as numbers.

let canvas: CanvasRenderingContext2D | null | undefined;
const parsed = new Map<string, number[]>();

/** The color of colors painted one over another, each through its filter or blend mode, as the browser mixes them. */
function painted(...layers: { color: string; filter?: string; blend?: string }[]): number[] {
  const key = JSON.stringify(layers);
  let v = parsed.get(key);
  if (v) return v;
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return [];
  canvas.clearRect(0, 0, 1, 1);
  for (const { color, filter = "none", blend = "source-over" } of layers) {
    canvas.filter = filter;
    canvas.globalCompositeOperation = blend as GlobalCompositeOperation;
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
  }
  canvas.filter = "none";
  canvas.globalCompositeOperation = "source-over";
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  parsed.set(key, (v = [r, g, b, a / 255]));
  return v;
}

/** A computed color's red, green, blue and alpha; oklch() and the like through a canvas, their numbers being no RGB. */
export const channels = (c: string): number[] =>
  /^(rgba?\(|#|transparent|$)/.test(c) ? (c.match(/[\d.]+/g) ?? []).map(Number) : painted({ color: c });

/** Whether a style changes the colors of what it holds. */
export const tints = ({ filter, mixBlendMode }: CSSStyleDeclaration): boolean =>
  /\(/.test(filter ?? "") || !/^(normal)?$/.test(mixBlendMode ?? "");

const css = ([r, g, b, a = 1]: number[]) => `rgba(${r},${g},${b},${a})`;
/** What a style's filter makes of a color: invert(1), brightness(100). */
export function filtered(c: number[], { filter }: CSSStyleDeclaration): number[] {
  const by = (filter ?? "")
    .match(/(?:brightness|contrast|grayscale|hue-rotate|invert|saturate|sepia)\([^)]*\)/g)
    ?.join(" ");
  return by ? painted({ color: css(c), filter: by }) : c;
}
/** A color mixed with what is under it by a style's `mix-blend-mode`. */
export const blended = (c: number[], on: number[], { mixBlendMode: blend }: CSSStyleDeclaration): number[] =>
  blend && blend !== "normal" ? painted({ color: css(on) }, { color: css(c), blend }) : c;

export const RE_PICTURE = /url\(|image-set|element\(/;
export const COLOR = /(?:rgba?|oklch|oklab|lab|lch|color|hsla?)\([^)]*\)/g;
export const solid = (c: number[]) => c.length >= 3 && (c[3] ?? 1) > 0.5;

const luminance = ([r, g, b]: number[]) => {
  const [x, y, z] = [r, g, b].map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); // prettier-ignore
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
};

/** Whether text of a color, at an opacity, can't be told from what it is written on: #eee on white, #1c1c1c on black. */
export function blends(text: number[], on: number[], opacity = 1): boolean {
  const a = Math.min(1, (text[3] ?? 1) * opacity);
  const shown = [0, 1, 2].map((i) => text[i] * a + on[i] * (1 - a));
  const apart = Math.max(...shown.map((v, i) => Math.abs(v - on[i])));
  if (apart <= 16) return true;
  const [x, y] = [luminance(shown), luminance(on)];
  return apart <= 40 && (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) < 1.35;
}
