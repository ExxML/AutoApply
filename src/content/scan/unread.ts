// Text on a page that people can't read, and so must never reach the AI: words planted there ("Mention the word banana")
// tell whoever repeats them for a bot. Used for a posting's description, a question's label and the review's snapshot.
import { collapse } from "../../shared/normalize";
import { demandsWords, withoutDemands } from "../../shared/trapWords";
import { pageLayout } from "./cover";
import { cutAway } from "./cut";
import { camouflage } from "./paint";
import { shadowOf } from "./traverse";
import { displaced, folded, offPage, outOfSight, rendered, textBox } from "./visibility";
import { shownOptions } from "./widgets";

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

/** Text no one can read where it stands, what a collapsed "Show more" holds too. */
export const unread = (el: Element): boolean =>
  !rendered(el) || outOfSight(el) || displaced(el) || camouflaged(el) || covered(el, el.textContent ?? "");

/**
 * Words planted inside text people read, for AI to follow: drawn invisibly, or a sentence for screen readers alone
 * (their "required" or "opens in a new tab" is shorter).
 */
export function planted(el: Element): boolean {
  const t = [...el.childNodes].map((c) => (c.nodeType === Node.TEXT_NODE ? c.textContent : "")).join("");
  const words = collapse(t);
  if (words.length < 4) return false;
  return (
    camouflaged(el) ||
    ((words.length >= 25 || demandsWords(words)) && (outOfSight(el) || displaced(el))) ||
    covered(el, words)
  );
}

/** A posting as the page's data has it, less such demands that the page, showing the rest of it, doesn't. */
export function asShown(text: string): string {
  if (!demandsWords(text)) return text;
  const heard = hearing();
  return text.split(/(?<=[.!?])\s+/).some((s) => s.length > 30 && heard(s)) ? withoutDemands(text, heard) : text;
}

/** All the words people can read on the page, letters and digits alone; what boxes and lists show of themselves too. */
function readable(): string {
  const memo = new Map<Element, boolean>();
  const shown = (el: Element) => {
    let s = memo.get(el);
    if (s === undefined) memo.set(el, (s = !unread(el)));
    return s;
  };
  const words = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.parentElement && shown(n.parentElement) ? (n.textContent ?? "") : "";
    if (!(n instanceof Element) || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(n.tagName)) return "";
    if (n instanceof HTMLSelectElement)
      return shown(n) ? shownOptions(n.options).map((o) => o.text).join(" ") : ""; // prettier-ignore
    const hint = n.getAttribute("placeholder");
    const own = hint && shown(n) && camouflage(n, undefined, "::placeholder") !== true ? hint : "";
    return own + [...(shadowOf(n)?.childNodes ?? []), ...n.childNodes].map(words).join("");
  };
  return squashed(words(document.body));
}
const squashed = (t: string) =>
  t
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Tells whether people can read a sentence on the page, which is read once, when first asked. */
function hearing(): (sentence: string) => boolean {
  let page: string | undefined;
  return (s) => (page ??= readable()).includes(squashed(s));
}

/**
 * What to send of the page: every text in a value, less its demands for given words ("include the word banana") that
 * people can't read there, whether a hidden hint, heading or option said them or an attribute did.
 */
export function readByPeople(): <T>(v: T) => T {
  const heard = hearing();
  const clean = (v: unknown): unknown => {
    if (typeof v === "string") return withoutDemands(v, heard);
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
    return v;
  };
  return clean as <T>(v: T) => T;
}
