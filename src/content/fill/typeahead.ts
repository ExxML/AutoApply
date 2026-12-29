// §14.6 typeahead: type, wait for suggestions, pick by safe local match or the AI.
import { NOT_LISTED, RE_NO_OPTIONS } from "../../shared/constants";
import { collapse, normalize } from "../../shared/normalize";
import { localMatch } from "../match/localMatch";
import type { FieldHandle } from "../scan/fields";
import {
  busy,
  busyNow,
  closeDropdown,
  controlledBy,
  controlsAncestorList,
  fetching,
  findOptionsContainer,
  listCombobox,
  openDropdown,
  optText,
  optionElements,
  PAGE_MAX_MS,
  settle,
  snapshot,
  submitSearch,
  ui5Host,
} from "./dropdown";
import { blur, focus, key, realClick, setNativeValue, sleep, typeText, waitFor } from "./events";
import { dateForms, parseDate, type FillResult } from "./native";
import { dropdownText, sameValue, shadowTags } from "./verify";
import { isVisible } from "../scan/visibility";

/** The pick a combobox shows beside its emptied search box: react-select's single value (Fontaine). */
export function shownBeside(input: HTMLElement): string {
  // Up to the question's label; not a screen-reader copy (select2 3.x keeps one beside its keyboard proxy).
  const question = (p: Element) =>
    [...p.querySelectorAll("label")].some((l) => !/offscreen|sr-only|visually-hidden/.test(l.className));
  let p = input.parentElement;
  for (let i = 0; i < 4 && p && !question(p); i++, p = p.parentElement) {
    const clone = p.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll('input,svg,script,style,[aria-live],[class*="placeholder" i],[class*="a11y" i]')
      .forEach((n) => n.remove());
    const t = collapse(clone.textContent ?? "");
    if (t) return t;
  }
  return shadowTags(input);
}

/** "BC" for British Columbia, "QC" for Quebec: a 2–3 letter code whose letters run in order from the name's first. */
export function abbreviates(code: string, name: string): boolean {
  const n = normalize(name);
  if (!/^[A-Z]{2,3}$/.test(code.trim()) || n.length <= 3) return false;
  const c = code.trim().toLowerCase();
  let j = 0;
  for (const ch of n) if (ch === c[j]) j++;
  return n[0] === c[0] && j === c.length;
}

const plainLists = (h: FieldHandle) => [...h.container.querySelectorAll<HTMLElement>("ul,ol")];

/** A box that suggests as it's typed in: a combobox, or a component hosting it that says so (UI5's ui5-input). */
const suggestBox = (input: HTMLElement) =>
  input.getAttribute("role") === "combobox" ||
  input.hasAttribute("aria-autocomplete") ||
  !!((input.getRootNode() as ShadowRoot).host as HTMLElement | undefined)?.hasAttribute("show-suggestions");

/**
 * A date box that opens a calendar (Eightfold's, a combobox like a list's): it keeps a date typed the way it reads
 * them once Enter is pressed, and empties any other on leaving ("08/2026"), when open.
 */
async function pickDate(input: HTMLInputElement, date: NonNullable<ReturnType<typeof parseDate>>): Promise<FillResult> {
  for (const v of dateForms(date)) {
    focus(input);
    realClick(input);
    setNativeValue(input, v);
    key(input, "Enter");
    await sleep(50);
    blur(input);
    await sleep(50);
    if (input.value) return { outcome: "ok", shown: input.value };
  }
  return { outcome: "flag", note: `Pick the date manually: ${dateForms(date)[0]}` };
}

export async function fillTypeahead(
  h: FieldHandle,
  query: string,
  intended: string,
  choose: (options: string[]) => Promise<number | null>,
): Promise<FillResult> {
  const input = (h.searchInput ?? h.el) as HTMLInputElement;
  // Not one the page refuses as it stands: text no pick put there (SuccessFactors' "State/Province is required" beside
  // Red Lantern Co's "British Columbia").
  const refused = input.getAttribute("aria-invalid") === "true";
  if (!refused && normalize(input.value) && normalize(input.value) === normalize(intended))
    return { outcome: "ok", shown: input.value };
  // Picked already: another click takes it off (SmartRecruiters' "Anglais / English", picked again by each review).
  if (!refused && normalize(intended) && ` ${normalize(shadowTags(input))} `.includes(` ${normalize(intended)} `))
    return { outcome: "ok", shown: intended };
  // The site's own code for the name, set by another pick: Oracle's city sets Province "BC", which lists no "British
  // Columbia" to type.
  if (abbreviates(input.value, intended)) return { outcome: "ok", shown: input.value };
  const date = input.getAttribute("aria-haspopup") === "dialog" ? parseDate(intended) : null;
  if (date) return pickDate(input, date);
  let typed = query || intended;
  const suggest = async () => {
    const before = snapshot();
    const idle = busyNow();
    const shown = new Set(plainLists(h).filter(isVisible));
    focus(input);
    // An input event with nothing to clear already opens some lists (select2 3.x), taking focus before we type.
    if (input.value) setNativeValue(input, "");
    await typeText(input, typed);
    if (h.searchInput) {
      submitSearch(input);
      // The list as it was, or emptied for the search, is no answer yet.
      await sleep(50);
      await waitFor(() => !fetching(h, idle), PAGE_MAX_MS);
    }
    // A plain list beside the box that shows up naming what was typed (legacy Greenhouse's place search).
    const word = normalize(typed).split(" ")[0];
    const plain = () =>
      plainLists(h).find(
        (l) => !shown.has(l) && isVisible(l) && optionElements(l).some((o) => normalize(optText(o)).includes(word)),
      ) ?? null;
    let c = await waitFor(() => findOptionsContainer(h, before) ?? plain(), 2000);
    // A slow suggestion search (Lever's location lookup) shows its spinner meanwhile: wait it out.
    if (!c && busy([h.container])) {
      await waitFor(() => findOptionsContainer(h, before) || !busy([h.container]), PAGE_MAX_MS);
      c = findOptionsContainer(h, before);
    }
    if (c) await settle(c);
    return c;
  };
  let reopen = suggest;
  let c = await suggest();
  // A place search may find nothing for "Vancouver, BC" and plenty for "Vancouver" (SmartRecruiters). An address
  // search finds "1234 56 Street Nelson", not the full address or its street alone (Teamtailor): street and city
  // first, then the first part.
  const parts = typed.split(",").map((p) => p.trim());
  const first = normalize(parts[0]).split(" ").slice(0, 2).join(" "); // "1234 56" lists as "1234 56 St"
  const lists = (box: HTMLElement | null) =>
    !!box && optionElements(box).some((o) => normalize(optText(o)).includes(first));
  for (const next of new Set([parts.length > 2 ? `${parts[0]} ${parts[1]}` : parts[0], parts[0]])) {
    if (next === typed.trim() || lists(c)) continue;
    // Closed first, so the reopened list reads as new.
    await closeDropdown(h, c);
    typed = next;
    c = await suggest();
  }
  // A country-only picker finds nothing for the city (Wonka's Ashby "Location" lists "Canada", not "Nelson").
  const places = intended.split(",").map((p) => p.trim());
  const country = places.length > 1 ? places[places.length - 1] : "";
  // Not a field asking the city: Oracle's City, slow to list "Nelson" in the hidden frame, listed "Canada Creek, NS".
  if (country && !/\bcity\b/i.test(h.desc.label) && normalize(country) !== normalize(typed) && !lists(c)) {
    await closeDropdown(h, c);
    typed = country;
    c = await suggest();
  }
  // A search answering "There were no results" (SuccessFactors' proficiency for "Native", told in a status region beside
  // its box): what was typed is no pick, though the box keeps it, so the widget's whole list is read instead, below
  // (Beginner · Intermediate · Fluent).
  const none = () =>
    [...h.container.querySelectorAll("[role=status],[aria-live]"), ...controlledBy([input]).filter(isVisible)].some(
      (n) => RE_NO_OPTIONS.test(collapse(n.textContent ?? "")),
    );
  if (h.desc.kind === "typeahead" && (c ? !optionElements(c).length : none())) {
    await closeDropdown(h, c);
    setNativeValue(input, "");
    c = null;
  }
  if (!c) {
    // A dropdown's search box only filters its list: text left there selects nothing.
    if (h.desc.kind === "dropdown") {
      setNativeValue(input, "");
      key(input, "Escape");
    } else if (ui5Host(h)) {
      // A UI5 box drops what matches none of its options on leaving: its whole list is read instead, below.
      setNativeValue(input, "");
    } else if (listCombobox(h)) {
      // SuccessFactors' keeps the text and submits no pick, its list slow to come for a form just drawn again.
      setNativeValue(input, "");
    } else if (input.value && suggestBox(input)) {
      // Its list unread, a suggest box can keep only what's picked or entered and clear typed text on leaving.
      // Enter enters it, as a person would. Untrusted, it submits no form.
      key(input, "Enter");
      await sleep(100);
    }
    blur(input);
    await sleep(50);
    if (input.value) return { outcome: "ok", shown: input.value, note: "No suggestion list; typed value" };
    // A list filtered by what's typed, naming ranges: Oracle's salary lists "$40,001 - $50,000", nothing for "41600".
    // Only a sure match there: the AI chose "Armstrong, BC" for Nelson off Oracle's unfiltered cities.
    const all = h.desc.kind === "typeahead" ? await openDropdown(h) : null;
    // Some widgets expose their own short list when no search is active (including nested screening comboboxes).
    // Match the requested answer against the whole list, e.g. "May 2028" against "2028 or later".
    const own = !!all && (all === ui5Host(h) || controlsAncestorList(input, all)) && optionElements(all).length <= 60;
    if (!all || (localMatch(intended, optionElements(all).map(optText)) === null && !own)) {
      const note = all && optionElements(all).length ? NOT_LISTED : "No suggestions appeared";
      await closeDropdown(h, all);
      return { outcome: "flag", note };
    }
    c = all;
    reopen = () => openDropdown(h);
  }
  let els = optionElements(c);
  let texts = els.map(optText);
  const q = normalize(typed);
  let i = localMatch(intended, texts);
  // Suggestions for an earlier keystroke may still show, the search for the whole query pending (select2's delay).
  if (i === null) {
    const stale = texts.join("\n");
    const box = c;
    if (await waitFor(() => box.isConnected && optionElements(box).map(optText).join("\n") !== stale, 600)) {
      await settle(box);
      els = optionElements(box);
      texts = els.map(optText);
      i = localMatch(intended, texts);
    }
  }
  if (i === null && texts.length === 1 && normalize(texts[0]).startsWith(q)) i = 0;
  if (i === null) i = await choose(texts);
  if (i === null || !els[i]) {
    await closeDropdown(h, c);
    return { outcome: "flag", note: `No suggestion matched "${intended}"` };
  }
  const want = texts[i];
  let el: HTMLElement | undefined = els[i];
  // The AI takes seconds to choose; another fill taking focus meanwhile closes the list, detaching the option.
  if (!el.isConnected || optText(el) !== want) {
    const again = await reopen();
    el = again ? optionElements(again).find((o) => optText(o) === want) : undefined;
    if (!el) {
      await closeDropdown(h, again);
      blur(input);
      return { outcome: "failed", note: `Could not select "${want}"` };
    }
  }
  const open = input.getAttribute("aria-expanded") === "true";
  realClick(el);
  await sleep(40);
  // Our click closed the list while the box keeps only the pick's leading part: Oracle's city shows "Nelson" for
  // "Nelson, BC", its postal code "V1A 2B3" for "V1A 2B3, Nelson, BC".
  const leading = () =>
    open &&
    input.getAttribute("aria-expanded") === "false" &&
    !!input.value &&
    normalize(want).startsWith(normalize(input.value));
  // A place pick may look up its details before the box shows it (Teamtailor's address, ~1.5 s).
  if (
    h.desc.kind !== "dropdown" &&
    normalize(input.value) === normalize(typed) &&
    normalize(want) !== normalize(typed) &&
    !leading()
  )
    await waitFor(() => normalize(input.value) !== normalize(typed), 3000);
  const kept = leading();
  blur(input);
  // A dropdown's search box empties once an option is picked; the widget shows the pick.
  if (h.desc.kind === "dropdown")
    return sameValue(want, dropdownText(h), "contains")
      ? { outcome: "ok", shown: want }
      : { outcome: "mismatch", note: `Expected "${want}", shows "${dropdownText(h)}"` };
  const v = normalize(input.value || h.el.textContent || shownBeside(input));
  // A multi-pick shows each pick as a chip beside its box, which keeps the typed text until left (Oracle's Preferred
  // Location): the chip says it took, and another click would only take it off again.
  const chip = () =>
    [...h.container.querySelectorAll<HTMLElement>("li,[role=listitem]")].some(
      (e) =>
        !c!.contains(e) && !e.closest("[role=listbox],[role=option]") && normalize(e.innerText) === normalize(want),
    );
  // Our own query left in the box ("Nelson" of "Nelson, BC") means the pick did not register.
  const picked =
    kept || v.includes(normalize(want)) || (normalize(want).includes(v) && v !== normalize(typed)) || chip();
  if (!v) return { outcome: "failed", note: `Expected "${want}", but the selection was cleared` };
  return picked
    ? { outcome: "ok", shown: want }
    : { outcome: "mismatch", note: `Expected "${want}", shows "${input.value}"` };
}
