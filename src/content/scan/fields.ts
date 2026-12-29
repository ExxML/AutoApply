// §11.4 FieldDescriptor extraction. Element references stay in the content script (FieldHandle).
import {
  canonicalCountry,
  RE_ACTION_LABEL,
  RE_AUTOFILL_UPLOAD,
  RE_CONSENT,
  RE_CONSENT_NO,
  RE_CONSENT_YES,
  RE_COOKIE_CONTAINER,
  RE_INTERVIEW_RECORDING,
  RE_MATCH_UPLOAD,
  RE_NEWSLETTER,
  RE_OPTIONAL_CONSENT,
  RE_ENTRY_SECTION,
  RE_PLACEHOLDER_OPTION,
  RE_SENSITIVE_LABEL,
} from "../../shared/constants";
import { clip, collapse, humanize } from "../../shared/normalize";
import type { FieldDescriptor, FieldKind } from "../../shared/types";
import { readValue } from "../fill/verify";
import { Layout } from "./cover";
import { buildUnits, datePart, memberText, type Unit } from "./groups";
import {
  controlLabel,
  fallbackLabel,
  finishLabel,
  groupLabel,
  hintFor,
  labelElementFor,
  legendOf,
  precedingText,
  uploadLabel,
  proxiedSelect,
  sectionFor,
  textOf,
  unseenPlaceholder,
} from "./labels";
import { collect, type Collected, composedContains, parentOf } from "./traverse";
import { frameHidden } from "./frames";
import { choicesSeen, TRAP, TrapCheck, trapWorded } from "./traps";
import { readByPeople } from "./unread";
import { oneLook } from "./visibility";
import { findHiddenSelect, isPagedSelect, isTypeaheadInput, nativeOptions } from "./widgets";

export interface FieldHandle {
  id: string;
  desc: FieldDescriptor;
  el: HTMLElement;
  members?: HTMLElement[];
  buttonStyle?: boolean;
  /** Native <option>s (select) or [role=option]s (inline listbox), aligned with desc.options. */
  optionEls?: HTMLElement[];
  searchInput?: HTMLInputElement;
  listbox?: HTMLElement;
  hiddenSelect?: HTMLSelectElement;
  /** A date's separate Month / Day / Year boxes, in their order. */
  sections?: HTMLInputElement[];
  container: HTMLElement;
  prefilled: boolean;
  /** YOLO: the file this box holds came from another application, and this upload takes its place. */
  replace?: boolean;
  sensitive: boolean;
  consent: boolean;
}

/** A control the scan missed that the AI review found (review/reconcile.ts): scanned as given from then on. */
export interface Adopted {
  kind: FieldKind;
  /** The question, as the review read it off the page. */
  label: string;
  required: boolean;
  /** A choice group's options, one element each. */
  members?: HTMLElement[];
}

export interface ScanState {
  ids: WeakMap<Element, string>;
  next: number;
  /** Why the scan left a control out, for the review's page snapshot (review/snapshot.ts). */
  excluded: WeakMap<Element, string>;
  /** Controls the review found that the scan's rules miss; units of their own on every later scan. */
  adopted: Map<Element, Adopted>;
  /** Questions the review read differently from the scan's label (the label of a field beside it). */
  relabeled: WeakMap<Element, string>;
  /** Another site's page around this frame hides it from people. */
  frameHidden?: boolean;
}

export const newScanState = (): ScanState => ({
  ids: new WeakMap(),
  next: 1,
  excluded: new WeakMap(),
  adopted: new Map(),
  relabeled: new WeakMap(),
});

/** Locked to typing, but the form won't go on without the day picked in its calendar (fill/calendar.ts). */
const picksDate = (el: HTMLInputElement | HTMLTextAreaElement) =>
  !el.value &&
  (el.required || el.getAttribute("aria-required") === "true") &&
  /\bdate|date\b|date-?picker|calendar|yyyy|\b(19|20)\d\d\b/i.test(`${el.className} ${el.placeholder}`);

/** Adopted controls still on the page and not already one of the scan's own units, as units. */
function adoptedUnits(state: ScanState, units: Unit[]): Unit[] {
  const claimed = new Set<Element>(units.flatMap((u) => [u.el, ...(u.members ?? [])]));
  const out: Unit[] = [];
  for (const [el, a] of state.adopted) {
    const members = a.members?.filter((m) => m.isConnected);
    if (!el.isConnected || (a.members && !members?.length)) {
      state.adopted.delete(el);
      continue;
    }
    if (claimed.has(el) || members?.some((m) => claimed.has(m))) continue;
    out.push({
      kind: a.kind,
      el: el as HTMLElement,
      ...(members?.length
        ? {
            members,
            groupEl: members.length > 1 ? lowestCommonAncestor(members) : members[0].parentElement,
            buttonStyle: !members.every((m) => m instanceof HTMLInputElement),
          }
        : {}),
    });
  }
  return out;
}

export function lowestCommonAncestor(els: Element[]): Element {
  let a: Element | null = els[0].parentElement ?? els[0];
  while (a && !els.every((e) => a!.contains(e))) a = parentOf(a);
  return a ?? els[0];
}

/** Climb ≤4 ancestors while the ancestor still contains no other field (§11.5 step 5). */
function containerFor(unit: Unit, owner: Map<Element, Set<Unit>>): HTMLElement {
  let cur: Element = unit.members && unit.members.length > 1 ? lowestCommonAncestor(unit.members) : unit.el;
  for (let i = 0; i < 4; i++) {
    const p = parentOf(cur);
    if (!p || p === document.body || p.tagName === "FORM" || p.tagName === "HTML") break;
    const owners = owner.get(p);
    if (owners && (owners.size > 1 || !owners.has(unit))) break;
    cur = p;
  }
  return cur as HTMLElement;
}

function buildOwnerMap(units: Unit[]): Map<Element, Set<Unit>> {
  const m = new Map<Element, Set<Unit>>();
  for (const u of units)
    for (const el of u.members ?? [u.el]) {
      // All the way up: Palmer Tech's SuccessFactors form sits deeper than 8 levels, so a shallow language menu was taken for the page's
      // only field and its container, the whole page, hid the résumé's upload.
      for (let n: Element | null = el; n; n = parentOf(n)) {
        let s = m.get(n);
        if (!s) m.set(n, (s = new Set()));
        s.add(u);
      }
    }
  return m;
}

/**
 * Text before a control from ancestors above its container that hold only later fields: a follow-up shown inside the
 * widget's own wrapper (City Power's "Please specify" under "How did you hear about us?") stops the climb early.
 */
function labelAbove(unit: Unit, container: Element, owner: Map<Element, Set<Unit>>, order: Map<Element, number>) {
  const at = order.get(unit.el) ?? 0;
  let p = parentOf(container);
  for (let i = 0; i < 3 && p && p !== document.body && p.tagName !== "FORM"; i++, p = parentOf(p)) {
    if ([...(owner.get(p) ?? [])].some((o) => o !== unit && (order.get(o.el) ?? 0) < at)) break;
    const t = precedingText(p, unit.el);
    if (t) return t;
  }
  return "";
}

/** The same, for a control nothing nearer names, however deep in its widget: Fontaine' dropdowns sit ten levels in. */
function labelFarAbove(unit: Unit, container: Element, units: Unit[]): string {
  for (let p = parentOf(container), i = 0; p && p !== document.body && i < 12; p = parentOf(p), i++) {
    if (units.some((o) => o !== unit && composedContains(p!, o.el))) break;
    const t = precedingText(p, unit.el);
    if (t) return t;
  }
  return "";
}

const RE_BARE_ANSWER = /^(yes|i agree|agree|i accept|accept|i acknowledge|acknowledged?)$/i;
/** A lone box labelled only "Yes": the question is elsewhere. */
const bareAnswer = (el: HTMLElement, unit: Unit) => unit.kind === "checkbox" && RE_BARE_ANSWER.test(controlLabel(el));

/**
 * Upload widgets (e.g. Greenhouse) label the input "Attach"; the question sits on an enclosing group of its own.
 * So does a lone box labelled only "Yes" (Ashby's "I certify the information … is true" fieldset), else the text
 * before it asks (Lever's "Please confirm that your answer … matches the role").
 */
function ownLabel(el: HTMLElement, unit: Unit, owner: Map<Element, Set<Unit>>): string {
  const own = controlLabel(el);
  if (!bareAnswer(el, unit) && !RE_ACTION_LABEL.test(own)) return own;
  const g = el.closest("[role=group],fieldset");
  return g && owner.get(g)?.size === 1 && owner.get(g)!.has(unit) ? groupLabel(g) : "";
}

/** Text of the largest region around `el` holding no other field (across shadow roots): an uploader's own panel. */
function ownRegionText(el: Element, unit: Unit, units: Unit[]): string {
  let cur = el;
  for (let p = parentOf(el); p && p !== document.body; p = parentOf(p)) {
    if (units.some((o) => o !== unit && composedContains(p, o.el))) break;
    cur = p;
  }
  return textOf(cur);
}

export const isDisabled = (el: Element) =>
  // In a disabled fieldset too.
  el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";

function excludedContext(el: HTMLElement, label: string, mainForm: HTMLFormElement | null): boolean {
  // Stripe's newsletter box is labelled "Get industry insights and updates from Stripe"; Green Meadow Co's footer signup
  // (email, name, zip, "Interested Model") sits in #subscribe beside its embedded application.
  const signup = '[id*="newsletter" i],[class*="newsletter" i],[id*="subscribe" i],[class*="subscribe" i]';
  if (el.closest(`nav,[role=navigation],[role=search],${signup}`)) return true;
  const form = el.closest("form");
  // Teamtailor's "Already working at Adventure Works?" log-in for its staff, on every posting: "name" @adventureworks.com.
  if (form && /\/auto_join\b/.test(form.getAttribute("action") ?? "")) return true;
  // The site's own job search above an application (Best For You's Phenom: "Search job title", "Search Location").
  if (
    form &&
    /search/i.test(`${form.id} ${form.className}`) &&
    [...form.querySelectorAll("input")].some((i) => /^search\b/i.test(i.getAttribute("aria-label") ?? i.placeholder)) &&
    !form.querySelector("input[type=file],input[type=email],input[type=tel],textarea")
  )
    return true;
  // Site chrome: Bachmanity's footer language picker.
  if (el.closest("header,footer") && !form) return true;
  if (!form) {
    for (let n: Element | null = el; n; n = parentOf(n)) {
      // Evidon's banner is named only by aria-label="Cookie notice banner" (Aviato).
      const idc = `${n.id} ${typeof n.className === "string" ? n.className : ""} ${n.getAttribute("aria-label") ?? ""}`;
      if (RE_COOKIE_CONTAINER.test(idc)) return true;
    }
  }
  return RE_NEWSLETTER.test(label) && (!form || (mainForm !== null && form !== mainForm));
}

export interface ScanResult {
  handles: FieldHandle[];
  collected: Collected;
}

/**
 * Taleo's hidden box that "Add Attachment" copies, file and all: a copy already holding the document fired no change, so
 * its Save stayed disabled, and the editor left open blocked the application's Next (Vault-Tec).
 */
export const COPIED_UPLOAD = 'input[type=file][name$="_template"]';

/** A component on a part of the page not shown: under display:none (a wizard's other steps), or invisible. */
function unshown(c: Element): boolean {
  if (getComputedStyle(c).visibility === "hidden") return true;
  for (let n: Element | null = c; n; n = parentOf(n)) if (getComputedStyle(n).display === "none") return true;
  return false;
}

export const scan = (state: ScanState, root: Element | null = document.body): ScanResult =>
  oneLook(() => readFields(state, root));

function readFields(state: ScanState, root: Element | null): ScanResult {
  const collected = collect(root);
  if (state.frameHidden || frameHidden()) {
    // Nor does the review take them for questions the scan missed.
    for (const c of [...collected.candidates, ...collected.buttons]) state.excluded.set(c, TRAP.frame);
    return { handles: [], collected };
  }
  const own = buildUnits(collected);
  const extra = adoptedUnits(state, own);
  const units = extra.length
    ? [...own, ...extra].sort((a, b) => (collected.order.get(a.el) ?? 0) - (collected.order.get(b.el) ?? 0))
    : own;
  const owner = buildOwnerMap(units);
  const forms = new Map<HTMLFormElement, number>();
  for (const u of units) {
    const f = u.el.closest("form");
    if (f) forms.set(f, (forms.get(f) ?? 0) + 1);
  }
  const mainForm = [...forms.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  // Every choice of a group, or the review took the others for a question the scan missed.
  const exclude = (els: Element[], why: string) => els.forEach((e) => state.excluded.set(e, why));

  const heard = readByPeople();
  const handles: FieldHandle[] = [];
  const traps = new TrapCheck<FieldHandle>(new Layout(collected.order.keys()));
  for (const u of units) {
    const el = u.el;
    const members = u.members && choicesSeen(u.members);
    exclude(u.members?.filter((m) => !members!.includes(m)) ?? [], TRAP.hidden);
    // Found by the review: the scan's rules for what is a question don't apply; its safety rules still do.
    const forced = state.adopted.get(el);
    const skip = (why: string) => exclude([el, ...(u.members ?? [])], why);
    if (members ? members.every(isDisabled) : isDisabled(el)) {
      skip("disabled");
      continue;
    }
    if (u.groupEl && isDisabled(u.groupEl)) {
      skip("disabled");
      continue;
    }
    // Browsers ignore readonly on radios and checkboxes (Eightfold's radios and Cornerstone's required "I agree" are
    // marked so): only text boxes are locked.
    if (
      !forced &&
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      el.readOnly &&
      !picksDate(el) &&
      u.kind !== "dropdown" &&
      !/^(radio|checkbox)$/.test(el.type)
    ) {
      skip("read-only");
      continue;
    }
    // Workday's open list draws its choices as radios: read as a question named "Options Expanded", a guess could click one
    // and change the answer the list belongs to.
    if (el.closest('[role=listbox][aria-label="Options Expanded"],[data-automation-id="activeListContainer"]')) {
      skip("an open dropdown's own choices");
      continue;
    }

    const container = containerFor(u, owner);
    const isGroup = u.kind === "radio_group" || u.kind === "checkbox_group";
    const memberLabels = (members ?? [])
      .map((m) => (m instanceof HTMLInputElement ? labelElementFor(m) : m))
      .filter((x): x is HTMLElement => !!x);
    // select2 3.x's keyboard proxy, named by the pick it shows ("Yes"): over a <select>, that select is the question.
    // Over a hidden input (Greenhouse's school search) it is the way in, asking what that input's label asks.
    const s2 = el.classList.contains("select2-focusser") ? el.closest(".select2-container") : null;
    const s2for = s2?.id.startsWith("s2id_") ? document.getElementById(s2.id.slice(5)) : null;
    if (s2for instanceof HTMLSelectElement && !forced) {
      skip("keyboard proxy of a select2 dropdown (its <select> is the field)");
      continue;
    }
    const rawLabel =
      (s2for && controlLabel(s2for)) ||
      (u.kind === "file" && uploadLabel(el)) ||
      (isGroup
        ? groupLabel(u.groupEl ?? null) || precedingText(container, members![0], memberLabels)
        : u.sections
          ? groupLabel(u.groupEl ?? null) || precedingText(container, el, [labelElementFor(el) ?? el])
          : ownLabel(el, u, owner) ||
            (u.searchInput ? controlLabel(u.searchInput) : "") ||
            precedingText(container, el, [...memberLabels, labelElementFor(el) ?? el])) ||
      labelAbove(u, container, owner, collected.order) ||
      (bareAnswer(el, u) ? controlLabel(el) : "") ||
      // A date part's own words ("DD") ask nothing: Rippling's start date was answered as "DD".
      (u.sections ? labelFarAbove(u, container, units) : "") ||
      fallbackLabel(u.searchInput ?? el) ||
      labelFarAbove(u, container, units);
    // The page's own label as the scan reads it: its bot-trap tests hold whatever the review calls the question.
    const pageLabel = finishLabel(rawLabel);
    let label = forced?.label || state.relabeled.get(el) || pageLabel;
    // Jobvite keeps each attachment's file box in its own menu dialog, named only "File" ("Militech · File · Type or
    // Paste Resume"): the document it offers to paste names it, and the menu's opener ("Add Resume") is no question.
    const menu =
      u.kind === "file" && /^(file|upload|browse|choose( a)? file)$/i.test(label) && el.closest("[role=dialog]");
    const doc = menu && /\b(resume|cv|cover letter|transcript)\b/i.exec(menu.textContent ?? "")?.[0];
    if (doc) label = doc;
    if (
      !forced &&
      u.kind === "dropdown" &&
      el.hasAttribute("aria-haspopup") &&
      /^(add|attach|upload)\b.*\b(resume|cv|cover letter|attachment|file|document)s?$/i.test(label) &&
      document.querySelector("[role=dialog] input[type=file]")
    ) {
      skip("opens an upload dialog (its file box is the field)");
      continue;
    }
    const hint = hintFor(u.searchInput ?? el, container);
    // A date's own legend ("From") is its question, not the section it sits in ("Work Experience 1").
    const own = u.sections ? legendOf(u.groupEl ?? null) : null;
    const section = sectionFor(
      el,
      collected.order,
      own ? collected.headings.filter((x) => x !== own) : collected.headings,
    );
    if (trapWorded(el, container, section, [label, pageLabel, hint])) {
      skip(TRAP.worded);
      continue;
    }
    if (!forced && excludedContext(el, label, mainForm)) {
      skip("site chrome: navigation, search, header/footer, cookie banner or newsletter");
      continue;
    }
    // A phone's country picker named only by its value ("Netherlands", Recruitee) follows the dial code we type.
    if (
      !forced &&
      u.kind === "dropdown" &&
      (canonicalCountry(label) || /calling code/i.test(label)) &&
      el.parentElement?.parentElement?.querySelector("input[type=tel]")
    ) {
      skip("phone number's country picker (follows the number typed)");
      continue;
    }

    let kind = u.kind;
    if (!forced && kind === "text" && el instanceof HTMLInputElement && (isTypeaheadInput(el, label) || s2for))
      kind = "typeahead";

    const h: FieldHandle = {
      id: "",
      desc: { id: "", kind, label, required: false, optionsKnown: true },
      el,
      members,
      buttonStyle: u.buttonStyle,
      searchInput: u.searchInput,
      listbox: u.listbox,
      sections: u.sections,
      container,
      prefilled: false,
      sensitive: false,
      consent: false,
    };
    const d = h.desc;

    // Options
    if (el instanceof HTMLSelectElement) {
      const o = nativeOptions(el);
      if (o) {
        d.options = o.texts;
        h.optionEls = o.els;
      } else d.optionsKnown = false;
      if (el.multiple) d.multiple = true;
    } else if (members) {
      d.options = members.map((m) => clip(collapse(memberText(m)), 200));
      if (kind === "checkbox_group") d.multiple = true;
    } else if (kind === "dropdown") {
      const hidden = findHiddenSelect(container);
      if (u.listbox) {
        h.optionEls = [...u.listbox.querySelectorAll<HTMLElement>("[role=option]")];
        d.options = h.optionEls.map((o) => collapse(o.textContent ?? ""));
        if (u.listbox.getAttribute("aria-multiselectable") === "true") d.multiple = true;
      } else if (hidden) {
        h.hiddenSelect = hidden;
        if (hidden.multiple) d.multiple = true;
        // AJAX widgets (Select2) back onto a select holding only the picked option: the list is unknown until opened.
        const o = isPagedSelect(hidden) ? null : nativeOptions(hidden);
        if (o?.texts.length) d.options = o.texts;
        else d.optionsKnown = false;
      } else {
        d.optionsKnown = false;
        // react-select marks a multi-select only on its value container (Jakobs's "select all the languages").
        const multi = "[class*='value-container--is-multi']";
        if (el.getAttribute("aria-multiselectable") === "true" || el.closest(multi) || el.querySelector(multi))
          d.multiple = true;
      }
    } else if (kind === "typeahead") d.optionsKnown = false;
    if (d.options && d.options.length > 300) {
      delete d.options;
      d.optionsKnown = false;
    }

    // Descriptor details
    if (hint && hint !== label) d.hint = hint;
    // A follow-up means nothing alone: the model skipped Nod Publishers's required "If yes, what country?".
    const prev = handles.at(-1);
    if (
      prev &&
      /^(if (yes|no|so|not|other)\b|please (specify|explain|elaborate)\b|if you (answered|selected))/i.test(label)
    )
      d.hint = clip(`Follow-up to the previous question: "${prev.desc.label}"${d.hint ? `. ${d.hint}` : ""}`, 600);
    if (section && section !== label) d.section = section;
    const required =
      [el, u.searchInput, u.groupEl, s2for, proxiedSelect(el), ...(members ?? [])].some(
        (n) => n && ((n as HTMLInputElement).required || n.getAttribute("aria-required") === "true"),
      ) ||
      /\*|\(required\)/i.test(rawLabel) ||
      // A component says so on its own element (HiBob's <b-single-select required>).
      (u.kind === "dropdown" && !!el.parentElement?.matches("[required]")) ||
      // Ashby marks required questions only with a CSS "*" after their label.
      [labelElementFor(el), legendOf(u.groupEl ?? el.closest("fieldset")), container.querySelector("label")].some(
        (n) => n && textOf(n) === rawLabel && getComputedStyle(n, "::after").content.includes("*"),
      );
    d.required = !!required || !!forced?.required;
    const input = (u.searchInput ?? el) as HTMLInputElement;
    const ph = input.getAttribute?.("placeholder");
    if (ph && !unseenPlaceholder(input)) d.placeholder = clip(ph, 120);
    if (u.sections) d.placeholder = u.sections.map((e) => ({ m: "MM", d: "DD", y: "YYYY" })[datePart(e)!]).join("/");
    if (el instanceof HTMLInputElement) {
      // A numeric type the browser doesn't know reads as "text": SuccessFactors' type="currency" pay box.
      const declared = el.getAttribute("type")?.toLowerCase() ?? "";
      d.inputType = el.type === "text" && /^(currency|numeric|decimal|integer)$/.test(declared) ? declared : el.type;
    }
    const ac = input.getAttribute?.("autocomplete");
    if (ac && ac !== "on" && ac !== "off") d.autocomplete = ac;
    const nm = el.getAttribute("name") || el.id;
    if (nm) d.nameAttr = clip(humanize(nm), 80);
    if (
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      el.maxLength > 0 &&
      el.maxLength < 100000
    )
      d.maxLength = el.maxLength;
    if (el instanceof HTMLInputElement && el.type === "file" && el.accept) d.accept = el.accept;
    // Résumé parsers are no answer: Ashby's "Autofill from resume" re-renders the form, wiping fills, and
    // SmartRecruiters' "Easy Apply … autocomplete your application" adds half-parsed entries to clean up.
    // A field inside a component is on the page while the component shows. SuccessFactors keeps its other steps,
    // hidden, on the page: step 1's résumé uploader, filled again on step 2, asked to overwrite the application with
    // the résumé and covered the page; an earlier step's "Identifies as Indigenous?" was asked for on a later one.
    const component = (el.getRootNode() as ShadowRoot).host;
    if (component && unshown(component)) {
      skip("on a step not shown");
      continue;
    }
    // Named by a demand no one can read ("Include the word banana"), and by nothing else: no question of people's.
    const { options: _, ...said } = d; // a choice is matched by its text
    Object.assign(d, heard(said));
    if (label && !d.label) {
      skip(TRAP.question);
      continue;
    }
    // Hidden from people: only a bot answers it, and the site then drops the application unseen.
    const trap = traps.check(h, !!forced);
    if (trap) {
      skip(trap);
      continue;
    }
    if (kind === "file" && el.matches(COPIED_UPLOAD)) {
      skip("the pattern its page copies for each upload");
      continue;
    }
    if (kind === "file" && RE_AUTOFILL_UPLOAD.test(`${label} ${d.hint ?? ""} ${ownRegionText(el, u, units)}`)) {
      skip("résumé parser that rewrites the form (never used)");
      continue;
    }
    if (kind === "file" && !d.required && RE_MATCH_UPLOAD.test(label)) {
      skip("job matcher, not the application's (never used)");
      continue;
    }

    h.sensitive = /^cc-/.test((d.autocomplete ?? "").split(/\s+/).pop() ?? "") || RE_SENSITIVE_LABEL.test(label);
    h.consent = isConsent(d);

    // A file the page already holds shows by name beside its emptied box: iCIMS reloads its profile after parsing the
    // résumé ("Ada Lovelace Resume.pdf · Replace Resume"), and uploading it again reloaded it again until the run gave up.
    let current = readValue(h);
    if (kind === "file" && !current && container.querySelectorAll("input[type=file]").length === 1) {
      const swap = [...container.querySelectorAll<HTMLElement>("button,a,[role=button],input[type=button]")].some((b) =>
        /^(replace|remove|delete|change)\b/i.test(
          collapse(b instanceof HTMLInputElement ? b.value : b.innerText || b.getAttribute("aria-label") || ""),
        ),
      );
      // Inline text runs together ("Ada Lovelace Resume.pdfReplace Resume"): the extension ends where lowercase does.
      if (swap)
        current = /[^\s/\\]*[\w)-]\.(pdf|PDF|docx?|DOCX?|rtf|odt|txt)(?![a-z])/.exec(container.innerText)?.[0] ?? "";
    }
    if (current) d.currentValue = clip(current, 300);
    // Not a value the page itself refuses: Avature re-renders a refused page with what was sent ("$20 CAD per hour"
    // in its numeric Salary Requirements), marked aria-invalid, and keeping it as prefilled stuck the run.
    h.prefilled = isPrefilled(h, current) && input.getAttribute?.("aria-invalid") !== "true";

    let id = state.ids.get(el);
    if (!id) state.ids.set(el, (id = `f${state.next++}`));
    h.id = d.id = id;
    state.excluded.delete(el);
    handles.push(h);
  }
  for (const [h, trap] of traps.settle(handles)) {
    exclude(h.members ?? [h.el], trap);
    handles.splice(handles.indexOf(h), 1);
  }
  numberEntries(handles);
  nameEntries(handles);
  return { handles, collected };
}

const RE_ENTRY_WORDS = /\b(work|employment|job|history|experience|education)s?\b/g;
const RE_ENTRY_NAMES: [RegExp, string][] = [
  [
    /\b(?:(?:work|employment|job) (?:history|experience)|experience|employment)s?\b\D*?\b(\d{1,2})\b/,
    "Work Experience",
  ],
  [/\beducations?\b\D*?\b(\d{1,2})\b/, "Education"],
];

/**
 * Entries under no heading that says so, by what the form calls their fields: Paylocity titles each with a plain div, its
 * boxes "workHistory.companyName.0", "txt-workHistory-startDate-1". Unnamed, a job got the school's dates and the home
 * postal code. A few fields sharing a number, a company or school among them, make an entry; one question doesn't.
 */
function nameEntries(handles: FieldHandle[]) {
  const entries = new Map<string, Map<number, FieldHandle[]>>();
  for (const h of handles) {
    const el = h.searchInput ?? h.el;
    const called = [el.id, el.getAttribute("name") ?? "", el.getAttribute("data-automation-id") ?? ""].map((s) =>
      s
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[^a-z\d]+/gi, " ")
        .toLowerCase(),
    );
    for (const [re, kind] of RE_ENTRY_NAMES) {
      // "experience_1" says no part of an entry: a question about experience.
      const n = called
        .map((s) => (/[a-z]{2}/.test(s.replace(re, (m) => m.replace(RE_ENTRY_WORDS, ""))) ? re.exec(s)?.[1] : ""))
        .find(Boolean);
      if (!n) continue;
      const of = entries.get(kind) ?? new Map<number, FieldHandle[]>();
      entries.set(kind, of.set(Number(n), [...(of.get(Number(n)) ?? []), h]));
      break;
    }
  }
  // Every section agrees with the names: nothing to correct. Litware's jobs, "experienceData[0].…", sit in rows classed
  // "educationhide" and got the school's dates.
  const agrees = (h: FieldHandle, kind: string) => {
    const section = RE_ENTRY_SECTION.exec(h.desc.section ?? "")?.[1];
    return !!section && /education/i.test(section) === (kind === "Education");
  };
  if ([...entries].every(([kind, of]) => [...of.values()].flat().every((h) => agrees(h, kind)))) return;
  for (const [kind, of] of entries)
    [...of]
      .sort(([a], [b]) => a - b)
      .filter(
        ([, hs]) =>
          hs.length > 2 && hs.some((h) => /\b(company|employer|school|university|institution)\b/i.test(h.desc.label)),
      )
      .forEach(([, hs], i) => hs.forEach((h) => (h.desc.section = `${kind} ${i + 1}`)));
}

/**
 * Entries of a repeatable section that share one heading (SmartRecruiters opens each Experience as the same form)
 * become "Experience 1", "Experience 2", so each is filled from its own profile entry.
 */
function numberEntries(handles: FieldHandle[]) {
  // section → label → how many fields so far carry it
  const counts = new Map<string, Map<string, number>>();
  const nth = new Map<FieldHandle, number>();
  for (const h of handles) {
    if (!h.desc.section) continue;
    const labels = counts.get(h.desc.section) ?? new Map<string, number>();
    counts.set(h.desc.section, labels);
    const n = (labels.get(h.desc.label) ?? 0) + 1;
    labels.set(h.desc.label, n);
    nth.set(h, n);
  }
  for (const [h, n] of nth)
    if ([...counts.get(h.desc.section!)!.values()].some((c) => c > 1)) h.desc.section = `${h.desc.section} ${n}`;
}

/** [consenting, declining] option indexes when the options hold exactly one of each. */
export function consentPair(options: string[]): [number, number] | null {
  const yes = options.flatMap((o, i) => (RE_CONSENT_YES.test(o) ? [i] : []));
  const no = options.flatMap((o, i) => (RE_CONSENT_NO.test(o) ? [i] : []));
  return yes.length === 1 && no.length === 1 ? [yes[0], no[0]] : null;
}

/**
 * Choice consents ("Consent" / "Do Not Consent") are answered locally; background/drug checks follow the profile.
 * Interview recording opt-ins (Ollivander's AI notetakers) follow the profile's preference, so the AI path answers them.
 */
export function isConsent(d: FieldDescriptor): boolean {
  const text = `${d.label} ${d.hint ?? ""}`;
  return (
    !RE_INTERVIEW_RECORDING.test(text) &&
    (d.kind === "checkbox"
      ? RE_CONSENT.test(text) || RE_OPTIONAL_CONSENT.test(text)
      : !d.multiple &&
        !!d.options &&
        ((RE_CONSENT.test(text) && !/background|drug/i.test(text) && !!consentPair(d.options)) ||
          // Encom's "Receive alerts for similar jobs?" Yes/No: an opt-in, declined or accepted per settings. Not
          // answers stating facts: Veidt's "on-site every day? … in case you are considered for other positions"
          // offers "Yes, I live in Campinas or near the region and can go to the office every day."
          (RE_OPTIONAL_CONSENT.test(text) &&
            !!yesNoPair(d.options) &&
            d.options.every((o) => o.split(/\s+/).length <= 3))))
  );
}

/** [yes, no] option indexes of a plain Yes/No choice. */
export function yesNoPair(options: string[]): [number, number] | null {
  const [yes, no] = [/^yes\b/i, /^no\b/i].map((re) => options.findIndex((o) => re.test(o)));
  return yes >= 0 && no >= 0 ? [yes, no] : null;
}

/** [broad, narrow] of a two-way data-use choice (Eightfold: "…for ANY ROLES…" / "…for ONLY THE ROLE I AM APPLYING FOR"). */
export function onlyPair(options: string[]): [number, number] | null {
  const only = options.map((o) => /\bonly\b/i.test(o));
  return options.length === 2 && only[0] !== only[1] ? (only[0] ? [1, 0] : [0, 1]) : null;
}

function isPrefilled(h: FieldHandle, current: string): boolean {
  if (!current) return false;
  const k = h.desc.kind;
  if (k === "dropdown") return !RE_PLACEHOLDER_OPTION.test(current) && !/^(select|choose)/i.test(current);
  // SuccessFactors' Gender radios start on a checked "No Selection".
  if (k === "radio_group" && RE_PLACEHOLDER_OPTION.test(current)) return false;
  if (k === "checkbox") return current === "true";
  if (h.desc.placeholder && current === h.desc.placeholder) return false;
  // A phone box seeded with just a dial code ("+31", Recruitee) is still empty.
  if (k === "tel" && /^\+?\d{1,4}$/.test(current.trim())) return false;
  return true;
}
