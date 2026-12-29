// §14 fill dispatcher: picks the right strategy per kind; dropdowns/typeaheads run strictly one at a time.
import { RE_HEARD_Q, RE_JOB_BOARD, commonHeardIndex } from "../../shared/constants";
import { normalize } from "../../shared/normalize";
import type { DocumentMeta } from "../../shared/types";
import { localMatch, localMatchAll } from "../match/localMatch";
import type { FieldHandle } from "../scan/fields";
import { hiddenSince } from "../scan/traps";
import { nativeOptions } from "../scan/widgets";
import { fillDropdown, harvestOptions, searchOptions } from "./dropdown";
import { holdScroll, sleep, waitFor } from "./events";
import { accepts, compatibleDoc, documentFits, fillFile, resumeAndTranscript } from "./file";
import {
  clearValue,
  fillCheckbox,
  fillCheckboxGroup,
  fillContentEditable,
  fillRadio,
  fillSelect,
  fillText,
  type FillResult,
} from "./native";
import { fillTypeahead } from "./typeahead";

export type { FillResult };

export type FillOp =
  | { type: "text"; value: string }
  /** `exact`: these and no others (the review's answer): boxes the page ticked itself are unticked too. */
  | { type: "options"; texts: string[]; exact?: boolean }
  | { type: "intended"; answer: string; query?: string }
  | { type: "checked"; value: boolean }
  | { type: "file"; documentId: string }
  /** Empties a text box or native select. */
  | { type: "clear" };

export interface EngineDeps {
  documents: DocumentMeta[];
  getDocument(id: string): Promise<{ meta: DocumentMeta; base64: string } | null>;
  /** AI fallback (chooseOptions) for options discovered late. */
  choose(h: FieldHandle, intended: string, options: string[]): Promise<number[] | null>;
  checkedByUs: Set<Element>;
  harvested: Map<string, string[]>;
  signal: AbortSignal;
}

/** A list whose label says to take its "Other" when the answer isn't on it. */
const RE_PICK_OTHER = /\b(select|choose|pick)\s+["“']?other\b/i;

// Remote lists can page very slowly (EA skills: 3 options per request); past this, searching beats paging.
const HARVEST_MS = 3000;
let chain: Promise<unknown> = Promise.resolve();

/**
 * Ashby saves each answer in its own request and keeps only the last of overlapping ones (submitting then reports
 * "Missing entry" for answers it showed as given). pageTimers.ts counts its requests in flight on the page; the next
 * fill waits for them.
 */
async function savesDone() {
  const root = document.documentElement;
  if (!root.hasAttribute("data-autoapply-net")) return;
  await sleep(50); // a save may start a moment after the change that causes it
  await waitFor(() => root.getAttribute("data-autoapply-net") === "0", 3000);
}

export function fill(h: FieldHandle, op: FillOp, deps: EngineDeps): Promise<FillResult> {
  const run = () =>
    deps.signal.aborted
      ? Promise.resolve<FillResult>({ outcome: "flag", note: "Stopped" })
      : // The page may have hidden it since the scan read it.
        h.el.isConnected && hiddenSince(h)
        ? Promise.resolve<FillResult>({ outcome: "flag", note: "Hidden from people: left as it was" })
        : dispatch(h, op, deps).finally(savesDone);
  // One at a time: every fill moves focus, and a widget left mid-search closes when focus leaves it (Ashby's location
  // emptied while its date picker opened). Text fills take milliseconds, so the queue costs little.
  return serial(run);
}

/** Runs `fn` after every queued fill or harvest (one focus owner and one popup open at a time). */
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const held = () => holdScroll(fn);
  const p = chain.then(held, held);
  chain = p.catch(() => undefined);
  return p;
}

const flag = (note: string): FillResult => ({ outcome: "flag", note });
const KIND_NAMES = {
  resume: "résumé",
  cover_letter: "cover letter",
  transcript: "transcript",
  other: "document",
} as const;
const answerOf = (op: FillOp) =>
  op.type === "intended"
    ? op.answer
    : op.type === "text"
      ? op.value
      : op.type === "options"
        ? op.texts.join(" | ")
        : "";

/** Option texts for an op against a known option list (local, safe matching only). */
function textsFor(op: FillOp, options: string[]): string[] | null {
  if (op.type === "options") {
    const known = op.texts.filter((t) => options.some((o) => normalize(o) === normalize(t)));
    return known.length === op.texts.length ? op.texts : null;
  }
  const idx = localMatchAll(answerOf(op), options);
  return idx ? idx.map((i) => options[i]) : null;
}

/**
 * A native select too long to send to the AI (Lever: 3,300 schools): match its options locally, else let the AI
 * choose among the few that contain the search query. A school on neither (Honda's list is of US ones) is its "Other".
 */
async function longSelectTexts(h: FieldHandle, op: FillOp, deps: EngineDeps): Promise<string[] | null> {
  const options = nativeOptions(h.el as HTMLSelectElement, Infinity)?.texts ?? [];
  const local = textsFor(op, options);
  if (local) return local;
  const q = normalize((op.type === "intended" && op.query) || answerOf(op));
  const found = q ? options.filter((o) => normalize(o).includes(q)) : [];
  const school = /\b(school|college|university|institution)\b/i.test(h.desc.label);
  // Else its words apart: Trane lists "Computer Science" as "Computer and Information Science". Not a school's, whose
  // extra word is another school ("Northern").
  const words = q.split(" ").filter((w) => !/^(of|and|the|in|for|at)$/.test(w));
  if (!found.length && !school && words.length > 1)
    found.push(...options.filter((o) => words.every((w) => normalize(o).split(" ").includes(w))));
  const hits = found.slice(0, 50);
  const idx = hits.length ? await deps.choose(h, answerOf(op), hits) : null;
  if (idx?.length) return idx.map((i) => hits[i]);
  if (!school) return null;
  const other = options.filter((o) => /^(other|not listed)\b.{0,30}$/i.test(o.trim()));
  return other.length === 1 ? other : null;
}

async function dispatch(h: FieldHandle, op: FillOp, deps: EngineDeps): Promise<FillResult> {
  // Awaited, so a strategy's rejection (a refused click) fails this field instead of the whole fill.
  try {
    return await dispatchKind(h, op, deps);
  } catch (e) {
    return { outcome: "failed", note: (e as Error).message };
  }
}

/**
 * The review's several picks, joined with " | ", in a list known only by searching it (Workday's Skills): each by
 * itself, those not listed left out. Typed whole, BiblioCommons' took "JavaScript | TypeScript | …" as one new skill.
 * Null when none is listed: an option's own text can hold a "|".
 */
async function pickSeveral(h: FieldHandle, answer: string): Promise<FillResult | null> {
  // Shortest first: with "JavaScript" picked, "Java" would read as shown already.
  const parts = [...new Set(answer.split(" | "))].sort((a, b) => a.length - b.length);
  if (parts.length < 2) return null;
  const shown: string[] = [];
  for (const p of parts) if ((await fillDropdown(h, [p])).outcome === "ok") shown.push(p);
  return shown.length ? { outcome: "ok", shown: shown.join(", ") } : null;
}

/** react-select's box of several picks, marked only on its value container. */
const SEVERAL = "[class*='value-container--is-multi']";

/**
 * Several answers in a suggestion box that takes them one by one, beside the picks it shows and no longer lists. Typed
 * whole, ADP's "Select all that apply" took the first of them, and each review of the rest found it "not among its
 * options". Null when the box takes one, or an option's own text holds the comma.
 */
async function typeSeveral(
  h: FieldHandle,
  answer: string,
  pick: (answer: string, options: string[]) => Promise<number | null>,
): Promise<FillResult | null> {
  const box = h.el.closest(SEVERAL);
  const parts = [...new Set(answer.split(/ \| |[,;] /).map((p) => p.trim()))].filter(Boolean);
  if (!box || parts.length < 2) return null;
  const has = (p: string) =>
    [...box.querySelectorAll("[class*='multi-value__label']")].some(
      (c) => normalize(c.textContent ?? "") === normalize(p),
    );
  if (!answer.includes(" | ") && !parts.some(has)) {
    const whole = await fillTypeahead(h, answer, answer, async (o) => localMatch(answer, o));
    if (has(answer)) return whole;
  }
  const shown: string[] = [];
  for (const p of parts)
    if (has(p) || (await fillTypeahead(h, p, p, (o) => pick(p, o))).outcome === "ok") shown.push(p);
  return shown.length ? { outcome: "ok", shown: shown.join(", ") } : null;
}

async function dispatchKind(h: FieldHandle, op: FillOp, deps: EngineDeps): Promise<FillResult> {
  const kind = h.desc.kind;
  if (op.type === "clear") return clearValue(h);
  switch (kind) {
    case "text":
    case "email":
    case "tel":
    case "url":
    case "number":
    case "date":
    case "month":
    case "textarea":
      return fillText(h, answerOf(op));
    case "contenteditable":
      return fillContentEditable(h, answerOf(op));
    case "checkbox":
      return op.type === "checked" ? fillCheckbox(h, op.value) : flag("Needs your confirmation");
    case "select":
    case "multiselect":
    case "radio_group":
    case "checkbox_group": {
      const texts = h.desc.options ? textsFor(op, h.desc.options) : await longSelectTexts(h, op, deps);
      if (!texts) return flag(`Suggested: ${answerOf(op)}`);
      if (kind === "radio_group") return fillRadio(h, texts[0]);
      if (kind === "checkbox_group")
        return fillCheckboxGroup(h, texts, deps.checkedByUs, op.type === "options" && !!op.exact);
      return fillSelect(h, kind === "select" ? texts.slice(0, 1) : texts);
    }
    case "dropdown": {
      let options = h.desc.options ?? deps.harvested.get(h.id) ?? null;
      if (op.type === "options")
        return fillDropdown(h, op.texts, undefined, (op.exact && h.desc.multiple && options) || undefined);
      if (!options) {
        const several = await pickSeveral(h, answerOf(op));
        if (several) return several;
        // Fast path: the intended answer is usually an exact option (scrolls virtualized lists to it).
        const direct = await fillDropdown(h, [answerOf(op)]);
        if (direct.outcome === "ok") return direct;
        options = await harvestOptions(h, HARVEST_MS);
        if (options) deps.harvested.set(h.id, options);
      }
      if (!options) {
        // Search by the short query: Greenhouse's places search for the full "Nelson, British Columbia, Canada"
        // lists only "Fort Nelson, …".
        const query = (op.type === "intended" && op.query) || answerOf(op);
        // Not on its list: the "Other" its label asks for then (iCIMS: "School (If not applicable, select Other)").
        const other = RE_PICK_OTHER.test(h.desc.label);
        if (h.searchInput) {
          const r = await fillTypeahead(h, query, answerOf(op), (o) =>
            deps.choose(h, answerOf(op), o).then((r) => r?.[0] ?? null),
          );
          if (r.outcome !== "flag" || !other) return r;
          return fillTypeahead(h, "Other", "Other", async (o) => localMatch("Other", o));
        }
        // Too long to harvest (remote paging): choose among what its popup search finds instead.
        options = await searchOptions(h, query);
        if (!options && other) {
          const pick = (await searchOptions(h, "Other"))?.find((o) => /^other\b/i.test(o.trim()));
          if (pick) return fillDropdown(h, [pick]);
        }
        if (!options) return flag(`Suggested: ${answerOf(op)}`);
      }
      let texts = textsFor(op, options);
      // How they heard, under one of the listed categories (Workday's "Job Board" › "LinkedIn"): its search finds it.
      if (!texts && op.type === "intended" && h.searchInput && RE_HEARD_Q.test(h.desc.label)) {
        const found = await fillDropdown(h, [answerOf(op)]);
        if (found.outcome === "ok") return found;
      }
      // A flat list naming only the category (Sun Life's "Job Board" for LinkedIn): the AI chooser won't make the leap.
      if (!texts && !h.searchInput && RE_HEARD_Q.test(h.desc.label) && RE_JOB_BOARD.test(answerOf(op))) {
        const boards = options.filter((o) => /\bjob ?(boards?|sites?)\b/i.test(o));
        if (boards.length === 1) texts = boards;
      }
      // Else a common plain answer, not the AI chooser: how they heard hardly sways a hire, so it is never flagged.
      const common = !texts && RE_HEARD_Q.test(h.desc.label) ? commonHeardIndex(options, answerOf(op)) : -1;
      if (common >= 0) texts = [options[common]];
      if (!texts) {
        const idx = await deps.choose(h, answerOf(op), options);
        texts = idx?.length ? idx.map((i) => options[i]) : null;
      }
      // Where they live, on a list without the place: its one catch-all (Signifyd's UK regions: "Other"; Found
      // Energy's US states: "Not a current US resident"). The chooser found nothing for "Nelson, British Columbia".
      if (!texts && /\b(locat\w*|resid\w*|live|based)\b/i.test(h.desc.label)) {
        const elsewhere = options.filter((o) =>
          /^(other\b|outside\b|international\b|none of the above|not (a )?(current )?[\w. ]{0,20}resident)/i.test(
            o.trim(),
          ),
        );
        if (elsewhere.length === 1) texts = elsewhere;
      }
      if (!texts) return flag(`Suggested: ${answerOf(op)}`);
      return fillDropdown(h, h.desc.multiple ? texts : texts.slice(0, 1), answerOf(op));
    }
    case "typeahead": {
      const answer = answerOf(op);
      const query = op.type === "intended" ? op.query || answer : answer;
      const pick = async (a: string, o: string[]) => localMatch(a, o) ?? (await deps.choose(h, a, o))?.[0] ?? null;
      const several = await typeSeveral(h, answer, pick);
      if (several) return several;
      const r = await fillTypeahead(h, query, answer, (o) => pick(answer, o));
      // How they heard, with no option for it ("Company website" on 1Password's list, which lists only as you type).
      if (r.outcome === "flag" && RE_HEARD_Q.test(h.desc.label) && normalize(answer) !== "other")
        return fillTypeahead(h, "Other", "Other", async (o) => localMatch("Other", o));
      return r;
    }
    case "file": {
      if (op.type !== "file") return flag("Upload the file manually");
      const meta = deps.documents.find((d) => d.id === op.documentId);
      if (!meta) return flag("Document not found");
      // Every upload passes here (profile documents, the AI's and the review's picks, tailored and written ones).
      if (!documentFits(h, meta.kind))
        return flag(`Not a place for your ${KIND_NAMES[meta.kind]}: upload the right file`);
      const doc = compatibleDoc(meta, deps.documents, h.desc.accept);
      if (!doc) return flag(`No uploaded file matches ${h.desc.accept}`);
      const data = await deps.getDocument(doc.id);
      if (!data) return flag("Document not found");
      const r = await fillFile(h, data.meta, data.base64);
      // The transcript after the résumé, where one upload takes both.
      const transcript =
        r.outcome === "ok" && meta.kind === "resume" && resumeAndTranscript(h)
          ? deps.documents.find((d) => d.kind === "transcript" && accepts(h.desc.accept, d))
          : undefined;
      const more = transcript && !h.container.textContent?.includes(transcript.fileName);
      const second = more ? await deps.getDocument(transcript.id) : null;
      if (second) {
        const t = await fillFile(h, second.meta, second.base64);
        if (t.outcome !== "ok") return t;
      }
      return { ...r, docId: doc.id };
    }
  }
}
