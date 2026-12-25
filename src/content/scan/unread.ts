// Text on a page that people can't read, and so must never reach the AI: words planted there ("Mention the word banana")
// tell whoever repeats them for a bot. Used for a posting's description, a question's label and the review's snapshot.
import { collapse } from "../../shared/normalize";
import { demandsWords } from "../../shared/trapWords";
import { pageLayout } from "./cover";
import { cutAway } from "./cut";
import { camouflage } from "./paint";
import { displaced, folded, offPage, outOfSight, textBox } from "./visibility";

/** Camouflaged as far as can be told: not over a picture. */
const camouflaged = (el: Element, root?: Element) => [true, "page"].includes(camouflage(el, root));

/** Under something opaque. Slow, so asked only of words that would matter to an answer. */
const covered = (el: Element, words: string) =>
  demandsWords(words) && pageLayout().covers(el, [], textBox(el)) !== false;

/** Text no one sees: camouflaged, off the page, cut away or covered. Not what a collapsed "Show more" or accordion holds. */
export const stealthy = (el: Element, root: Element): boolean =>
  offPage(el) ||
  displaced(el) ||
  camouflaged(el, root) ||
  cutAway(el) ||
  !folded(el) ||
  covered(el, el.textContent ?? "");

/** A label or description for screen readers alone (or bots): people don't read it. */
export const unread = (el: Element): boolean => outOfSight(el) || camouflaged(el);

/**
 * Words planted inside text people read, for AI to follow: drawn invisibly, or a sentence for screen readers alone
 * (their "required" or "opens in a new tab" is shorter).
 */
export function planted(el: Element): boolean {
  const t = [...el.childNodes].map((c) => (c.nodeType === Node.TEXT_NODE ? c.textContent : "")).join("");
  const words = collapse(t);
  if (words.length < 4) return false;
  return camouflaged(el) || ((words.length >= 25 || demandsWords(words)) && outOfSight(el)) || covered(el, words);
}
