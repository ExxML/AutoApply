// §14.2–14.4 native controls: text-like, date, select, radio, checkbox, contenteditable.
import { collapse, normalize } from "../../shared/normalize";
import type { FieldHandle } from "../scan/fields";
import { datePart } from "../scan/groups";
import { labelElementFor } from "../scan/labels";
import { choiceSeen } from "../scan/traps";
import { deepQueryAll } from "../scan/traverse";
import { isVisible } from "../scan/visibility";
import { isPlaceholderOption, nativeOptions } from "../scan/widgets";
import { blur, dispatching, focus, key, realClick, setNativeValue, sleep, typeText, waitFor } from "./events";
import { realFor, realType } from "../yolo/real";
import { pickDay } from "./calendar";
import { readNotices } from "./notices";
import { isOn, readValue, sameValue } from "./verify";

export interface FillResult {
  outcome: "ok" | "mismatch" | "failed" | "flag";
  note?: string;
  shown?: string;
  /** File fields: the document uploaded, which may be a compatible substitute for the one asked for. */
  docId?: string;
}

const ok = (shown?: string): FillResult => ({ outcome: "ok", shown });

// ---------- dates (§14.3) ----------
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

export function parseDate(v: string, dayFirst = false): { y: number; m: number; d?: number } | null {
  const t = v.trim().toLowerCase();
  let m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(t);
  if (m) return { y: +m[1], m: +m[2], d: m[3] ? +m[3] : undefined };
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) {
    const first = +m[1];
    const second = +m[2];
    // When both orders are possible, follow the format requested by the field.
    const reverse = dayFirst && second <= 12;
    return { y: +m[3], m: reverse ? second : first, d: reverse ? first : second };
  }
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return { y: +m[2], m: +m[1] };
  m = /^([a-z]{3})[a-z]*\.?,? (\d{4})$/.exec(t);
  if (m && MONTHS.includes(m[1])) return { y: +m[2], m: MONTHS.indexOf(m[1]) + 1 };
  m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/.exec(t);
  if (m && MONTHS.includes(m[1])) return { y: +m[3], m: MONTHS.indexOf(m[1]) + 1, d: +m[2] };
  return null;
}

/** A date in separate Month / Day / Year boxes (Workday): each part typed into its own box. */
async function fillDateSections(h: FieldHandle, raw: string): Promise<FillResult> {
  const yearOnly = h.sections!.every((s) => datePart(s) === "y") && /^\d{4}$/.test(raw.trim());
  const p = yearOnly ? { y: Number(raw.trim()), m: 1 } : parseDate(raw, datePart(h.sections![0]) === "d");
  if (!p) return { outcome: "flag", note: `Pick the date manually: ${raw}` };
  const want = { m: pad(p.m), d: pad(p.d ?? 1), y: String(p.y) };
  const wrong = () => h.sections!.filter((s) => Number(s.value) !== Number(want[datePart(s)!]));
  // Workday can drop the month once the year goes in after it ("Invalid Date: /2026"); beside a year, it stays.
  for (const parts of [() => h.sections!, wrong]) {
    let last: HTMLInputElement | undefined;
    for (const s of parts()) {
      focus(s);
      setNativeValue(s, "");
      await typeText(s, want[datePart(s)!], 5);
      last = s;
    }
    // Only once the whole date is in, as a person leaves it: left after its month, Workday took "12//" for the year 2012,
    // emptied the other boxes and then refused the finished date ("Invalid Date: /24/2026").
    if (last) blur(last);
    await sleep(50);
  }
  const shown = readValue(h);
  return !wrong().length ? ok(shown) : { outcome: "mismatch", note: `Expected "${raw}", shows "${shown}"` };
}

function sameDate(a: string, b: string, dayFirst: boolean): boolean {
  const x = parseDate(a, dayFirst);
  const y = parseDate(b, dayFirst);
  return !!x && !!y && x.y === y.y && x.m === y.m && (x.d === undefined || y.d === undefined || x.d === y.d);
}

const RE_DATE_PH = /^(mm|dd|yyyy|yy)([/.-])(mm|dd|yyyy|yy)(?:\2(mm|dd|yyyy|yy))?$/i;
const expectsDayFirst = (el: HTMLInputElement) => RE_DATE_PH.exec(el.placeholder.trim())?.[1].toLowerCase() === "dd";

/** The format the page's error beside the box asks for: "Please enter a valid date in the format of mm/yyyy." (Cornerstone). */
function statedFormat(el: HTMLInputElement): string {
  for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
    const said = p.querySelector("[role=alert]")?.textContent;
    if (said) return /\b(?:mm|dd|yyyy)([/.-])(?:mm|dd|yyyy)(?:\1(?:mm|dd|yyyy))?\b/i.exec(said)?.[0] ?? "";
  }
  return "";
}

/** Converts a value to what the input accepts: ISO for type=date/month, else the placeholder's format. */
export function formatDateFor(el: HTMLInputElement, value: string): string {
  // A bare box beside a calendar icon on a US-English page takes MM/DD/YYYY: Cornerstone's "When will you be able to
  // begin employment?" refused "2027-01-01" and the answer "From January 1, 2027" ("Please enter a valid date").
  const calendar =
    !!el.parentElement?.querySelector(':scope > [class*="calendar" i]') &&
    /^(en(-us)?)?$/i.test(document.documentElement.lang);
  // A box that only takes a date gets the date inside a worded answer.
  const inside = /[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{4}-\d{1,2}(-\d{1,2})?|\d{1,2}\/\d{1,2}\/\d{4}/i.exec(value)?.[0];
  const dayFirst = expectsDayFirst(el);
  const p = parseDate(value, dayFirst) ?? (calendar || isDateField(el) ? parseDate(inside ?? "", dayFirst) : null);
  if (!p) return value;
  if (el.type === "date") return `${p.y}-${pad(p.m)}-${pad(p.d ?? 1)}`;
  if (el.type === "month") return `${p.y}-${pad(p.m)}`;
  // react-datepicker (Ashby) reads ISO dates as UTC, a day early west of Greenwich; its default format is MM/DD/YYYY.
  const picker = el.closest(".react-datepicker__input-container") || calendar ? "MM/DD/YYYY" : "";
  const f = RE_DATE_PH.exec((el.placeholder || "").trim()) ?? RE_DATE_PH.exec(statedFormat(el) || picker);
  if (!f) {
    // A date component's own pattern (UI5's <ui5-date-picker format-pattern="MMM d, y">), or a placeholder showing an
    // example ("e.g. Dec 31, 2025"): the date written the same way.
    const host = (el.getRootNode() as ShadowRoot).host;
    const pattern = host?.getAttribute("format-pattern");
    return (pattern && byPattern(pattern, p)) || byExample(el.placeholder || "", p) || value;
  }
  const parts: Record<string, string> = {
    mm: pad(p.m),
    dd: pad(p.d ?? 1),
    yyyy: String(p.y),
    yy: String(p.y).slice(2),
  };
  return [f[1], f[3], f[4]]
    .filter(Boolean)
    .map((t) => parts[t.toLowerCase()])
    .join(f[2]);
}

type Ymd = { y: number; m: number; d?: number };
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A date by an LDML pattern, as date components declare it: "MMM d, y" → "Jan 1, 2026", "dd.MM.yyyy". */
export function byPattern(pattern: string, p: Ymd): string | null {
  if (!/y/.test(pattern) || !/M/.test(pattern)) return null;
  const d = p.d ?? 1;
  return pattern.replace(/'([^']*)'|y+|M+|d+/g, (t, quoted?: string) => {
    if (quoted !== undefined) return quoted;
    if (t[0] === "y") return t.length === 2 ? String(p.y).slice(2) : String(p.y);
    if (t[0] === "d") return t.length === 2 ? pad(d) : String(d);
    if (t.length >= 4) return MONTH_NAMES[p.m - 1];
    if (t.length === 3) return MONTH_NAMES[p.m - 1].slice(0, 3);
    return t.length === 2 ? pad(p.m) : String(p.m);
  });
}

/**
 * A date written like a placeholder's example ("e.g. Dec 31, 2025", "31.12.2025"): its month name or number, day and
 * year in the example's places and widths. Null when the example isn't a date, or its numbers don't say which is the
 * day ("01/02/2025").
 */
export function byExample(placeholder: string, p: Ymd): string | null {
  const ex = placeholder.replace(/^\s*(e\.?\s?g\.?|ex\.?|example:?|for example,?)\s*/i, "").trim();
  const parts = ex.match(/[a-z]+|\d+|[^a-z\d]+/gi);
  if (!parts || !/\d{4}/.test(ex)) return null;
  const named = parts.findIndex((t) => MONTHS.includes(t.slice(0, 3).toLowerCase()) && t.length >= 3);
  const nums = parts.flatMap((t, i) => (/^\d+$/.test(t) && t.length < 4 ? [i] : []));
  const year = parts.findIndex((t) => /^\d{4}$/.test(t));
  let day: number | undefined;
  let month: number | undefined;
  if (named >= 0) [day] = nums;
  else if (nums.length === 2) {
    const [a, b] = nums.map((i) => Number(parts[i]));
    if (a > 12 && b <= 12) [day, month] = nums;
    else if (b > 12 && a <= 12) [month, day] = nums;
    else return null;
  } else return null;
  if (
    day === undefined ||
    (named < 0 && month === undefined) ||
    parts.some((t) => /[a-z]/i.test(t) && !MONTHS.includes(t.slice(0, 3).toLowerCase()))
  )
    return null;
  const out = [...parts];
  const d = p.d ?? 1;
  out[year] = String(p.y);
  // "31" doesn't say whether 1 is "01": numeric dates usually pad, ones naming the month ("Dec 31") don't.
  const padded = (t: string) => t.startsWith("0") || (named < 0 && t.length === 2);
  out[day] = padded(parts[day]) ? pad(d) : String(d);
  if (named >= 0) out[named] = parts[named].length > 3 ? MONTH_NAMES[p.m - 1] : MONTH_NAMES[p.m - 1].slice(0, 3);
  else out[month!] = padded(parts[month!]) ? pad(p.m) : String(p.m);
  return out.join("");
}

/** The field says the page refused its value: aria-invalid, or a component's error state (UI5's value-state). */
const refused = (el: HTMLElement) =>
  el.getAttribute("aria-invalid") === "true" ||
  /^(error|negative)$/i.test(((el.getRootNode() as ShadowRoot).host?.getAttribute("value-state") ?? "").trim());

/** Ways a date is written, the unambiguous ones first: a day-first numeric one only off a US-English page. */
export function dateForms(p: Ymd): string[] {
  const d = p.d ?? 1;
  const us = /^(en(-us)?)?$/i.test(document.documentElement.lang);
  return [
    ...new Set([
      `${MONTH_NAMES[p.m - 1].slice(0, 3)} ${d}, ${p.y}`,
      `${MONTH_NAMES[p.m - 1]} ${d}, ${p.y}`,
      `${p.y}-${pad(p.m)}-${pad(d)}`,
      ...(us ? [`${pad(p.m)}/${pad(d)}/${p.y}`] : [`${pad(d)}/${pad(p.m)}/${p.y}`, `${pad(d)}.${pad(p.m)}.${p.y}`]),
      `${d} ${MONTH_NAMES[p.m - 1].slice(0, 3)} ${p.y}`,
    ]),
  ];
}

const isDateField = (el: HTMLElement) =>
  el instanceof HTMLInputElement &&
  (el.type === "date" || el.type === "month" || RE_DATE_PH.test(el.placeholder.trim()));

/** Truncate at a word boundary to respect maxlength. */
export function fitLength(v: string, max?: number): string {
  if (!max || v.length <= max) return v;
  const cut = v.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd();
}

// ---------- text-like ----------
export async function fillText(h: FieldHandle, raw: string): Promise<FillResult> {
  const r = await enterText(h, raw);
  // The key that leaves a typed date shuts its calendar, which a blur doesn't (react-datepicker): Workable's, all left
  // open in a background tab, fought over the focus once it had any, and the page hung at Submit.
  if (h.el instanceof HTMLInputElement && h.el.type === "text" && parseDate(h.el.value)) key(h.el, "Tab", "keydown");
  return r;
}

async function enterText(h: FieldHandle, raw: string): Promise<FillResult> {
  if (h.sections) return fillDateSections(h, raw);
  const el = h.el as HTMLInputElement | HTMLTextAreaElement;
  const dayFirst = el instanceof HTMLInputElement && expectsDayFirst(el);
  // A one-line box drops line breaks: a draft's paragraphs ran together there ("enjoy.I've built", Amber Meadow Co).
  let value = el instanceof HTMLInputElement ? formatDateFor(el, raw.replace(/\s*\n\s*/g, " ")) : raw;
  value = fitLength(value, h.desc.maxLength);
  const day = el instanceof HTMLInputElement && el.readOnly ? parseDate(value, dayFirst) : null;
  if (day && (await pickDay(el as HTMLInputElement, day))) return ok(el.value);
  const mode = h.desc.kind === "tel" ? "digits" : "text";
  const refusedBefore = refused(el); // a page that marks fields only on submit keeps its old mark meanwhile
  // Forms that take no "+" in an email (Best For You's "Please enter valid email address"): its mailbox without the tag.
  const untagged = value.replace(/^([^\s@+]+)\+[^\s@]+(@[^\s@]+)$/, "$1$2");
  if (refusedBefore && el.value === value) value = untagged;
  focus(el);
  // YOLO on a page a bot check grades may type it for real (content/yolo/real.ts).
  if (!(realFor("typing") && (await realType(el, value)))) {
    setNativeValue(el, value);
    // The key a person's typing ends on: intl-tel-input and jQuery-era validators read the box on keyup alone
    // (Amazon's phone stayed "Invalid phone number", its country flag unmoved).
    key(el, value.slice(-1) || "Backspace", "keyup");
  }
  blur(el);
  await sleep(0);
  if (value !== untagged && (await sleep(150), refused(el))) {
    focus(el);
    setNativeValue(el, untagged);
    blur(el);
    await sleep(150);
    if (!refused(el)) return ok(untagged);
    setNativeValue(el, value);
    blur(el);
  }
  // A date the field shows but refuses (Primatech's date picker marked "January 2026" invalid, wanting "Jan 1, 2026"),
  // declaring no format: the ways dates are written, until one is taken.
  const date = parseDate(value, dayFirst);
  if (date && el instanceof HTMLInputElement && !refusedBefore && (refused(el) || (await sleep(50), refused(el)))) {
    for (const v of new Set([formatDateFor(el, raw), ...dateForms(date)])) {
      focus(el);
      setNativeValue(el, v);
      blur(el);
      await sleep(50);
      if (el.value && !refused(el)) return ok(el.value);
    }
    return { outcome: "flag", note: `Pick the date manually: ${value}` };
  }
  if (sameValue(value, el.value, mode)) return ok(value);
  // Date widgets reformat what they are given (SmartRecruiters: "2026-08" → "08/2026").
  if (sameDate(value, el.value, dayFirst)) return ok(el.value);
  // Probably an input mask: clear and type it.
  focus(el);
  setNativeValue(el, "");
  await typeText(el, value, 5);
  blur(el);
  await sleep(0);
  if (sameValue(value, el.value, h.desc.kind === "tel" ? "digits" : "alnum")) return ok(el.value);
  // A date widget that misreads a month's name takes it in numbers (SmartRecruiters: "January 2026" → "08/2027").
  // Or a year picker, which keeps nothing but the year (Best For You's education "From").
  if (date && (!el.value || parseDate(el.value, dayFirst))) {
    const { d, m, y } = date;
    const numeric = d ? (dayFirst ? `${pad(d)}/${pad(m)}/${y}` : `${pad(m)}/${pad(d)}/${y}`) : `${pad(m)}/${y}`;
    for (const v of [numeric, `${y}-${pad(m)}`, String(y)]) {
      focus(el);
      setNativeValue(el, v);
      blur(el);
      await sleep(0);
      if (el.value === v || sameDate(v, el.value, dayFirst)) return ok(el.value);
    }
  }
  if (isDateField(el)) return { outcome: "flag", note: `Pick the date manually: ${value}` };
  return el.value
    ? { outcome: "mismatch", note: `Expected "${value}", shows "${el.value}"` }
    : { outcome: "failed", note: "Field rejected the value" };
}

export async function fillContentEditable(h: FieldHandle, text: string): Promise<FillResult> {
  const el = h.el;
  focus(el);
  dispatching(() => {
    document.execCommand("selectAll");
    document.execCommand("insertText", false, text);
  });
  await sleep(0);
  if (!sameValue(text, el.innerText ?? "")) {
    dispatching(() => {
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    });
  }
  blur(el);
  return sameValue(text, el.innerText ?? el.textContent ?? "")
    ? ok(text)
    : { outcome: "failed", note: "Editor rejected the text" };
}

/** Empties a text box, or picks a native select's prompt option ("Month" left at "", iCIMS). */
export async function clearValue(h: FieldHandle): Promise<FillResult> {
  const el = h.el;
  if (el instanceof HTMLSelectElement) {
    const i = [...el.options].findIndex((o, k) => isPlaceholderOption(o, k));
    if (el.multiple || i < 0) return { outcome: "flag", note: "No empty option" };
    dispatching(() => {
      el.selectedIndex = i;
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    return ok("");
  }
  if (h.sections || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement))
    return { outcome: "flag", note: "Clear it manually" };
  return fillText(h, "");
}

// ---------- choices ----------
const indexOfText = (h: FieldHandle, text: string) =>
  (h.desc.options ?? []).findIndex((o) => normalize(o) === normalize(text));

const choices = (sel: HTMLSelectElement) => nativeOptions(sel, Infinity)?.els.length ?? 0;

/**
 * Whether a dropdown the page fills from the one before it has its choices, choosing that one again when they don't
 * come: Parallax's Phenom form missed the first choice of "How did you hear about us?", made while it still loaded, and
 * its required "Source" stayed empty.
 */
export async function wakeSelect(sel: HTMLSelectElement): Promise<boolean> {
  const ready = () => !sel.isConnected || choices(sel) > 0;
  if (await waitFor(ready, 1000)) return true;
  const all = (deepQueryAll("select") as HTMLSelectElement[]).filter(isVisible);
  const before = all[all.indexOf(sel) - 1];
  const picked = before?.selectedIndex ?? -1;
  if (picked < 1 || before.multiple || isPlaceholderOption(before.options[picked], picked)) return false;
  // Through its prompt: a page that already holds the value sees no change in choosing it again.
  for (const i of [0, picked]) {
    dispatching(() => {
      before.selectedIndex = i;
      before.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      before.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await sleep(50);
  }
  return !!(await waitFor(ready, 3000));
}

export async function fillSelect(h: FieldHandle, texts: string[]): Promise<FillResult> {
  const sel = h.el as HTMLSelectElement;
  // A select too long to scan has no option list: look the texts up among all its options.
  const els = (h.optionEls as HTMLOptionElement[] | undefined) ?? nativeOptions(sel, Infinity)?.els ?? [];
  const opts = texts.map((t) => els.find((o) => normalize(collapse(o.text)) === normalize(t)));
  if (!opts.every((o) => o !== undefined)) return { outcome: "failed", note: "Option not found" };
  dispatching(() => {
    if (sel.multiple) opts.forEach((o) => (o.selected = true));
    else sel.selectedIndex = opts[0].index;
    sel.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await sleep(0);
  const shown = readValue(h);
  return opts.every((o) => o.selected) ? ok(shown) : { outcome: "mismatch", note: `Expected ${texts.join(", ")}` };
}

function clickChoice(m: HTMLElement) {
  if (m.isConnected && !choiceSeen(m)) throw new Error("Hidden from people: left as it was");
  if (m instanceof HTMLInputElement && !isVisible(m)) {
    const l = labelElementFor(m);
    if (l) return realClick(l);
  }
  realClick(m);
}

export async function fillRadio(h: FieldHandle, text: string): Promise<FillResult> {
  const i = indexOfText(h, text);
  const m = h.members?.[i];
  if (!m) return { outcome: "failed", note: "Option not found" };
  if (isOn(m)) return ok(text);
  const before = m.className;
  clickChoice(m);
  await sleep(30);
  if (isOn(m)) return ok(text);
  // Its label, which people click: Bootstrap's buttons cancel a click on the radio they hide, leaving it off
  // (ClearCompany's Yes / No).
  const label = m instanceof HTMLInputElement ? labelElementFor(m) : null;
  if (label) {
    realClick(label);
    await sleep(30);
    if (isOn(m)) return ok(text);
  }
  // Button groups without ARIA state: a class change is the only signal; with none, assume success.
  const tracksState =
    m instanceof HTMLInputElement || ["aria-pressed", "aria-checked", "aria-selected"].some((a) => m.hasAttribute(a));
  if (!tracksState) return ok(text);
  return m.className !== before ? ok(text) : { outcome: "failed", note: "Choice did not register" };
}

export async function fillCheckbox(h: FieldHandle, checked: boolean): Promise<FillResult> {
  if (isOn(h.el) !== checked) {
    clickChoice(h.el);
    await sleep(20);
    // Refused until its notice is read.
    if (checked && !isOn(h.el) && (await readNotices([h.el])) && !isOn(h.el)) {
      clickChoice(h.el);
      await sleep(20);
    }
  }
  return isOn(h.el) === checked
    ? ok(checked ? "checked" : "unchecked")
    : { outcome: "failed", note: "Checkbox did not toggle" };
}

/**
 * Reach exactly the target set; only unchecks boxes we checked ourselves (§14.4, §18.8), or with `exact` (the AI
 * review's answer for the whole group) any box outside it, such as opt-ins the page ticked by default.
 */
export async function fillCheckboxGroup(
  h: FieldHandle,
  texts: string[],
  checkedByUs: Set<Element>,
  exact = false,
): Promise<FillResult> {
  const want = new Set(texts.map((t) => indexOfText(h, t)));
  if (want.has(-1)) return { outcome: "failed", note: "Option not found" };
  for (const [i, m] of (h.members ?? []).entries()) {
    const on = isOn(m);
    if (want.has(i) && !on) {
      clickChoice(m);
      checkedByUs.add(m);
    } else if (!want.has(i) && on && (exact || checkedByUs.has(m))) {
      clickChoice(m);
      checkedByUs.delete(m);
    }
  }
  await sleep(20);
  const okAll = [...want].every((i) => isOn(h.members![i]));
  return okAll ? ok(texts.join(", ")) : { outcome: "failed", note: "Some boxes did not toggle" };
}
