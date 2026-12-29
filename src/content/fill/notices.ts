// Notices to be read before they can be agreed to: scrolled to their end, as whoever reads them does. Hammerco's "I
// acknowledge that I have read…" stays disabled until then, and the application stopped at it.
import { isDisabled } from "../scan/fields";
import { composedContains, deepQueryAll, parentOf } from "../scan/traverse";
import { isVisible } from "../scan/visibility";
import { scrollTo } from "./dropdown";
import { sleep, waitFor } from "./events";

const CONTROLS = "input:not([type=hidden]),select,textarea,button,[role=checkbox],[role=combobox],[role=listbox]";
const RE_AGREE = /^(i )?(have read|accept|agree|acknowledge|confirm|consent|understand)\b/i;

/** Text in a scroll box of its own, with more of it below, that asks nothing. */
const isNotice = (el: HTMLElement) =>
  el.scrollHeight > el.clientHeight + 4 &&
  el.clientHeight > 40 &&
  /auto|scroll/.test(getComputedStyle(el).overflowY) &&
  isVisible(el) &&
  (el instanceof HTMLTextAreaElement ? el.readOnly || el.disabled : !deepQueryAll(CONTROLS, el).length);

/** The notices above a control, in the smallest part of the page that holds both. */
function noticesAbove(control: Element): HTMLElement[] {
  for (let p = parentOf(control); p; p = parentOf(p)) {
    const found = deepQueryAll("*", p).filter(
      (n) =>
        control.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING &&
        !composedContains(n, control) &&
        isNotice(n),
    );
    if (found.length || p.matches("form,dialog,[role=dialog],body")) return found;
  }
  return [];
}

/** Scrolls the notices above these controls to their end. Whether there were any. */
export async function readNotices(controls: Element[]): Promise<boolean> {
  const read = controls.map((c) => [c, noticesAbove(c)] as const).filter(([, notices]) => notices.length);
  if (!read.length) return false;
  for (const n of new Set(read.flatMap(([, notices]) => notices))) scrollTo(n, n.scrollHeight);
  await sleep(50); // the page's turn to unlock what refuses a click without being disabled
  await waitFor(() => !read.some(([c]) => isDisabled(c)), 2000);
  return true;
}

/** Reads the notices that lock a checkbox, a radio or an "I agree" button, here or in one part of the page. */
export const unlockAgreements = (root?: Element) =>
  readNotices(
    deepQueryAll(
      "input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],button,[role=button]",
      root,
    ).filter(
      (c) => isDisabled(c) && isVisible(c) && (!c.matches("button,[role=button]") || RE_AGREE.test(c.innerText.trim())),
    ),
  );
