// Repeatable sections (Workday "Work Experience" → Add / Add Another): open as many entries as the profile has,
// before the scan, so their fields get filled. A section the profile has nothing for is never added to. Entries that
// open as an editor with its own Save (SmartRecruiters) are saved once filled; nothing else is ever saved.
import { computeAccessibleName } from "dom-accessibility-api";
import { RE_FORBIDDEN_CLICK } from "../../shared/constants";
import { collapse } from "../../shared/normalize";
import type { EntryCounts } from "../../shared/types";
import { shownText } from "../scan/labels";
import { composedContains, deepQueryAll, parentOf, shadowOf } from "../scan/traverse";
import { pressableByPeople } from "../scan/traps";
import { concealed, FAINT, isVisible } from "../scan/visibility";
import { throttled } from "../yolo/frame";
import { dispatching, holdScroll, isForbiddenClick, setNativeValue, sleep, waitFor } from "./events";
import { unlockAgreements } from "./notices";

type Kind = keyof EntryCounts;
/** Past jobs; not those at the employer itself ("Work Experience with Central Perk"), beside "Previous Employment". */
export const RE_EXPERIENCE =
  /^(?!.*(volunteer|\b(with|at) (?!(previous|past|other|your)\b))).*(experience|employment|work history)/i;
const KINDS: [Kind, RegExp][] = [
  ["certifications", /certific|licen[cs]e/i],
  ["languages", /^(add )?(spoken )?languages?\b/i],
  ["education", /education|academic|schools?\b|degrees?\b/i],
  ["experience", RE_EXPERIENCE],
  ["projects", /^(add )?projects?\b/i],
  ["websites", /websites?|\blinks?\b|portfolio/i],
];
const HEADINGS = "h1,h2,h3,h4,h5,h6,[role=heading]";
const RE_ADD = /^\+?\s*add\b/i;
/** An Add button that names nothing ("Add", "Add Another"): its section heading says what it adds. */
const RE_BARE_ADD = /^\+?\s*add( another| more| new)?( entry| item)?$/i;
/** An entry editor's own Save. "Save and continue" / "Save & Next" move the application on and never match. */
const RE_SAVE = /^save$/i;
/** One naming its entry, in a form of that entry's own: Dayforce's "Update", "Update Employment History record 2 of 4". */
const RE_RECORD_SAVE = /^(save|update)\b.*\brecord \d+ of \d+$/i;
const savesRecord = (b: Element) => RE_RECORD_SAVE.test(b.getAttribute("aria-label") ?? "");
const BUTTONS = "button,[role=button]";

/** Rendered text: SmartRecruiters' buttons and headings show theirs through <slot>s. Icon-font glyphs (Private Use
 * Area: SuccessFactors' U+E1F6 before "Add") are no text. */
const textOf = (el: Element) =>
  collapse(shownText(el).replace(/\p{Co}/gu, "")) || collapse(el.getAttribute("aria-label") ?? "");

const RE_CANCEL = /^cancel$/i;
/**
 * An entry editor's Save worded as the button that opened it, right beside the editor's own Cancel: Oracle's "Cancel ·
 * Add Experience". Unsaved, the jobs and degrees typed there were dropped.
 */
const addsEntry = (b: Element) =>
  RE_ADD.test(textOf(b)) &&
  !!kindOf(textOf(b)) &&
  [...(b.parentElement?.children ?? [])].some((x) => x.matches(BUTTONS) && RE_CANCEL.test(textOf(x))) &&
  // The opener is there still, if hidden: not one that stands beside a page's Cancel itself.
  deepQueryAll(BUTTONS).some((x) => x !== b && collapse(x.textContent ?? "") === collapse(b.textContent ?? ""));

/** An entry editor's Save by any name: Workable's is a bare "Update" beside its Cancel, and unsaved, Submit did nothing. */
const isSave = (b: Element) =>
  RE_SAVE.test(textOf(b)) ||
  savesRecord(b) ||
  addsEntry(b) ||
  (/^update$/i.test(textOf(b)) &&
    deepQueryAll(BUTTONS, b.parentElement?.parentElement ?? b).some((x) => RE_CANCEL.test(textOf(x))));

/** Elements in document order, through shadow roots (SmartRecruiters' sections live in them). */
function* deepElements(root: ParentNode): Generator<Element> {
  for (const el of root.children) {
    yield el;
    const sr = shadowOf(el);
    if (sr) yield* deepElements(sr);
    yield* deepElements(el);
  }
}

interface Adder {
  kind: Kind;
  button: HTMLElement;
  section: Element;
  count: number;
}

const kindOf = (text: string) => KINDS.find(([, re]) => re.test(text))?.[0];

/** Workday's Add buttons sit in no <form> and default to type=submit, which submits nothing: only the text guard
 * of isForbiddenClick applies to such a button. */
const clickable = (el: HTMLElement, label: string) =>
  el instanceof HTMLButtonElement && !el.form
    ? !RE_FORBIDDEN_CLICK.test(`${label} ${el.getAttribute("aria-label") ?? ""}`)
    : !isForbiddenClick(el);

/**
 * Entries already there: numbered entry headings ("Education 2"), saved entries' Delete buttons plus open editors'
 * Save buttons, or an always-open first entry.
 */
function entryCount(section: Element): number {
  // "Education 2", or the number first: SuccessFactors' "1. Language Skills" (each resumed run added another row).
  const numbered = deepQueryAll(HEADINGS, section).filter((h) => /\s\d+$|^\d+[.)]\s/.test(textOf(h))).length;
  // Its Delete is a link (UI5's ui5-link) as often as a button, or an icon named by aria-labelledby (SuccessFactors'
  // "Delete English": each pass counted one open row and added another).
  const controls = deepQueryAll(`${BUTTONS},a,[role=link],[ui5-link]`, section);
  const buttons = controls.map((b) => textOf(b) || computeAccessibleName(b));
  // SmartRecruiters names the entry: "Delete experience Software Engineer Intern Acme Labs".
  const entries = buttons.filter(
    (t, i) => /^(delete|remove)\b/i.test(t) || RE_SAVE.test(t) || isSave(controls[i]),
  ).length;
  const open = deepQueryAll("input:not([type=hidden]),textarea,select", section).length ? 1 : 0;
  return Math.max(numbered, entries, open);
}

/** Entries can render beside the heading's own wrapper (SmartRecruiters): the section runs to the next such heading. */
function widen(section: Element, head: Element): Element {
  const same = head.matches("[role=heading]") ? "[role=heading]" : head.tagName;
  for (let p = parentOf(section); p && p !== document.body; p = parentOf(p)) {
    if (deepQueryAll(same, p).some((h) => h !== head && !composedContains(section, h))) break;
    section = p;
  }
  return section;
}

/** Would submit a form: an entry Save never does, the application's own button may. Oracle's saves have no type, though
 * the whole application is one form: their click alone saves (saveEntries holds the form back). */
const submitsForm = (b: Element) =>
  b instanceof HTMLButtonElement && b.type === "submit" && !!b.form && !savesRecord(b) && !addsEntry(b);

const saveButtons = () =>
  deepQueryAll(`${BUTTONS},a`).filter((b) => isSave(b) && !submitsForm(b) && pressableByPeople(b, textOf(b)));

const TIMELINE = ".timeline-container";
/** Entries on Oracle's timeline, which holds the fields of none and draws their Remove only while pointed at. */
const onTimeline = (timeline: Element, kind: Kind) =>
  deepQueryAll(`[class*="timeline-item--${kind}"]`, timeline).length;

/** Oracle empties its timeline to draw it again, up to 0.6 s, once each entry is checked: counted then, it had none. */
async function timelineDrawn() {
  let last: string | undefined;
  let since = 0;
  await waitFor(() => {
    const now = deepQueryAll(TIMELINE)
      .map((t) => t.textContent)
      .join();
    if (now !== last) [last, since] = [now, Date.now()];
    return Date.now() - since >= 1000;
  }, 5000);
}

/** Kinds whose entry we saved but the page didn't show, by the page's address: another would be the same one again. */
const unshown = new Set<string>();
const unshownKey = (kind: Kind) => `${kind}|${location.pathname}`;

/** The first visible Add button per kind, named by its own text or the nearest heading before it. */
function findAdders(): Adder[] {
  const out: Adder[] = [];
  let heading: Element | null = null;
  for (const el of deepElements(document.body)) {
    if (el.matches(HEADINGS)) {
      heading = el;
      continue;
    }
    if (!(el instanceof HTMLElement) || !el.matches(`${BUTTONS},a`)) continue;
    const label = textOf(el);
    if (!RE_ADD.test(label) || label.length > 40) continue;
    const head = heading;
    heading = null; // a heading names only the first Add button after it
    const headed = RE_BARE_ADD.test(label) ? head && kindOf(textOf(head)) : kindOf(label);
    // Named for screen readers alone, two under one "Profile" heading (Workable's "+ Add", aria-label "Add Education").
    const name = headed ? "" : collapse(el.getAttribute("aria-label") ?? "");
    const kind = headed || (RE_ADD.test(name) && kindOf(name));
    if (!kind || out.some((a) => a.kind === kind) || !clickable(el, label) || !pressableByPeople(el, label)) continue;
    if (unshown.has(unshownKey(kind)) || addsEntry(el)) continue;
    let section: Element | null = parentOf((headed && head) || el);
    while (section && !composedContains(section, el)) section = parentOf(section);
    section ??= document.body;
    if (headed && head) section = widen(section, head);
    // Its entries sit beside its own wrapper: up to where another Add is.
    const others = (box: Element) => deepQueryAll(BUTTONS, box).some((b) => b !== el && RE_ADD.test(textOf(b)));
    if (!headed)
      for (let p = parentOf(section); p && p !== document.body && !others(p) && !p.matches("form"); p = parentOf(p))
        section = p;
    const timeline = el.closest(TIMELINE);
    out.push(
      timeline
        ? { kind, button: el, section: timeline, count: onTimeline(timeline, kind) }
        : { kind, button: el, section, count: entryCount(section) },
    );
  }
  return out;
}

/** What a collapsed section hides that the scan or findAdders needs: fields, or its Add button. */
const CONTROLS = `input:not([type=hidden]),textarea,select,[role=combobox],${BUTTONS}`;

/** The outermost box around a control that a page draws clear or hidden where it stands, its scroll to it awaited. */
function fadedBox(control: Element): Element | null {
  let faded: Element | null = null;
  for (let n = parentOf(control); n && n !== document.body; n = parentOf(n)) {
    const cs = getComputedStyle(n);
    // A menu, a dialog or a honeypot, laid over the page or beside it: scrolling shows none.
    if (/absolute|fixed/.test(cs.position)) return null;
    if (Number(cs.opacity || 1) <= FAINT || cs.visibility === "hidden") faded = n;
  }
  return faded;
}

/**
 * Scrolls to the forms a page fades in only once they are scrolled to, as whoever fills them does, and back
 * (Liberty Delight's "revealable" section, Heihachi's Elementor form): clear until then, all their questions were
 * taken for hidden ones. A page whose first two such boxes stay as they are shows none this way.
 */
export async function revealOnScroll(signal?: AbortSignal): Promise<void> {
  await unlockAgreements();
  const typed = deepQueryAll("input:not([type=hidden]),select,textarea").filter((c) => c.getClientRects().length);
  const boxes = new Set(typed.filter((c) => !isVisible(c)).flatMap((c) => fadedBox(c) ?? []));
  if (!boxes.size) return;
  const from = { left: scrollX, top: scrollY, behavior: "instant" } as const;
  let misses = 0;
  for (const box of boxes) {
    if (signal?.aborted || misses > 1) break;
    box.scrollIntoView({ block: "center", behavior: "instant" });
    if (throttled()) dispatchEvent(new Event("scroll")); // nothing is drawn there, so the browser sends none
    // Then drawn in full: a question half faded in is hard to tell from its background.
    if (await waitFor(() => isVisible(box), 3000))
      await waitFor(() => Number(getComputedStyle(box).opacity) > 0.9, 3000);
    else misses++;
  }
  scrollTo(from);
}

/**
 * Opens collapsed sections that hide form controls (SuccessFactors shows only its first section; the rest, Add buttons
 * included, are display:none), so the scan and findAdders see them. The ARIA accordion pattern: an aria-expanded
 * toggle in the section's heading. Sections holding no controls (a job description's FAQ) stay as they are.
 */
export async function expandSections(signal: AbortSignal): Promise<void> {
  const toggles = deepQueryAll(`[aria-expanded="false"]`).filter((t) => {
    const head = t.closest(HEADINGS);
    const section = head && parentOf(head);
    return (
      !!section &&
      t.matches(BUTTONS) &&
      !t.hasAttribute("aria-haspopup") &&
      !isForbiddenClick(t) &&
      pressableByPeople(t, textOf(t)) &&
      // Clipped shut (height 0) too: the scan skips an optional text box no one could see, as it would a honeypot.
      deepQueryAll(CONTROLS, section).some((c) => !composedContains(head, c) && (!isVisible(c) || concealed(c)))
    );
  });
  if (!toggles.length) return;
  // Pages may scroll to the section they open.
  await holdScroll(async () => {
    // One at a time: a page may re-render its sections on each toggle.
    for (const t of toggles) {
      if (signal.aborted) break;
      dispatching(() => t.click());
      await waitFor(() => !t.isConnected || t.getAttribute("aria-expanded") === "true", 2000);
    }
  });
}

/** The entry each editor our Add opened is for, by its Save button: its place, `n`, where the form doesn't show it, and
 * how many were there, `count`. */
const opened = new Map<HTMLElement, { kind: Kind; n?: number; count: number }>();
/** Kinds whose Add went away while another's editor was open (Oracle's), to be added once that one is saved. */
const waiting = new Set<Kind>();

/**
 * The work or education entry a field of such an editor belongs to, when the ones before it are saved and gone from the
 * form: alone there, it reads as the first (Workable got the same job twice).
 */
export function editorEntry(field: Element): { kind: EntryKind; n: number } | null {
  for (const [save, { kind, n }] of opened) {
    if (!n || !save.isConnected || (kind !== "experience" && kind !== "education")) continue;
    let box = parentOf(save);
    while (box && !deepQueryAll(FIELDS, box).length) box = parentOf(box);
    if (box && composedContains(box, field)) return { kind, n };
  }
  return null;
}

/** Whether a section whose entry was just saved, or that waited for one to be, still holds fewer than the profile. */
export const moreEntries = (want: EntryCounts, saved: Set<Kind>): boolean =>
  findAdders().some((a) => (saved.has(a.kind) || (saved.size > 0 && waiting.has(a.kind))) && a.count < want[a.kind]);

/**
 * An Add button of Oracle's timeline, ours alone: the AI review pressed it for a job it missed there, and the entry that
 * opened, not known as that job's, got the first one again.
 */
export const addsToTimeline = (el: Element): boolean => RE_ADD.test(textOf(el)) && !!el.closest(TIMELINE);

/**
 * Clicks Add until each section holds as many entries as the profile; resolves once they are on the page, with the
 * Save buttons of the entry editors those clicks opened (for saveEntries).
 */
export async function addEntries(want: EntryCounts, signal: AbortSignal): Promise<HTMLElement[]> {
  waiting.clear();
  if (!Object.values(want).some(Boolean)) return [];
  const missing = () => findAdders().filter((a) => a.count < want[a.kind]);
  let adders = missing();
  if (adders.some((a) => a.section.matches(TIMELINE))) {
    await timelineDrawn();
    adders = missing();
  }
  if (!adders.length) return [];
  const before = new Set(saveButtons());
  // Pages may focus or scroll to the new entry.
  await holdScroll(async () => {
    // One click at a time: SmartRecruiters opens each entry as an editor outside the Add button's section, so only a
    // new Save button shows which click it answers.
    for (const kind of adders.map((a) => a.kind)) {
      let adder = adders.find((a) => a.kind === kind);
      if (!adder) waiting.add(kind);
      // On a timeline the first too: one "Work and Education" heading stands over both kinds.
      const saved =
        !!adder && (adder.count > 0 || adder.section.matches(TIMELINE)) && !deepQueryAll(FIELDS, adder.section).length;
      for (let have = adder?.count ?? 0; adder && have < want[kind] && !signal.aborted; have++) {
        const { button, section, count } = adder;
        const editors = saveButtons();
        dispatching(() => button.click());
        const grew = await waitFor(
          () => !section.isConnected || entryCount(section) > count || saveButtons().length > editors.length,
          3000,
        );
        for (const b of saveButtons())
          if (!editors.includes(b)) opened.set(b, { kind, count, ...(saved ? { n: have + 1 } : {}) });
        // A click that added nothing countable (opened a dialog, unknown markup) is never repeated.
        if (!grew) break;
        // Workday re-renders its sections: Add becomes "Add Another".
        adders = findAdders();
        adder = adders.find((a) => a.kind === kind);
      }
    }
  });
  return saveButtons().filter((b) => !before.has(b));
}

/**
 * Save buttons of entry editors the page opened by itself (HiBob's empty Education and Experience): each beside its own
 * Cancel, in a box with fields `ours` filled, before any Add, submit or navigation button. Unsaved, the site refused
 * the application.
 */
export function filledEditors(ours: (box: Element) => boolean): HTMLElement[] {
  return saveButtons().filter((save) => {
    for (let box = parentOf(save); box && box !== document.body; box = parentOf(box)) {
      // Links there too when its Save is one (Taleo's attachment editor).
      const others = deepQueryAll(save.matches("a") ? `${BUTTONS},a` : BUTTONS, box).filter(
        (b) => b !== save && isVisible(b),
      );
      // Oracle's Cancel is as typeless as its save.
      const cancels = (b: Element) => addsEntry(save) && RE_CANCEL.test(textOf(b));
      if (others.some((b) => isSave(b) || RE_ADD.test(textOf(b)) || (isForbiddenClick(b) && !cancels(b)))) return false;
      if (others.some((b) => RE_CANCEL.test(textOf(b))) && ours(box)) return true;
    }
    return false;
  });
}

/**
 * Opens the entries the site marks invalid in their summary tiles, so their missing fields get filled: Oracle's
 * imported education ("Fields to fix: 1", its Degree unset) blocked the application until edited. Only a tile with no
 * controls of its own and an "Edit" button; resolves with the Save buttons of the editors that opened (for saveEntries).
 */
export async function editInvalidEntries(signal: AbortSignal): Promise<HTMLElement[]> {
  const saves = saveButtons();
  // Not one being edited already: its editor's Save is inside.
  const tiles = deepQueryAll('[class*="invalid" i],[aria-invalid="true"],[data-profile-item-invalid="true"]').filter(
    (t) =>
      !t.matches("input,select,textarea,button") &&
      !t.querySelector("input,select,textarea") &&
      !saves.some((s) => t.contains(s)) &&
      isVisible(t),
  );
  const edits = [
    ...new Set(tiles.flatMap((t) => deepQueryAll(BUTTONS, t).filter((b) => /^edit$/i.test(textOf(b)) && isVisible(b)))),
  ].slice(0, 10);
  if (!edits.length) return [];
  const before = new Set(saveButtons());
  await holdScroll(async () => {
    for (const b of edits) {
      if (signal.aborted || !b.isConnected) break;
      const editors = saveButtons().length;
      dispatching(() => b.click());
      await waitFor(() => saveButtons().length > editors, 3000);
    }
  });
  return saveButtons().filter((b) => !before.has(b));
}

// ---------- résumé entries a site's parser wrote (YOLO) ----------
export type EntryKind = "experience" | "education";
export interface Entry {
  kind: EntryKind;
  /** The number its Delete names it by (iCIMS: "Delete Experience (2)"), else its place among its kind's, from 1. */
  n: number;
  box: Element;
  remove: HTMLElement;
}

const RE_REMOVE = /^(delete|remove)\b/i;
/** A file's own Remove (iCIMS's "Delete File"), not an entry's. */
const RE_FILE_WORD = /\b(files?|resumes?|résumés?|cvs?|attachments?|documents?|photos?)\b/i;
const RE_SCHOOL_WORD = /\b(schools?|institution|university|college|degree|major|field of study|specialization)\b/i;
/** What only the candidate's own details ask. */
const RE_OWN_NAME = /^((legal|your) )?(first|last|given|family) name\b|^prénom\b/i;
const RE_JOB_WORD = /\b(company|employer|job title|position)\b/i;
const FIELDS = "input:not([type=hidden]),textarea,select";
/** What takes an entry out, naming it: Dayforce's "Delete …", or for one not saved yet its Cancel. */
const RE_RECORD_REMOVE = /^(?:delete|cancel) (.*)\brecord (\d+) of \d+( changes)?$/i;
const recordOf = (b: Element) => RE_RECORD_REMOVE.exec(collapse(b.getAttribute("aria-label") ?? ""));
/** A complete one it shows as text to edit or delete, with no fields to fill. */
const isTile = (e: Entry) => !!recordOf(e.remove) && !deepQueryAll(FIELDS, e.box).length;
/** Tiles on the page before our first pass, by their text: not our upload's doing. */
let firstTiles: Set<string> | undefined;
/** The first values (title and employer, degree and school) of each entry we saved. */
const savedRecords: string[][] = [];

const RE_ENTRY_TEXT =
  /^((job|role|work|position) )?(description|summary|duties|responsibilities|achievements|accomplishments)( (and|&) (description|duties|responsibilities|achievements|accomplishments))?$/i;

/** What a past job or degree was about: a box so named, asked beside its employer, title or school. No essay question. */
export function describesEntry(field: Element, label: string): boolean {
  if (!RE_ENTRY_TEXT.test(label)) return false;
  for (let box = parentOf(field), i = 0; box && box !== document.body && i < 12; box = parentOf(box), i++) {
    const fields = deepQueryAll(FIELDS, box);
    if (fields.length > 15) return false;
    const names = fields.map((f) => `${computeAccessibleName(f)} ${f.getAttribute("placeholder") ?? ""}`).join(" ");
    if (RE_JOB_WORD.test(names) || RE_SCHOOL_WORD.test(names)) return true;
  }
  return false;
}

/**
 * Named by its Delete (iCIMS: "Delete Experience (2)"), else by what its
 * fields ask: labels and placeholders (Breezy names its boxes only by placeholders), then its text. School words first:
 * Breezy's education dates carry the placeholder "Company".
 */
function entryKind(box: Element, remove: HTMLElement): EntryKind | null {
  const named = /^(?:delete|remove) (experience|education)\b/i.exec(textOf(remove))?.[1];
  if (named) return named.toLowerCase() as EntryKind;
  const kind = kindOf(recordOf(remove)?.[1] ?? "");
  if (kind) return kind === "education" || kind === "experience" ? kind : null;
  const fields = deepQueryAll(FIELDS, box);
  if (fields.some((f) => (f as HTMLInputElement).type === "file")) return null;
  const labels = [
    ...deepQueryAll("label", box).map(textOf),
    ...fields.map((f) => `${f.getAttribute("placeholder") ?? ""} ${f.getAttribute("aria-label") ?? ""}`),
  ];
  // The whole form, around an uploaded résumé's lone Remove: Paylocity's and Pinpoint's every question was read as the
  // first job's, so the candidate's own postal code "wasn't in the profile".
  if (labels.some((l) => RE_OWN_NAME.test(l.trim()))) return null;
  const asked = labels.join(" ");
  for (const t of [asked, textOf(box)]) {
    if (RE_SCHOOL_WORD.test(t)) return "education";
    if (RE_JOB_WORD.test(t)) return "experience";
  }
  return null;
}

/**
 * Work and education entries that each have their own Delete or Remove (Breezy, Avature, iCIMS), in page order. An
 * entry is the widest box around its Delete that holds no other Delete, nor, once it holds fields, an Add button
 * (iCIMS keeps an "Add more (Experience)" just outside each entry).
 */
export function resumeEntries(): Entry[] {
  const removes: HTMLElement[] = [];
  const adds: HTMLElement[] = [];
  for (const el of deepElements(document.body)) {
    if (!(el instanceof HTMLElement) || !el.matches(`${BUTTONS},a`)) continue;
    const t = textOf(el);
    if (RE_ADD.test(t)) adds.push(el);
    else if ((recordOf(el) || (RE_REMOVE.test(t) && !RE_FILE_WORD.test(t))) && isVisible(el)) removes.push(el);
  }
  const count = { experience: 0, education: 0 };
  return removes.flatMap((remove) => {
    let box: Element = remove;
    for (let p = parentOf(box); p && p !== document.body; p = parentOf(p)) {
      if (removes.some((r) => r !== remove && composedContains(p, r))) break;
      if ((recordOf(remove) || deepQueryAll(FIELDS, box).length) && adds.some((a) => composedContains(p, a))) break;
      box = p;
    }
    const kind = entryKind(box, remove);
    if (!kind) return [];
    count[kind]++;
    const named =
      /^(?:delete|remove) (?:experience|education) \((\d+)\)$/i.exec(textOf(remove))?.[1] ?? recordOf(remove)?.[2];
    return [{ kind, n: named ? Number(named) : count[kind], box, remove }];
  });
}

/**
 * Dayforce's Cancel only puts back what its résumé parser left, and only a saved entry has a Delete: an unfinished one we
 * are about to delete is completed with its own text and saved, a tile for the next round.
 */
async function saveToDelete(e: Entry): Promise<boolean> {
  const save = recordOf(e.remove) && deepQueryAll(BUTTONS, e.box).find((b) => savesRecord(b) && isVisible(b));
  if (!save) return false;
  const inputs = deepQueryAll("input", e.box) as HTMLInputElement[];
  const texts = inputs.filter((i) => i.type === "text" && isVisible(i));
  const text = texts.find((i) => i.value)?.value ?? "-";
  for (const i of texts) if (!i.value) setNativeValue(i, text);
  // In order: its project ended before it began, and the page wants an end after the start.
  inputs.filter((i) => i.type === "date").forEach((i, k) => setNativeValue(i, `${2020 + k}-01-01`));
  dispatching(() => save.click());
  return !!(await waitFor(() => !save.isConnected || !isVisible(save), 5000));
}

const openDialogs = () => deepQueryAll("dialog[open],[role=dialog],[role=alertdialog]").filter(isVisible);

/**
 * YOLO: deletes the entries a site's résumé parser added past the profile's (Breezy listed 7 jobs for 2, projects
 * among them), latest first. Entries `ours` holds (filled by us) stay. Those it saved as tiles all go, in whatever order
 * it listed them (Dayforce's projects came before the jobs): addEntries opens ours instead. Dayforce also puts its
 * entries in the boxes we filled, so there every open one past the profile's goes: we never add those.
 */
export async function trimEntries(
  want: EntryCounts,
  ours: (box: Element) => boolean,
  signal: AbortSignal,
): Promise<void> {
  firstTiles ??= new Set(resumeEntries().flatMap((e) => (isTile(e) ? [textOf(e.box)] : [])));
  const parsed = (text: string) =>
    !firstTiles!.has(text) && !savedRecords.some((values) => values.every((v) => text.includes(v)));
  const next = () =>
    resumeEntries().findLast(
      (e) =>
        (isTile(e) ? parsed(textOf(e.box)) : e.n > want[e.kind] && (recordOf(e.remove) || !ours(e.box))) &&
        clickable(e.remove, textOf(e.remove)),
    );
  let e = next();
  if (!e) return;
  await holdScroll(async () => {
    for (let i = 0; e && i < 30 && !signal.aborted; i++, e = next()) {
      const { remove } = e;
      const [count, dialogs] = [resumeEntries().length, openDialogs()];
      const gone = () => !remove.isConnected || !isVisible(remove) || resumeEntries().length < count;
      const confirm = () =>
        openDialogs()
          .filter((d) => !dialogs.includes(d) && /\b(delete|remove)\b/i.test(textOf(d)))
          .flatMap((d) => deepQueryAll(BUTTONS, d))
          .find((b) => /^(ok|yes|delete|remove|confirm|yes, (delete|remove)( it)?)$/i.test(textOf(b)) && isVisible(b));
      dispatching(() => remove.click());
      await waitFor(() => gone() || confirm(), 2000);
      // Dayforce: "Delete this item from your work history?"
      const ok = gone() ? undefined : confirm();
      if (ok) dispatching(() => ok.click());
      // A Delete that removed nothing is never pressed again. iCIMS only hides the entry.
      if (!(await waitFor(gone, 2000)) && (isTile(e) || !(await saveToDelete(e)))) break;
    }
  });
}

/**
 * YOLO: deletes the entry row holding `field`: the smallest box around it with a Delete or Remove (by its text or its
 * name, SuccessFactors' icon "Delete English"), when that box holds just that one and no other field asking what
 * `field` asks (another row's). False when there is no such row or it stays.
 */
export async function removeEntryOf(field: HTMLElement): Promise<boolean> {
  const name = (b: HTMLElement) => textOf(b) || computeAccessibleName(b);
  const asks = (f: Element) => collapse(computeAccessibleName(f)).replace(/^\W+/, "");
  const own = asks(field);
  for (let box = parentOf(field), i = 0; box && box !== document.body && i < 16; box = parentOf(box), i++) {
    const removes = deepQueryAll(`${BUTTONS},a`, box).filter(
      (b) => RE_REMOVE.test(name(b)) && !RE_FILE_WORD.test(name(b)) && clickable(b, name(b)),
    );
    if (!removes.length) continue;
    if (removes.length > 1 || !own || deepQueryAll(FIELDS, box).some((f) => f !== field && asks(f) === own))
      return false;
    const [remove] = removes;
    await holdScroll(async () => dispatching(() => remove.click()));
    return !!(await waitFor(() => !field.isConnected || !isVisible(field), 2000));
  }
  return false;
}

/**
 * YOLO: empties the text a résumé parser wrote into an entry's boxes that we didn't fill (Dayforce put a project's
 * description under the IT job). Only entries that name themselves; `filled` are the boxes we answered.
 */
export function clearLeftovers(filled: Set<Element>): void {
  for (const { box, remove } of resumeEntries())
    if (recordOf(remove))
      for (const f of deepQueryAll("input[type=text],textarea", box) as HTMLInputElement[])
        if (f.value && !filled.has(f) && !f.readOnly && !f.matches("[role=combobox]") && isVisible(f))
          setNativeValue(f, "");
}

/**
 * Saves the entries addEntries opened, once their fields are filled. Only those editors' own Save buttons: never the
 * application's Save/Submit/Next, and never a button that would submit a form.
 */
export async function saveEntries(saves: HTMLElement[]): Promise<Set<Kind>> {
  const saved = new Set<Kind>();
  await holdScroll(async () => {
    for (const b of saves) {
      if (!b.isConnected || !isVisible(b) || submitsForm(b)) continue;
      if (savesRecord(b)) {
        const texts = deepQueryAll("input", b.closest("form") ?? b).filter(
          (i) => (i as HTMLInputElement).type === "text",
        );
        const values = texts.map((i) => collapse((i as HTMLInputElement).value)).filter(Boolean);
        if (values.length) savedRecords.push(values.slice(0, 2));
      }
      const adds = addsEntry(b);
      const form = adds && b instanceof HTMLButtonElement ? b.form : null;
      const hold = (e: Event) => e.preventDefault();
      form?.addEventListener("submit", hold, true);
      dispatching(() => b.click());
      form?.removeEventListener("submit", hold, true);
      const gone = () => !b.isConnected || !isVisible(b);
      // An editor that fails validation stays open, its fields badged for the user. Off while it is being checked (Oracle).
      const closed =
        (await waitFor(gone, 2000)) || (adds && b.matches(":disabled") && (await waitFor(gone, 8000))) || false;
      const entry = opened.get(b);
      if (closed && entry) {
        saved.add(entry.kind);
        const shown = () => findAdders().some((a) => a.kind === entry.kind && a.count > entry.count);
        if (adds && !(await waitFor(shown, 3000))) unshown.add(unshownKey(entry.kind));
      }
      // Workable notes a save 200 ms later, over a copy of its state: the next one sooner put back this one's "unsaved
      // changes", and the application was refused.
      await sleep(400);
    }
  });
  return saved;
}
