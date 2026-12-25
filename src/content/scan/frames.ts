// Frames a page hides from people: none of the fields in one are asked. A page can look at the frame it is in only where
// the page around is the same origin's; another's is asked by message (AM_I_HIDDEN), which must say which frame.
import { isVisible, outOfSight } from "./visibility";

/** Whether a page hides a frame of its own. */
export const frameUnseen = (f: Element): boolean => !isVisible(f) || outOfSight(f);

/** Whether this page's frame, or one around it, is hidden, as far as the pages around can be read from here. */
export function frameHidden(): boolean {
  try {
    // Null at the top and in another origin's page.
    for (let w: Window = window; w.frameElement; w = w.parent) if (frameUnseen(w.frameElement)) return true;
  } catch {
    // The page around is another origin's.
  }
  return false;
}

/**
 * Where this frame is: its place among its page's frames, that page's among its own, from the top. Any page may count
 * another's frames, and the page sees nothing of it. -1 for one in a shadow root, which isn't counted.
 */
export function framePath(): number[] {
  const path: number[] = [];
  for (let w: Window = window; w !== w.parent; w = w.parent) {
    let i = w.parent.length - 1;
    while (i >= 0 && w.parent[i] !== w) i--;
    path.unshift(i);
  }
  return path;
}

/** The element of the frame at `path`, if this page holds it. */
export function frameAt(path: number[]): Element | undefined {
  const inner = window[path.at(-1) ?? -1];
  if (!inner || framePath().join() !== path.slice(0, -1).join()) return undefined;
  return [...document.querySelectorAll("iframe,frame")].find((f) => (f as HTMLIFrameElement).contentWindow === inner);
}
