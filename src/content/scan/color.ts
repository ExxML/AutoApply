// Computed CSS colors as numbers.

let canvas: CanvasRenderingContext2D | null | undefined;
const parsed = new Map<string, number[]>();

/** A computed color's red, green, blue and alpha; oklch() and the like through a canvas, their numbers being no RGB. */
export function channels(c: string): number[] {
  if (/^(rgba?\(|#|transparent|$)/.test(c)) return (c.match(/[\d.]+/g) ?? []).map(Number);
  let v = parsed.get(c);
  if (v) return v;
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return [];
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = c;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  parsed.set(c, (v = [r, g, b, a / 255]));
  return v;
}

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
