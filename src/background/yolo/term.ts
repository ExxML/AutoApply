// Whether a posting's work term falls outside the candidate's availability, for YOLO to skip it. A wrong skip costs more
// than a wasted application, so whatever isn't clearly read as a conflict counts as none.
import { MONTH_NAMES, monthNumber, monthSet } from "../../shared/availability";
import type { Profile } from "../../shared/profileSchema";
import { todayIso } from "../../shared/time";
import type { Yolo } from "../../shared/yolo";
import { RE_INTERN_TITLE } from "../services/mapFields";
import { MONTH, overlaps, readTerms, SEASON, some, type Reading, type Term } from "./termText";

// ---------- the candidate's side ----------

export interface Free {
  /** Whether the candidate can work in a month. */
  in: (month: number) => boolean;
  partly: Yolo["partialAvailability"];
}

/** When the candidate is free; null when nothing is to be filtered: turned off, no availability set, or none usable. */
export function whenFree(
  profile: Pick<Profile, "coop" | "preferences">,
  y: Pick<Yolo, "skipOutsideAvailability" | "partialAvailability">,
): Free | null {
  const { earliestStartDate: from, availableUntil: to } = profile.preferences;
  const set = monthSet(profile);
  if (!y.skipOutsideAvailability || (!from && !to && !set)) return null;
  // Not an ISO date (an import's "Fall"): no month to compare.
  if ([from, to].some((d) => d && !/^\d{4}-(0\d|1[0-2])/.test(d))) return null;
  // A window that is over or ends before it starts would skip every job.
  if (to && (to < todayIso() || (from && to < from))) return null;
  const first = from ? monthNumber(from) : -Infinity;
  const last = to ? monthNumber(to) : Infinity;
  return { in: (m) => m >= first && m <= last && (!set || set.has(m % 12)), partly: y.partialAvailability };
}

function readingFits(r: Reading, free: Free): boolean {
  if (!some(r.from, r.to, free.in)) return false;
  // A month's grace: a start is often a few weeks off, or can be moved that much.
  if (free.partly === "start") return free.in(r.start) || free.in(r.start + 1);
  return free.partly !== "skip" || !some(r.start, r.end, (m) => !free.in(m));
}

/**
 * "in": one of the terms fits however it is read. "out": none does in any reading. A posting still open whose terms are
 * all over was never updated: its real dates are unknown.
 */
export function verdict(terms: Term[], free: Free): "in" | "out" | "maybe" {
  const now = monthNumber(todayIso());
  const fits = terms.filter((t) => t.some((r) => r.to >= now)).map((t) => t.map((r) => readingFits(r, free)));
  if (fits.some((f) => f.every(Boolean))) return "in";
  return fits.length && fits.every((f) => !f.some(Boolean)) ? "out" : "maybe";
}

// ---------- the posting's side ----------

/** Where summer is in December: a season there is another half of the year. */
const RE_SOUTH =
  /\b(australia|new zealand|south africa|argentina|chile|brazil|brasil|uruguay|sydney|melbourne|brisbane|perth|adelaide|canberra|auckland|wellington|christchurch|johannesburg|cape town|s[aã]o paulo|buenos aires)\b/i;

const RE_DATED = new RegExp(
  String.raw`\b(?:${MONTH}|${SEASON}|20\d\d)\b|\b(?:\d{1,2}|one|two|three|four|five|six|eight|twelve|sixteen)[\s-]*(?:months?|weeks?)\b|\b(?:start(?:ing)? date|flexible|negotiable|rolling|year[- ]round|work terms?|cohorts?|renew(?:al|able)|extensions?|be extended)\b`,
  "g",
);
/** Text kept around a date: enough to say what it is the date of. */
const AROUND = 110;
/** A posting with more dates than this isn't one term's. */
const MAX_PARTS = 20;

/** The parts of a description that mention dates, seasons or lengths; null when there are too many to read. */
export function datedParts(text: string): string[] | null {
  const parts: string[] = [];
  for (const line of text.split(/\n+|(?<=[.!?])\s+(?=[A-Z•])|\s*[•·▪]\s*/)) {
    let cut: [number, number] | undefined;
    const add = () => cut && parts.push(line.slice(...cut).trim());
    for (const m of line.matchAll(RE_DATED)) {
      const from = m.index < AROUND ? 0 : line.indexOf(" ", m.index - AROUND) + 1;
      const last = line.indexOf(" ", m.index + m[0].length + AROUND);
      const to = last < 0 ? line.length : last;
      if (cut && from <= cut[1]) cut[1] = to;
      else {
        add();
        cut = [from, to];
      }
    }
    add();
  }
  const once = [...new Set(parts)];
  return once.length > MAX_PARTS ? null : once;
}

/** What the AI says of a posting's dated parts: those stating this job's term, and whether other dates are open too. */
export type AskTerm = (title: string, parts: string[]) => Promise<{ term: number[]; open: boolean }>;

const monthName = (m: number) => `${MONTH_NAMES[((m % 12) + 12) % 12].slice(0, 3)} ${Math.floor(m / 12)}`;
/** The dates as the user sees them: "Jan 2027 – Apr 2027". */
const termNames = (terms: Term[]) =>
  [...new Set(terms.map(([r]) => (r.start === r.end ? `from ${monthName(r.start)}` : `${monthName(r.start)} – ${monthName(r.end)}`)))].join(", "); // prettier-ignore

export interface Outside {
  term: Term[];
  reason: string;
}
const outside = (term: Term[], quote = ""): Outside => ({
  term,
  reason: `Outside your availability (${termNames(term)})${quote && `: “${quote.length > 200 ? `${quote.slice(0, 199)}…` : quote}”`}`,
});

/** A title whose own dates, each with its year, all fall outside. */
export function titleOutside(title: string, place: string, free: Free | null): Outside | null {
  if (!free || RE_SOUTH.test(`${title} ${place}`)) return null;
  const terms = readTerms(title, { titled: true, intern: RE_INTERN_TITLE.test(title) });
  return terms && verdict(terms, free) === "out" ? outside(terms) : null;
}

/** The same for a posting the run has open: its title, then its description. `ask` is called only if it may be skipped. */
export async function postingOutside(
  job: { title: string; place: string; text: string; posted?: number },
  free: Free,
  ask: AskTerm,
): Promise<{ outside: Outside | null; asked: boolean }> {
  const { title, text, posted } = job;
  const no = { outside: null, asked: false };
  if (RE_SOUTH.test(`${title} ${job.place || text}`)) return no;
  const byTitle = { titled: true, intern: RE_INTERN_TITLE.test(title) };
  const dated = readTerms(title, byTitle);
  const byDates = verdict(dated ?? [], free);
  if (byDates !== "maybe") return { ...no, outside: byDates === "out" ? outside(dated!) : null };
  // No description read: it might have named a year, or other terms.
  if (!text.trim()) return no;
  // With no year, a title's dates tell only the months.
  const titled = dated ?? readTerms(title, { ...byTitle, year: new Date().getUTCFullYear() });
  const parts = datedParts(text);
  if (!titled || !parts) return no;

  // Unless the description names one, the posting date tells which year.
  const guessed = dated || parts.some((p) => /20\d\d/.test(p)) ? null : readTerms(title, { ...byTitle, posted });
  const guess = guessed && verdict(guessed, free) === "out" ? outside(guessed) : null;
  if (!parts.length) return { ...no, outside: guess };
  const years = new Set(title.match(/\b20\d\d\b/g));
  const about = { intern: byTitle.intern, year: years.size === 1 ? Number([...years][0]) : undefined, posted };
  const read = (ps: string[]) => readTerms(ps.join("\n"), about);
  const judge = (ps: string[]) => verdict(read(ps) ?? [], free);
  // A start may have its length in another sentence.
  const lengths = parts.filter((p) => read([p])?.length === 0);
  if (!guess && !parts.some((p) => judge([p]) === "out" || judge([p, ...lengths]) === "out")) return no;

  const { term, open } = await ask(title, parts);
  const kept = { outside: null, asked: true };
  const chosen = [...new Set(term)].flatMap((i) => parts[i] ?? []);
  const terms = open ? null : read(chosen);
  if (terms?.length === 0) return { ...kept, outside: guess };
  if (!terms || judge(chosen) !== "out") return kept;
  // Dates that may fit, in a sentence the AI left out, are doubt enough.
  const mayFit = (p: string) => read([p])?.some((t) => t.some((r) => readingFits(r, free)));
  if (parts.some((p) => !chosen.includes(p) && mayFit(p))) return kept;
  // The title and the description must name the same term.
  if (titled.length && !terms.every((t) => titled.some((n) => overlaps(n, t, !dated)))) return kept;
  return { ...kept, outside: outside(terms, chosen.find((p) => read([p])?.length) ?? chosen[0]) };
}
