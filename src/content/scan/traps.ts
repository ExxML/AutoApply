// Honeypots: controls a page hides from people, or tells them to leave alone, so that whoever answers one is a bot. One
// rule for every kind of control, used by the scan, by the fill just before it types, on sign-in pages, and for buttons.
//
// What it asks: visibility.ts (where a thing is laid out), paint.ts (its colors), cover.ts (what lies over it) and
// shared/trapWords.ts (what it says). Real pages are built in the same ways (custom checkboxes, screen-reader labels,
// hidden upload boxes), so each rule names the ones it lets through. A new trick, or a real question taken for one:
// add it to test/fixtures/trapCases.ts, which holds both sides, and change the rule until both pass.
import { RE_HELPER_CLASS } from "../../shared/constants";
import { normalize } from "../../shared/normalize";
import { trapChoice, trapControl, trapHeading, trapNamed, trapWords } from "../../shared/trapWords";
import type { FieldDescriptor } from "../../shared/types";
import { type Layout, pageLayout } from "./cover";
import { labelShown } from "./groups";
import { controlLabel, labelElementFor, legendOf, textOf } from "./labels";
import { camouflage } from "./paint";
import { deepQueryAll, parentOf } from "./traverse";
import { concealed, concealer, displaced, faint, isVisible, outOfSight, rendered, textBox } from "./visibility";

/** Why a control is left alone: shown in the review's page snapshot. */
export const TRAP = {
  worded: "bot trap, CAPTCHA or honeypot (never filled)",
  hidden: "hidden from people (honeypot)",
  question: "its question is hidden from people (honeypot)",
  frame: "in a frame hidden from people (honeypot)",
} as const;
type Trap = (typeof TRAP)[keyof typeof TRAP];

export const isHiddenTrap = (why: string | undefined): boolean =>
  why === TRAP.hidden || why === TRAP.question || why === TRAP.frame;

/** What the rule needs of a field (a FieldHandle is one). */
export interface Asked {
  el: HTMLElement;
  members?: HTMLElement[];
  searchInput?: HTMLInputElement;
  /** A date's separate Month / Day / Year boxes. */
  sections?: HTMLInputElement[];
  /** The box around the control and its question. */
  container: Element;
  desc: Pick<FieldDescriptor, "kind" | "label" | "required" | "placeholder">;
}

/**
 * What can't be told of one field alone. "picture": its question is lost on a background no one can compute; "page": on
 * a page that gives none. "mask": under a sheet as big as a loading screen's. "inert": people can't use it for now.
 * "upload": an upload hidden whole, perhaps behind a button elsewhere. "unasked": nothing says what it is for.
 */
type Doubt = "picture" | "page" | "mask" | "inert" | "upload" | "unasked";
/** "seen": people read its question. Null: nothing told against it. */
type Verdict = Trap | Doubt | "seen" | null;

type Hidden = (el: Element) => boolean;
const NATIVE = "input:not([type=hidden]),select,textarea";
const WIDGET = '[role=combobox],[aria-haspopup],[tabindex],button,[class*="select" i]';
const PRESSED = "button,[role=button],a,label,[aria-haspopup]";

const composedClosest = (el: Element, test: (n: Element) => boolean): Element | null => {
  for (let n: Element | null = el; n; n = parentOf(n)) if (test(n)) return n;
  return null;
};

// ---------- words ----------

/** What CSS writes beside an element ("::after { content: 'Leave this blank' }"). */
const cssText = (el: Element) =>
  ["::before", "::after"].map((p) => /^"(.*)"$/s.exec(getComputedStyle(el, p).content ?? "")?.[1] ?? "").join(" ");

const altTexts = (el: Element) => [el, ...el.querySelectorAll("img")].map((n) => n.getAttribute("alt") ?? "");

/** An element's text, unless it is a passage: about more than one box. */
const shortText = (el: Element) => {
  const t = textOf(el);
  return t.length <= 300 ? t : "";
};

/**
 * What stands around a field's box in a form laid out flat, up to the fields beside it. What is between two is the later
 * one's, unless classed as a description of the one before it.
 */
function beside(container: Element): Element[] {
  const helps = (n: Element) => RE_HELPER_CLASS.test(n.getAttribute("class") ?? "");
  const until = (next: (n: Element) => Element | null): [Element[], boolean] => {
    const out: Element[] = [];
    let n = next(container);
    for (; n && !n.matches(NATIVE) && !n.querySelector(NATIVE); n = next(n)) out.push(n);
    return [out, !!n];
  };
  const [before, follows] = until((n) => n.previousElementSibling);
  const [after, precedes] = until((n) => n.nextElementSibling);
  return [...before.reverse().filter((n) => !follows || !helps(n)), ...after.filter((n) => !precedes || helps(n))];
}

const RE_SEVERAL = /^(?=.{0,300}$)(?=.*\b(?:these|them|following|below|fields|boxes)\b)/is;
/** Whether the heading over a field says to leave it alone, or a line over it and those beside it: "Leave these blank". */
function trapHeaded(container: Element, heading: string): boolean {
  if (trapHeading(heading)) return true;
  for (let n = container.previousElementSibling; n; n = n.previousElementSibling) {
    const t = n.textContent ?? "";
    if (RE_SEVERAL.test(t) && trapHeading(t) && !n.querySelector(NATIVE)) return true;
  }
  return false;
}

/** Whether a control's name, or anything said of it on the page, marks it as a trap: its labels, hint and what is beside it. */
export function trapWorded(el: HTMLElement, container: Element, heading: string, said: string[]): boolean {
  if (trapNamed(el, container) || trapHeaded(container, heading)) return true;
  const label = labelElementFor(el);
  const texts = (n: Element) => [shortText(n), cssText(n), ...altTexts(n)];
  const own = [...said, el.getAttribute("placeholder"), el.getAttribute("title"), ...texts(container)];
  if (label) own.push(cssText(label), label.getAttribute("title"));
  // What stands beside it may say to leave it alone, but the name of a check there is another box's: "CAPTCHA".
  return own.some((t) => !!t && trapWords(t)) || beside(container).some((n) => texts(n).some(trapHeading));
}

// ---------- the control ----------

/** What stands in for a control hidden by its own style alone: around it, and holding no other control. */
function standIn(el: HTMLElement, hidden: Hidden, shows: (box: Element) => boolean): boolean {
  for (let p = parentOf(el), i = 0; p && i < 3 && !hidden(p); p = parentOf(p), i++) {
    if ([...p.querySelectorAll(NATIVE)].some((c) => c !== el && !el.contains(c))) return false;
    if (shows(p)) return true;
  }
  return false;
}

const ownWords = (n: Element) =>
  [...n.childNodes].some((t) => t.nodeType === Node.TEXT_NODE && !!t.textContent?.trim());
/** The elements holding an element's words, itself among them. */
const worded = (p: Element) => [p, ...p.querySelectorAll("*")].filter((n) => !/^(SCRIPT|STYLE)$/.test(n.tagName) && ownWords(n)); // prettier-ignore

/** Whether some of an element's words pass a test. So does one that has none: an icon, a star. */
const words = (el: Element, test: (n: Element) => boolean) => {
  const all = worded(el);
  return !all.length || all.some(test);
};

/** Not drawn at all, or where no one sees it, whatever screen readers are told. */
const unseen: Hidden = (n) => !rendered(n) || faint(n) || outOfSight(n);

/** Words in place and in a color of their own, as far as can be told. */
const legible = (n: Element) => !outOfSight(n) && !displaced(n) && camouflage(n) !== true;
/** Words people can read where they stand. */
const read = (n: Element) => !unseen(n) && legible(n);

/** A choice people can see and click: its own box, its label, or (with no label) the words drawn beside it. */
export function choiceSeen(m: HTMLElement, hidden: Hidden = outOfSight): boolean {
  if (isVisible(m) && !hidden(m)) return true;
  const label = m instanceof HTMLInputElement ? labelElementFor(m) : null;
  if (label) return labelShown(m) && !hidden(label);
  return standIn(m, hidden, (p) => worded(p).some((n) => !hidden(n)));
}

/** What holds a choice's words. */
const wordsOf = (m: HTMLElement) => (m instanceof HTMLInputElement && labelElementFor(m)) || m;

/** A group's choices less those hidden among shown ones ("I am a bot"): their box, or their words alone. */
export function choicesSeen(members: HTMLElement[]): HTMLElement[] {
  const shown = members.filter((m) => choiceSeen(m));
  const readable = shown.filter((m) => words(wordsOf(m), legible) && !trapChoice(textOf(wordsOf(m), "input")));
  // Choices drawn as stars or pictures may hide all their words.
  return readable.length ? readable : shown.length ? shown : members;
}

const SLIDES = '[class*="scroll" i],[class*="slide" i],[class*="swiper" i],[class*="carousel" i],.ps';

const NEXT = /\b(next|continue|start|begin|get started|ok|suivant|continuer|commencer)\b|[→›»]|slide|step/i;

/**
 * Whether people can bring into view what a box clips: once the dialog that locks the page closes, by a scroll bar of
 * the box's own, or by a carousel's Next or dots. The last two only for what the form insists on (`required`).
 */
function reachable(el: Element, clip: Element, required: boolean): boolean {
  if (clip === document.body || clip === document.documentElement) return openDialog();
  if (!required || clip === el) return false;
  if (clip.matches(SLIDES) || clip.querySelector(SLIDES)) return true;
  const near = parentOf(parentOf(clip) ?? clip) ?? clip;
  return deepQueryAll("button,[role=button],[role=tab],a", near).some(
    (b) =>
      !el.contains(b) && isVisible(b) && !concealed(b) && NEXT.test(`${b.textContent} ${b.getAttribute("aria-label")}`),
  );
}

const TYPED = /^(text|email|tel|url|number|textarea|contenteditable)$/;

/** A visible box no pointer or key reaches. */
const unusable = (el: HTMLElement) => el.tabIndex < 0 && getComputedStyle(el).pointerEvents === "none";
/** A line, with no room for a letter, or a box that takes none. */
const tooSmall = (el: HTMLElement) =>
  Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < 5 ||
  (el as HTMLInputElement).maxLength === 0;

/** Out of sight, or clipped by a bigger box for good. */
const hiddenFrom =
  (required: boolean): Hidden =>
  (n) => {
    const clip = outOfSight(n) ? n : concealer(n);
    return !!clip && !reachable(n, clip, required);
  };

/** A date part's format or value as drawn, in any language: "MM", "JJJJ", "08", "2025". Not its name ("Month"). */
const RE_DATE_PART = /^(\d{1,4}|(\p{L})\2{0,3})$/u;
/** Whether a hidden date box lies under its part, drawn for people to click and type through (Workday's). */
const partDrawn = (box: HTMLElement, hidden: Hidden) =>
  standIn(box, hidden, (p) => {
    const [r, over] = [box.getBoundingClientRect(), p.getBoundingClientRect()];
    const inside = r.left >= over.left && r.right <= over.right && r.top >= over.top && r.bottom <= over.bottom;
    return inside && worded(p).some((n) => RE_DATE_PART.test(textOf(n)) && read(n) && !hidden(n));
  });

/** Whether no one could see or use a control. */
function controlHidden({ el, members, sections, desc: { kind, required } }: Asked, forced: boolean): boolean {
  const hidden = hiddenFrom(required && !forced);
  if (members?.length) return !members.some((m) => choiceSeen(m, hidden));
  const typed = TYPED.test(kind);
  const out = (typed && tooSmall(el)) || hidden(el);
  if (!out && !unusable(el)) return false;
  if (out && (forced || typed)) return true;
  if (kind === "checkbox") return !choiceSeen(el, hidden);
  if (sections) return !sections.every((s) => partDrawn(s, hidden));
  // A custom widget's own native control: select2 keeps its <select> at 1 px beside the list it draws.
  return !standIn(el, hidden, (p) =>
    [...p.querySelectorAll(WIDGET)].some((w) => w !== el && !w.contains(el) && isVisible(w) && !hidden(w)),
  );
}

const RE_OPENS_UPLOAD =
  /\b(upload|attach|browse|choose|select|add|import|drop|resume|résumé|cv|cover letter|transcript|files?|documents?|téléverser|joindre|ajouter)\b/i;
/** A button or label for choosing a file: by its words, an icon's name for screen readers, or the upload's own (`asked`). */
function opensUpload(b: Element, asked: string): boolean {
  const named = RE_OPENS_UPLOAD.test(`${b.textContent} ${b.getAttribute("aria-label") ?? ""}`);
  return (named || (!!asked && normalize(b.textContent ?? "") === asked)) && !unseen(b) && words(b, legible);
}

/**
 * Uploads hide their input, or all around it, behind a button elsewhere (Jobvite's menu, Breezy's empty wrapper). A
 * trap's question is laid out like any other, but where no one sees it.
 */
function uploadHidden({ el, container, desc }: Asked): Trap | Doubt | null {
  const hidden = hiddenFrom(desc.required);
  const seen = (n: Element) => read(n) && !hidden(n);
  const asks = labelElementFor(el) ?? container;
  const asked = normalize(desc.label);
  const about = (t: string) => RE_OPENS_UPLOAD.test(t) || (!!normalize(t) && asked.includes(normalize(t)));
  if (
    worded(asks).some(seen) ||
    worded(container).some((n) => about(textOf(n)) && seen(n)) ||
    (isVisible(el) && !outOfSight(el))
  )
    return null;
  if ([...container.querySelectorAll(PRESSED)].some((b) => opensUpload(b, asked))) return null;
  const r = asks.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && asks.textContent?.trim() ? TRAP.hidden : "upload";
}

// ---------- its question ----------

/** The elements whose text asks the question, as far as the page shows any. */
function askers(h: Asked): Element[] {
  const asked = normalize(h.desc.label);
  // A long question's label is cut short, at either end and mid-word.
  const core = asked.length > 200 ? asked.slice(20, -20) : null;
  const says = (t: string) => asked.includes(t) || (!!core && t.includes(core));
  const el = h.searchInput ?? h.el;
  const own = (h.members ?? []).map((m) => labelElementFor(m)).filter((l) => !!l);
  const out = new Set<Element>();
  for (const root of new Set([h.container, labelElementFor(el), h.members && legendOf(h.container)])) {
    if (!root) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      const t = normalize(n.textContent ?? "");
      if (!p || t.length < 3 || !says(t) || out.has(p)) continue;
      if (p.closest("option,select,textarea,script,style") || (h.members && own.some((l) => l.contains(p)))) continue;
      out.add(p);
    }
  }
  return [...out];
}

const RE_NO_CUE = /^\W*((type|enter|write|select|choose|your answer|please)\b.{0,20})?$/i;

/** What a box itself says it is for: a placeholder people can read, or its question as a list's blank choice ("State"). */
function cue({ el, searchInput, desc }: Asked): string {
  const box = searchInput ?? el;
  if (box instanceof HTMLSelectElement) {
    const [asked, first] = [normalize(desc.label), normalize(box.options[0]?.text ?? "")];
    const blank = box.value ? "" : normalize(box.selectedOptions[0]?.text ?? "");
    if (camouflage(box)) return "";
    if (blank && asked.includes(blank)) return blank;
    // Taleo's "Year" has a value (-1), and heads the list once answered: then the question must be that word alone, or
    // as the review tells two apart, "Start Date (year)".
    return first && (asked === first || normalize(/\(([^()]+)\)\s*$/.exec(desc.label)?.[1] ?? "") === first)
      ? first
      : "";
  }
  if (!desc.placeholder) return "";
  return box.hasAttribute("placeholder") && camouflage(box, undefined, "::placeholder") === true
    ? ""
    : desc.placeholder;
}

/** Whether anything drawn beside a control could say what it is for: words other than its choices' or a button's, or an icon. */
function besideIt({ el, members, container }: Asked): boolean {
  const own = [el, ...(members ?? []), ...(members ?? []).map((m) => labelElementFor(m))];
  const PICTURE = "svg,img";
  const drawn = [container, ...beside(container)].flatMap((n) => [
    ...worded(n),
    ...n.querySelectorAll(PICTURE),
    ...(n.matches(PICTURE) ? [n] : []),
  ]);
  return drawn.some((n) => !own.some((o) => o?.contains(n)) && !n.closest("option,button,a,[role=button]") && read(n));
}

function questionSeen(h: Asked, layout?: Layout): Verdict {
  let by = askers(h);
  // With no question above them, the choices' own words ask it. Not where a picture may.
  if (!by.length && h.members && !h.container.querySelector("svg,img"))
    by = h.members.flatMap((m) => worded(wordsOf(m))).filter((n) => !outOfSight(n));
  if (!by.length) return null;
  const drawn: (true | "picture" | "page" | "mask" | "away")[] = [];
  for (const n of by) {
    const lost = camouflage(n) || (unseen(n) || displaced(n) ? "away" : layout?.covers(n, [h.el], textBox(n)) || false);
    if (!lost) return "seen";
    drawn.push(lost);
  }
  if (!RE_NO_CUE.test(cue(h))) return null;
  for (const doubt of ["picture", "page", "mask"] as const) if (drawn.includes(doubt)) return doubt;
  if (!drawn.includes("away")) return TRAP.question;
  // A label for screen readers alone is ordinary. A blank box with nothing else to say what it is for is no question,
  // unless the form insists on it.
  return h.desc.required || besideIt(h) ? null : "unasked";
}

// ---------- verdicts ----------

/** `forced`: found by the review, so it must be something people see. `layout`: also look for what lies over it. */
function judge(h: Asked, forced = false, layout?: Layout): Verdict {
  if (h.desc.kind === "file") {
    const upload = uploadHidden(h);
    if (upload || !isVisible(h.el)) return upload;
  } else if (controlHidden(h, forced)) return TRAP.hidden;
  const question = questionSeen(h, layout);
  if (question !== "seen" && question !== null) return question;
  if (composedClosest(h.el, (n) => n.hasAttribute("inert"))) return "inert";
  // Under a sheet, with its question or alone. A widget is drawn over its own native control, below its question.
  if (question === "seen") return TYPED.test(h.desc.kind) && layout?.blanked(h.el, askers(h)) ? TRAP.hidden : question;
  if (outOfSight(h.el)) return null; // what is drawn in its place, which people see, lies over it
  const over = layout?.covers(h.el, askers(h));
  return over === "mask" ? "mask" : over ? TRAP.hidden : null;
}

/** Whether a control, or all of its question, has been hidden since the scan read it (or covered, by `layout`). */
export function hiddenSince(h: Asked, layout?: Layout): boolean {
  const verdict = judge(h, false, layout);
  return verdict === TRAP.hidden || verdict === TRAP.question;
}

/** Whether a box on a sign-in or account page is one people see: its scan is its own, not the form's. */
export function seenBox(el: HTMLInputElement, layout?: Layout): boolean {
  const choice = el.type === "checkbox" || el.type === "radio";
  if (choice ? !(isVisible(el) || labelShown(el)) : !isVisible(el)) return false;
  const label = controlLabel(el);
  const container = labelElementFor(el) ?? el.parentElement ?? el;
  if (trapNamed(el) || trapWords(label)) return false;
  const desc = {
    kind: choice ? "checkbox" : "text",
    label,
    required: el.required,
    placeholder: el.placeholder,
  } as const;
  return !hiddenSince({ el, container, desc }, layout);
}

/** The verdicts on a form's fields, some only once the others are known: what most of a form looks like is its design. */
export class TrapCheck<H extends Asked> {
  private readonly doubts: [H, Doubt][] = [];
  private seen = 0;

  constructor(private readonly layout: Layout) {}

  /** Why a field is a trap, as far as it alone tells. */
  check(h: H, forced: boolean): Trap | null {
    const verdict = judge(h, forced, this.layout);
    if (verdict === "seen") this.seen++;
    if (verdict === null || verdict === "seen") return null;
    if (verdict === TRAP.hidden || verdict === TRAP.question) return verdict;
    this.doubts.push([h, verdict as Doubt]);
    return null;
  }

  /** The doubtful ones among `fields` (what the scan kept) that are traps, the whole form read. */
  settle(fields: H[]): [H, Trap][] {
    return this.doubts
      .filter(([h, doubt]) => fields.includes(h) && this.isTrap(h, doubt, fields))
      .map(([h, doubt]) => [h, /picture|page|unasked/.test(doubt) ? TRAP.question : TRAP.hidden]);
  }

  private isTrap(h: H, doubt: Doubt, fields: H[]): boolean {
    const few = this.doubts.filter(([, d]) => d === doubt).length <= this.seen;
    // Where the bare page shows other questions, it isn't what these are read on.
    if (doubt === "page") return this.seen > 0;
    // All behind an open dialog is out of use while it is open.
    if (doubt === "inert") return few || (this.seen > 0 && !openDialog());
    if (doubt === "upload") return !this.uploadButton(h, fields);
    return few;
  }

  /** A button for an upload hidden whole: one that isn't another upload's own. */
  private uploadButton(h: H, fields: H[]): boolean {
    const uncertain = this.doubts.map(([h]) => h);
    const others = fields.filter((f) => f.desc.kind === "file" && !uncertain.includes(f)).map((f) => f.container);
    return deepQueryAll(PRESSED).some(
      (b) => opensUpload(b, normalize(h.desc.label)) && !others.some((c) => c.contains(b)),
    );
  }
}

const openDialog = () => deepQueryAll("dialog[open],[aria-modal=true],[role=dialog]").some(isVisible);

// ---------- buttons ----------

/**
 * A control only a bot would reach: positioned or sized out of sight, or kept from keyboard and screen reader alike
 * (tabindex -1 inside aria-hidden).
 */
export function controlUnseen(el: HTMLElement): boolean {
  if (el.getAttribute("tabindex") === "-1" && el.closest('[aria-hidden="true"]')) return true;
  return concealed(el) || outOfSight(el);
}

const inked = (n: Element) => camouflage(n) !== true;

/** A button people could see, read and press, and not worded for bots. */
export const pressableByPeople = (el: HTMLElement, label: string): boolean =>
  isVisible(el) && !controlUnseen(el) && words(el, inked) && !trapControl(label);

/** Of controls that look alike, the ones people see: a decoy hides beside the real one. All, when none stands out. */
export function preferSeen(els: HTMLElement[]): HTMLElement[] {
  if (els.length < 2) return els;
  const page = pageLayout();
  const seen = els.filter(
    (el) =>
      !controlUnseen(el) &&
      words(el, legible) && // an image may stand for a lone button's words, not for one of two alike
      !composedClosest(el, (n) => n.hasAttribute("inert")) &&
      page.covers(el, []) !== true,
  );
  return seen.length ? seen : els;
}
