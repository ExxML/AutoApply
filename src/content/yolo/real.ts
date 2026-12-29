// YOLO's real input (background/yolo/realInput.ts): on a page a bot check grades, in a tab, the run's clicks and typed
// answers go through Chrome's debugger, so the check sees a person's (trusted) events. Everything else, and every
// failure, stays with script input.
import { send, type RealOp } from "../../shared/messages";
import type { Yolo } from "../../shared/yolo";
import { IN_HOST } from "./frame";

let mode: Yolo["realInput"] = "off";
let graded = false;

/** The run's setting, from the background's hello ("off" where it can't apply). */
export const setRealMode = (m: Yolo["realInput"]) => void (mode = m);
/** Each step: whether a bot check grades this page. The points sent are the top frame's, so only it takes part. */
export const setGraded = (on: boolean) => void (graded = on && !IN_HOST && window.top === window);
export const realFor = (k: "clicks" | "typing") => mode !== "off" && graded && (mode === k || mode === "both");

const real = (op: RealOp) =>
  send({ type: "REAL_INPUT", op }).then(
    (r) => r.ok,
    () => false,
  );

const center = (r: DOMRect, spread = 0.4) => ({
  x: r.left + r.width * (0.5 + (Math.random() - 0.5) * spread),
  y: r.top + r.height * (0.5 + (Math.random() - 0.5) * spread),
});

/**
 * Passes over a few of the fields in view, as a person checking their answers does, then clicks `el` for real.
 * False when it didn't (a link opening a new window, which would show a tab, or no real input): press it as before.
 */
export async function realPress(el: HTMLElement): Promise<boolean> {
  if (el.closest("a[target=_blank]")) return false;
  // At once, also on a page that scrolls smoothly: the button would still move while it is measured.
  el.scrollIntoView({ block: "center", behavior: "instant" });
  const seen = [...document.querySelectorAll("input,textarea,select")]
    .map((f) => f.getBoundingClientRect())
    .filter((r) => r.width > 4 && r.height > 4 && r.top >= 0 && r.bottom <= innerHeight)
    .sort(() => Math.random() - 0.5)
    .slice(0, 3);
  for (const r of seen) if (!(await real({ kind: "move", ...center(r) }))) return false;
  // Over the button before it is measured: the debugger's bar, shown at the first move, resizes the page.
  if (!(await real({ kind: "move", ...center(el.getBoundingClientRect()) }))) return false;
  // A real click lands on whatever is on top there (a cookie banner over the button): then the script press, which
  // reaches the button itself, goes instead.
  const at = center(el.getBoundingClientRect());
  const top = document.elementFromPoint(at.x, at.y);
  if (!top || !(el.contains(top) || top.contains(el))) return false;
  const landing = guardLanding(el, top);
  try {
    return (await real({ kind: "click", ...at })) && !landing.missed();
  } finally {
    landing.stop();
  }
}

const PRESS_EVENTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];

/**
 * Keeps a real click from anything but `el`, or `top` over it: the page can still move between the measuring and the
 * click. Initech's did, scrolling smoothly, and the click meant for Continue opened the YouTube link in the footer.
 */
function guardLanding(el: Element, top: Element) {
  let hit: boolean | undefined;
  const check = (e: Event) => {
    if (!e.isTrusted) return;
    const path = e.composedPath();
    // Decided where the button goes down: the page may redraw its button before the click.
    hit ??= path.includes(el) || path[0] === top;
    if (hit) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const t of PRESS_EVENTS) addEventListener(t, check, true);
  return {
    missed: () => hit === false,
    stop: () => PRESS_EVENTS.forEach((t) => removeEventListener(t, check, true)),
  };
}

/** Types `text` over the focused box's content for real. False when it didn't: fill it by script. */
export function realType(el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<boolean> | false {
  if (!text) return false;
  el.select(); // typing replaces what the box holds
  return real({ kind: "type", text });
}
