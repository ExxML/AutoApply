// A date box that takes no typing (readonly): its day is picked in the calendar beside it, as a person has to.
import { MONTH_NAMES } from "../../shared/availability";
import { collapse } from "../../shared/normalize";
import { deepQueryAll } from "../scan/traverse";
import { pointerClick, realClick, waitFor } from "./events";

const CELLS = "button,td,[role=gridcell],[role=button]";
/** Another month's days, shown to fill the first and last week. */
const RE_OUTSIDE = /outside|other-?month|not-this-month|adjacent|\b(old|new)\b|prev-?month|next-?month/i;
const MAX_MONTHS = 60;

const days = (root: HTMLElement) =>
  (deepQueryAll(CELLS, root) as HTMLElement[]).filter(
    (c) => /^\d{1,2}$/.test(collapse(c.textContent ?? "")) && !c.querySelector(CELLS),
  );

/** The calendar around the box: the nearest ancestor holding a month's worth of days. */
function calendarOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement, i = 0; p && i < 5; p = p.parentElement, i++) if (days(p).length >= 28) return p;
  return null;
}

/** The month a calendar shows, counted from year 0: "December 2026" on an element of its own, not a button to another. */
function monthShown(root: HTMLElement): number | null {
  for (const e of deepQueryAll("*", root)) {
    if (e.children.length || e.closest("button")) continue;
    const m = /^([a-z]+)\.? (\d{4})$/i.exec(collapse(e.textContent ?? ""));
    const month = m ? MONTH_NAMES.findIndex((n) => n.toLowerCase().startsWith(m[1].toLowerCase())) : -1;
    if (m && m[1].length > 2 && month >= 0) return Number(m[2]) * 12 + month;
  }
  return null;
}

/** False when there is no calendar it can read, or the day can't be picked: the box is left as it was. */
export async function pickDay(el: HTMLInputElement, want: { y: number; m: number; d?: number }): Promise<boolean> {
  if (!calendarOf(el)) realClick(el);
  const root = await waitFor(() => calendarOf(el), 1000);
  if (!root) return false;
  const target = want.y * 12 + want.m - 1;
  for (let i = 0; i < MAX_MONTHS; i++) {
    const shown = monthShown(root);
    if (shown === null) return false;
    if (shown === target) break;
    const to = shown < target ? shown + 1 : shown - 1;
    const name = new RegExp(
      `^(${MONTH_NAMES[to % 12]} ${Math.floor(to / 12)}|(go to )?(the )?${shown < target ? "next" : "prev(ious)?"}( month)?)$`,
      "i",
    );
    const step = (deepQueryAll("button,[role=button]", root) as HTMLElement[]).find(
      (b) => name.test(collapse(b.getAttribute("aria-label") ?? b.title)) && !/\d/.test(b.textContent ?? ""),
    );
    // Its label says "next": not a step of the form's, being inside the calendar.
    if (!step) return false;
    pointerClick(step);
    if (!(await waitFor(() => monthShown(root) !== shown, 1000))) return false;
  }
  const day = days(root).find(
    (c) =>
      Number(c.textContent) === (want.d ?? 1) &&
      !RE_OUTSIDE.test(c.className) &&
      !c.matches(":disabled,[aria-disabled=true]"),
  );
  if (!day || monthShown(root) !== target) return false;
  const before = el.value;
  pointerClick(day);
  return !!(await waitFor(() => el.value !== before, 1000));
}
