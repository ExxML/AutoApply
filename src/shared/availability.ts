// When the candidate can intern: the Profile's months, lengths and dates read together. The answers and the settings
// page's warnings share these, so a warning never disagrees with what gets answered.
import type { Profile } from "./profileSchema";
import { todayIso } from "./time";

interface Availability {
  coop: Profile["coop"];
  preferences: Pick<Profile["preferences"], "earliestStartDate" | "availableUntil">;
}

export const MONTH_NAMES = [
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
export const monthsText = (n: number) => `${n} month${n === 1 ? "" : "s"}`;
export const LENGTHS = Array.from({ length: 24 }, (_, i) => monthsText(i + 1));
export const ALL = "All";

const MONTH = `(${MONTH_NAMES.map((n) => (n === "September" ? "sep(?:t(?:ember)?)?" : `${n.slice(0, 3)}(?:${n.slice(3)})?`)).join("|")})`;
const RE_MONTH = new RegExp(String.raw`\b${MONTH}\b`, "gi");
const RE_SPAN = new RegExp(
  String.raw`\b${MONTH}\b\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?\b)?(?:,?\s*(20\d\d))?\s*(?:[-–—]|\b(?:to|through|until)\b)\s*${MONTH}\b(?:\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?\b)?,?\s*(20\d\d))?`,
  "gi",
);
const SEASONS: [RegExp, number, number][] = [
  [/\bwinter\b/i, 0, 3],
  [/\bspring\b/i, 0, 4],
  [/\bsummer\b/i, 4, 7],
  [/\b(fall|autumn)\b/i, 8, 11],
];
const indexOf = (name: string) =>
  MONTH_NAMES.findIndex((m) => m.slice(0, 3) === name.slice(0, 3).replace(/^./, (c) => c.toUpperCase()));
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => (from + i) % 12);

/** The months of each range a text names: "Winter (January - May)", "Sep 2027 to Apr 2028". 0 is January. */
export function monthSpans(text: string): number[][] {
  return [...text.matchAll(RE_SPAN)].map(([, a, y1, b, y2]) => {
    const from = indexOf(a.toLowerCase());
    const to = indexOf(b.toLowerCase()) + (y1 && y2 ? 12 * (Number(y2) - Number(y1)) : 0);
    return run(from, to < from ? to + 12 : Math.min(to, from + 11));
  });
}

const isAll = (s: string) => /^(all|any)( ?(times?|terms?|months?|lengths?))?$/i.test(s.trim());
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Typed-in terms from before the month picker ("Jan–Apr 2027", "Summer") as months; what can't be read is kept. */
export function readMonths(v: unknown): unknown {
  if (!strings(v)) return v;
  if (v.some(isAll)) return [ALL];
  const found = new Set<number>();
  const rest = v.filter((s) => {
    const named = [
      ...monthSpans(s).flat(),
      ...[...s.replace(RE_SPAN, " ").matchAll(RE_MONTH)].map((m) => indexOf(m[1].toLowerCase())),
    ];
    const months = named.length ? named : SEASONS.flatMap(([re, a, b]) => (re.test(s) ? run(a, b) : []));
    months.forEach((m) => found.add(m));
    return !months.length;
  });
  return found.size === 12 ? [ALL] : [...MONTH_NAMES.filter((_, i) => found.has(i)), ...new Set(rest)];
}

/** Typed-in lengths ("8-month", "4 to 8 months", "1 year") as "N months"; what can't be read is kept. */
export function readLengths(v: unknown): unknown {
  if (!strings(v)) return v;
  if (v.some(isAll)) return [ALL];
  const found = new Set<number>();
  const rest = v.filter((s) => {
    const m = /^(\d{1,2})(?:\s*(-|–|—|to|or|\/)\s*(\d{1,2}))?[-\s]*(months?|years?)?(?: terms?)?$/i.exec(s.trim());
    if (!m || !Number(m[1])) return true;
    const unit = /^y/i.test(m[4] ?? "") ? 12 : 1;
    const [a, b] = [Number(m[1]) * unit, Number(m[3] ?? m[1]) * unit];
    if (/^(or|\/)$/i.test(m[2] ?? "")) found.add(a).add(b);
    else if (b < a) return true;
    else for (let n = a; n <= b; n++) found.add(n);
    return false;
  });
  return [...[...found].sort((a, b) => a - b).map(monthsText), ...new Set(rest)];
}

/** The months the candidate can intern in (0 is January); null when any month will do. */
export function monthSet(profile: Pick<Profile, "coop">): Set<number> | null {
  const months = profile.coop.availableMonths.map((m) => MONTH_NAMES.indexOf(m)).filter((i) => i >= 0);
  return months.length ? new Set(months) : null;
}

/** Whether every month given (counted from January, or as year × 12 + month) is one the candidate can intern in. */
export function monthsAllowed(profile: Profile, months: number[]): boolean {
  const set = monthSet(profile);
  return !set || months.every((m) => set.has(m % 12));
}

/** The lengths to rank: the accepted ones, or each of the 24 under All. */
export const acceptedLengths = ({ acceptableTermLengths: said }: Profile["coop"]): string[] =>
  said.some(isAll) ? LENGTHS : LENGTHS.filter((l) => said.includes(l));

/** How good a length in months is by the candidate's preference: less is better. Unranked ones last, longest first. */
export function lengthRank({ preferredTermLength: mode, termLengthRanking }: Profile["coop"]): (m: number) => number {
  const order = mode === "ranking" ? termLengthRanking.map((l) => parseInt(l)) : [];
  return (m) => (mode === "shortest" ? m : order.includes(m) ? order.indexOf(m) : 1000 - m);
}

/** "How long are you available?" gets the longest accepted length, whichever the candidate would rather. */
export const asksMost = (label: string) => /\bavailab/i.test(label) && !/\bprefer/i.test(label);

/**
 * The accepted lengths there is time for, in months, best first; null when none are set.
 * shortcut: All is 1 to 24 months, add longer ones if a form ever offers only those.
 */
export function lengthsBestFirst(profile: Availability): number[] | null {
  const accepted = acceptedLengths(profile.coop).map((l) => parseInt(l));
  if (!accepted.length) return null;
  const cap = availableMonths(profile);
  const rank = lengthRank(profile.coop);
  return accepted.filter((m) => !(m > cap)).sort((a, b) => rank(a) - rank(b));
}

/** The co-op section as the AI gets it: the lengths in order (SCREENING_POLICY), not the settings that order them. */
export function coopForAi(profile: Availability): Partial<Profile["coop"]> & { internshipLengthsBestFirst?: string[] } {
  const { acceptableTermLengths: accepted, preferredTermLength: mode, termLengthRanking: _, ...coop } = profile.coop;
  const lengths = lengthsBestFirst(profile);
  if (!lengths) return coop;
  const cap = availableMonths(profile);
  // Not all 24 from the longest: a box would get "24 months" for want of an end date.
  const any = !mode && accepted.some(isAll) && lengths.length;
  const said = any ? [cap <= 24 ? `any, up to ${monthsText(cap)}` : "any"] : lengths.map(monthsText);
  return { ...coop, internshipLengthsBestFirst: said.length ? said : ["none"] };
}

/** An ISO date's year × 12 + month. */
export const monthNumber = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
const isoDay = (month: number, day: number) =>
  new Date(Date.UTC(Math.floor(month / 12), month % 12, day)).toISOString().slice(0, 10);
/** Every month from one to another, both included. */
export const monthsBetween = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

export interface Window {
  from: string;
  /** Null when open-ended. */
  to: string | null;
}

/** The last day counts, and a term may start or end a few days off: May 4 to Aug 31 is four months. */
const SLACK_DAYS = 4;

/** Whole months in a window; NaN when a date is invalid. */
function monthsIn({ from, to }: Window): number {
  if (to === null) return Infinity;
  const end = new Date(Date.parse(to) + SLACK_DAYS * 864e5);
  const [y, m, d = 1] = from.split("-").map(Number);
  const months = (end.getUTCFullYear() - y) * 12 + end.getUTCMonth() + 1 - m;
  return Math.max(0, months - (end.getUTCDate() < d ? 1 : 0));
}

/**
 * The longest stretch the candidate can intern for: from the earliest start (or today) to available-until, within
 * the selected months.
 */
export function longestWindow(profile: Availability): Window {
  const { earliestStartDate, availableUntil } = profile.preferences;
  const today = todayIso();
  const from = earliestStartDate && earliestStartDate > today ? earliestStartDate : today;
  const to = availableUntil || null;
  const set = monthSet(profile);
  const first = monthNumber(from);
  // Selected months repeat yearly, so two years hold the longest stretch.
  const last = Math.min(to ? monthNumber(to) : Infinity, first + 23);
  if (!set || Number.isNaN(first) || Number.isNaN(last)) return { from, to };
  let best: Window = { from, to: from };
  let start: string | null = null;
  for (let m = first; m <= last; m++) {
    if (!set.has(m % 12)) {
      start = null;
      continue;
    }
    start ??= m === first ? from : isoDay(m, 1);
    const monthEnd = isoDay(m + 1, 0);
    const w = { from: start, to: to && to < monthEnd ? to : monthEnd };
    if (monthsIn(w) > monthsIn(best)) best = w;
  }
  return best;
}

/** Months in the longest window; Infinity without an end, NaN when a date is invalid. */
export const availableMonths = (profile: Availability): number => monthsIn(longestWindow(profile));

const and = (items: string[]) => new Intl.ListFormat("en").format(items);
const day = (d: string) =>
  new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const MONTHS = "coop.availableMonths";
const LENGTH = "coop.acceptableTermLengths";
const FROM = "preferences.earliestStartDate";
const TO = "preferences.availableUntil";

/** Where the four availability settings contradict each other: messages by the path of each setting involved. */
export function availabilityWarnings(profile: Profile): Partial<Record<string, string[]>> {
  const { earliestStartDate: from, availableUntil: to } = profile.preferences;
  const out: Partial<Record<string, string[]>> = {};
  const warn = (path: string, text: string) => (out[path] ??= []).push(text);
  if ([from, to].some((d) => d && Number.isNaN(Date.parse(d)))) return out;
  const today = todayIso();
  if (from && to && to < from) {
    warn(FROM, `This is after Available until (${day(to)}).`);
    warn(TO, `This is before Earliest start date (${day(from)}).`);
    return out;
  }
  if (to && to < today) {
    warn(TO, "This date has passed, so availability questions are answered No.");
    return out;
  }
  const set = monthSet(profile);
  if (set && from >= today && !set.has(monthNumber(from) % 12)) {
    const month = MONTH_NAMES[monthNumber(from) % 12];
    warn(MONTHS, `Earliest start date (in Preferences) is ${day(from)}, but ${month} isn't selected.`);
    warn(FROM, `${month} isn't one of your Available months (in Co-op / internship).`);
  }
  if (set && to) {
    const start = from > today ? from : today;
    const reached = new Set(monthsBetween(monthNumber(start), monthNumber(to)).map((m) => m % 12));
    const missed = MONTH_NAMES.filter((_, i) => set.has(i) && !reached.has(i));
    if (missed.length) {
      const never = `${and(missed)} never ${missed.length === 1 ? "falls" : "fall"} between`;
      warn(MONTHS, `${never} your dates in Preferences (${day(start)} to ${day(to)}).`);
      for (const p of from ? [FROM, TO] : [TO])
        warn(
          p,
          `${never} ${day(start)} and ${day(to)}, but Available months (in Co-op / internship) includes ${missed.length === 1 ? "it" : "them"}.`,
        );
    }
  }
  const most = availableMonths(profile);
  const long = profile.coop.acceptableTermLengths.map((s) => parseInt(s)).filter((n) => n > most);
  if (long.length) {
    const lengths = long.length === 1 ? monthsText(long[0]) : `${and(long.map(String))} months`;
    const fit = `${long.length === 1 ? "doesn't" : "don't"} fit`;
    const limit = most ? `at most ${monthsText(most)} in a row` : "less than a month";
    const by = and([...(set ? ["Available months"] : []), ...(to ? ["dates in Preferences"] : [])]);
    warn(LENGTH, `${lengths} ${fit}: your ${by} allow ${limit}.`);
    const allows = `includes ${lengths}, but your ${set && to ? "months and dates" : set ? "months" : "dates"} allow ${limit}.`;
    if (set) warn(MONTHS, `Acceptable internship lengths ${allows}`);
    if (to)
      for (const p of from ? [FROM, TO] : [TO])
        warn(p, `Acceptable internship lengths (in Co-op / internship) ${allows}`);
  }
  return out;
}
