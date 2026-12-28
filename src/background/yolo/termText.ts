// Reads when a work term happens out of a posting's words, for term.ts to compare with the candidate's availability.
// Anything not read for certain is null, never a guess: a wrong date skips a job the candidate could have taken.
import { MONTH_NAMES, monthNumber } from "../../shared/availability";

/**
 * One way to read a term, as year × 12 + month: every month it may cover (`from`, `to`), and the ones it surely does
 * (`start`, `end`).
 */
export type Reading = { from: number; to: number; start: number; end: number };
/** A term a posting offers, in each way it can be read ("Winter 2027" is early 2027 or the winter it ends in). */
export type Term = Reading[];

export interface TermText {
  /** Whether the job is an internship or co-op: another's start or season says nothing about its end. */
  intern: boolean;
  /** The year of the title, for a description's dates that name none. */
  year?: number;
  /** The text is the title, all of it about the job. */
  titled?: boolean;
  /** When it was posted, to tell which summer a "Summer" with no year is. */
  posted?: number;
}

const oneOf = (flags: string, ...parts: RegExp[]) => new RegExp(parts.map((p) => p.source).join("|"), flags);

// ---------- dates ----------

/** "May" and "March" are words too, so capitalized only. */
export const MONTH = String.raw`(?:[Jj]an(?:uary)?|JAN(?:UARY)?|[Ff]eb(?:ruary)?|FEB(?:RUARY)?|Mar(?:ch)?|MAR(?:CH)?|[Aa]pr(?:il)?|APR(?:IL)?|May|MAY|[Jj]une?|JUNE?|[Jj]uly?|JULY?|[Aa]ug(?:ust)?|AUG(?:UST)?|[Ss]ept?(?:ember)?|SEPT?(?:EMBER)?|[Oo]ct(?:ober)?|OCT(?:OBER)?|[Nn]ov(?:ember)?|NOV(?:EMBER)?|[Dd]ec(?:ember)?|DEC(?:EMBER)?)`;
export const SEASON = String.raw`(?:[Ww]inter|WINTER|[Ss]pring|SPRING|[Ss]ummer|SUMMER|[Ff]all|FALL|[Aa]utumn|AUTUMN)`;
const RE_DATE = new RegExp(
  [
    String.raw`\b(?<month>${MONTH})\b\.?(?:\s+(?<day>\d{1,2})(?:st|nd|rd|th)?(?![\d/:]|\s*(?:month|week|hour|year)))?`,
    String.raw`\b(?<season>${SEASON})\b`,
    String.raw`(?<![\w/$.-])(?<year>20\d\d|['’]\d\d)(?![\w%]|\s*\+|\s*[-–/]\s*\d)`,
  ].join("|"),
  "g",
);
const span = (from: number, to: number): Reading => ({ from, to, start: from, end: to });
/** The months a season may and surely does have, from January of its year. */
const SEASONS: Record<string, Term> = {
  // "Winter 2027" is January 2027 at most schools, or the winter that starts in December 2027.
  winter: [
    { from: -1, to: 3, start: 0, end: 2 },
    { from: 11, to: 15, start: 12, end: 13 },
  ],
  spring: [
    { from: 0, to: 5, start: 0, end: 3 },
    { from: 0, to: 5, start: 2, end: 4 },
  ],
  summer: [
    { from: 4, to: 7, start: 4, end: 6 },
    { from: 4, to: 7, start: 5, end: 7 },
  ],
  fall: [{ from: 7, to: 12, start: 8, end: 10 }],
};
SEASONS.autumn = SEASONS.fall;

/** Month and season words that aren't dates. */
const RE_NOT_DATE = oneOf(
  "gi",
  /\bsummer (games|school|camp|house|street)s?\b/,
  // Java's Spring.
  /\bspring[- ]?(boot|mvc|framework|cloud|security|data|batch|webflux)\b/,
  /\b(java|kotlin|hibernate|jpa|\.net|react|angular|node(\.?js)?)\s*(,|\/|&|and|\+)\s*spring\b/,
  /\bspring\s*(\/|&|\+)\s*(java|hibernate|react|angular)\b/,
  /\bjava spring\b(?! 20\d\d)/,
  // Places and companies.
  /\b(silver|palm|coral|cold|hot) spring\b/,
  /\bspring,? (tx|texas|valley|hill|house)\b/,
  /\bwinter (park|haven|garden|springs)\b/,
  /\bfall (river|church)\b/,
  /\bmay mobility\b/,
  // The verb.
  /\bfall (within|under|into|in|outside|between|on|behind|short)\b/,
  /\b(may|will|can|to|that|which) fall\b/,
);
/** Dates of something else, or that more may follow. */
const RE_UNSETTLED = oneOf(
  "i",
  /\bgraduat\w*|\bgrads?\b|\bclass of\b|\bgpa\b/,
  /\bdeadlines?\b|\bapply (by|before)\b|\b(clos(e|es|ed|ing)|posted|due|expires?)\b/,
  /\bexten(d\w*|sions?)\b|\brenew\w*|\bcontinu(e|es|ing|ation)\b/,
  /\bflexible\b|\bnegotiable\b|\brolling\b|\bany ?time\b/,
  /\byear[- ]round\b|\byear[- ]?long\b|\b(full|half)[- ]year\b|\b(school|academic|following|next) year\b/,
  /\bongoing\b(?=\s*($|[,;|)]))|(\b(or|and)|&) (later|after|longer)\b|\bbeyond\b/,
  // "two terms", "2 consecutive co-op terms", "two 4-month terms": not "a 4 month term".
  /\b(two|three|four|[2-4]|multi|both|multiple|several|consecutive)[\s-]+((?!mo|week|wk)[a-z]+[\s-]+|\d+[- ]months?[\s-]+)?(terms?|semesters?|sessions?|rotations?)\b/,
);

/** "January 4 to April 28", "May 2027 – August 2027". */
const RE_TO =
  /^[\s,.)]*(?:[-–—]+|to|through|thru|until|till|and end(?:s|ing) (?:in|on))\s*(?:the\s+)?(?:(?:early|mid|late|beginning of|middle of|end of)[\s-]*)?(?:\d{1,2}(?:st|nd|rd|th)?\s+)?$/i;
const RE_BETWEEN = /\bbetween\s*(early|mid|late)?[\s-]*$/i;
/** On from the date before, with no end read. */
const RE_ON = /^[\s,)]*(through|thru|until|till|into|onwards?|to (present|date))\b/i;
/** Only an end follows, its start unread. */
const RE_END_ALONE =
  /\b(until|till|through|by|before|after|end(s|ing)?|conclud(es|ing)|finish(es|ing)?|no later than|as (early|late) as)( (in|on|at))?( the)?( (early|mid|late|end of))?[\s-]*$/i;
const RE_LATE = /\b(mid|late|end of)[\s-]*$/i;
const RE_START = /\b(start(s|ing)?|begin(s|ning)?|commenc(es|ing))\b/i;

// ---------- lengths ----------

const RE_LENGTH =
  /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|sixteen|a)(?:\s*(?:-|–|—|\/|to|or|and)\s*(\d{1,2}|six|eight|twelve|sixteen))?[\s-]*[+)]?[\s-]*(months?|mths?|mos?|weeks?|wks?|years?|yrs?)\b/gi;
const RE_AT_LEAST = /\b(at least|minimum|min\.?|or more|or longer)\b|\d\+/i;
const WORDS: Record<string, number> = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, sixteen: 16,
}; // prettier-ignore
/** A start with no end or length given may run this long. */
const OPEN_MONTHS = 12;

/** The shortest and longest length named, in months; zeros when none is. */
function lengthsIn(text: string): [least: number, most: number] {
  const all = [...text.matchAll(RE_LENGTH)].flatMap(([, a, b, unit]) =>
    [a, b].filter(Boolean).map((s) => {
      const n = Number(s) || WORDS[s.toLowerCase()];
      return /^w/i.test(unit) ? Math.ceil(n / 4.345) : /^y/i.test(unit) ? n * 12 : n;
    }),
  );
  if (!all.length) return [0, 0];
  return [Math.min(...all), Math.max(...all, RE_AT_LEAST.test(text) ? OPEN_MONTHS : 0)];
}

// ---------- reading ----------

/** A month or season in the text, and the year it goes with. */
interface Named {
  month?: number;
  season?: string;
  day: number;
  at: number;
  end: number;
  year?: number;
}
interface Read {
  text: string;
  dates: Named[];
  /** A year beside no month or season: "2027 Software Intern, Summer". */
  loose?: number;
  about: TermText;
}

const monthIndex = (s: string) =>
  MONTH_NAMES.findIndex((n) => n.slice(0, 3).toLowerCase() === s.slice(0, 3).toLowerCase());
const move = (r: Reading, by: number): Reading => ({
  from: r.from + by,
  to: r.to + by,
  start: r.start + by,
  end: r.end + by,
});

/** What makes a date with no year the job's own, not a name or an aside ("Spring Health", "at the end of the summer"). */
const JOB = String.raw`(?:intern|co-?op|placement|analyst|associate|scholar|term\b|semester|session|program)`;
const RE_THEN_JOB = new RegExp(String.raw`^\s*${JOB}`, "i");
/** "Summer Software Engineering Intern": Spring and Fall are too often part of a name. */
const RE_THEN_JOB_SOON = new RegExp(String.raw`^\s*(?:[\w&/-]+\s+){0,4}?${JOB}`, "i");
const RE_THEN_STOP = /^\s*(?:$|[^\w\s–-]|[–-](?!\w)|(?:or|and|to|through|start)\b)/i;
const RE_ASIDE = /\b(the|this|all|each|every|last|past|next|over|of|during)[\s-]*$/i;
const RE_LABEL = /\b(term|session|season|semester)\s*:\s*$/i;

function isOwn(text: string, d: Named): boolean {
  const [before, after] = [text.slice(0, d.at), text.slice(d.end)];
  if (RE_THEN_JOB.test(after) || RE_LABEL.test(before)) return true;
  if ((d.season === "summer" || d.season === "winter") && RE_THEN_JOB_SOON.test(after)) return true;
  return RE_THEN_STOP.test(after) && !RE_ASIDE.test(before);
}

/** The months and seasons in a text, each with the year it follows, else the one it leads; null when a year is unclear. */
function findDates(text: string): Pick<Read, "dates" | "loose"> | null {
  const dates: Named[] = [];
  const years: { year: number; at: number; end: number }[] = [];
  for (const m of text.matchAll(RE_DATE)) {
    const { month, day, season, year } = m.groups!;
    const place = { at: m.index, end: m.index + m[0].length };
    if (year) years.push({ year: 2000 + Number(year.slice(-2)), ...place });
    else if (month) dates.push({ month: monthIndex(month), day: Number(day ?? 0), ...place });
    else dates.push({ season: season.toLowerCase(), day: 0, ...place });
  }
  // A year no token took: "01/04/2027", "2027-01-04", "2026/2027", "2027+".
  const taken = years.filter((y) => /^20/.test(text.slice(y.at, y.end))).length;
  if ((text.match(/20\d\d/g) ?? []).length !== taken) return null;

  const leading = years.filter((y) => {
    const d = dates.findLast((d) => d.end <= y.at);
    if (!d || d.year !== undefined || !/^[\s,.(-]*(of\s+)?$/i.test(text.slice(d.end, y.at))) return true;
    Object.assign(d, { year: y.year, end: y.end });
    return false;
  });
  const loose = leading.filter((y) => {
    const d = dates.find((d) => d.at >= y.end);
    if (!d || d.year !== undefined || !/^[\s,:(–-]*$/.test(text.slice(y.end, d.at)) || !isOwn(text, d)) return true;
    Object.assign(d, { year: y.year, at: y.at });
    return false;
  });
  const placed = new Set(dates.flatMap((d) => d.year ?? []));
  const others = new Set(loose.map((y) => y.year).filter((y) => !placed.has(y)));
  if (dates.length && others.size > (placed.size ? 0 : 1)) return null;
  return { dates, loose: loose[0]?.year };
}

/**
 * The months a date with no year of its own can be, from the years around it, else the title's or the posting date;
 * null when unsure. `i`, `j`: the dates it is between.
 */
function startsOf({ dates, loose, about }: Read, month: number, i: number, j = i): number[] | null {
  const at = (d: Named) => d.year! * 12 + (d.month ?? SEASONS[d.season!][0].start);
  const before = dates.slice(0, i).findLast((d) => d.year !== undefined);
  const after = dates.slice(j + 1).find((d) => d.year !== undefined);
  // The same year as the one beside it, or the next such month after it, or the last one before it.
  const beside = [
    ...(before ? [before.year! * 12 + month] : []),
    ...(before && before.year! * 12 + month < at(before) ? [before.year! * 12 + month + 12] : []),
    ...(after ? [after.year! * 12 + month] : []),
    ...(after && after.year! * 12 + month > at(after) ? [after.year! * 12 + month - 12] : []),
  ];
  if (beside.length) return [...new Set(beside)];
  const year = loose ?? about.year;
  // "2027 Intern": its fall can be the one before.
  if (year !== undefined) return month < 8 ? [year * 12 + month] : [(year - 1) * 12 + month, year * 12 + month];
  if (about.posted === undefined) return null;
  const posted = monthNumber(new Date(about.posted).toISOString());
  const ahead = (((month - posted) % 12) + 12) % 12;
  // Posted around the term, it may be this year's or the next one's.
  return ahead <= 1 || ahead >= 9 ? null : [posted + ahead];
}

/** "January – April 2027": the months from date `i` to the next. */
function readSpan(r: Read, i: number): Term | null {
  const [a, b] = [r.dates[i], r.dates[i + 1]];
  const months = (b.month! - a.month! + 12) % 12;
  if (a.year !== undefined && b.year !== undefined) {
    const [from, to] = [a.year * 12 + a.month!, b.year * 12 + b.month!];
    return to < from || to - from > 24 ? null : [span(from, to)];
  }
  const from =
    b.year !== undefined
      ? [b.year * 12 + b.month! - months]
      : a.year !== undefined
        ? [a.year * 12 + a.month!]
        : startsOf(r, a.month!, i, i + 1);
  return from && from.map((f) => span(f, f + months));
}

/** "May 2027", a start: as long as the text says, or open-ended. */
function readStart(r: Read, i: number, least: number, most: number): Term | null {
  const d = r.dates[i];
  const from = d.year !== undefined ? [d.year * 12 + d.month!] : startsOf(r, d.month!, i);
  const late = d.day > 7 || RE_LATE.test(r.text.slice(0, d.at)) ? 1 : 0;
  const months = most ? most + late : OPEN_MONTHS;
  return from && from.map((f) => ({ from: f, to: f + months - 1, start: f, end: f + Math.max(0, least - 1) }));
}

/** "Summer 2027", longer when the text says so. */
function readSeason(r: Read, i: number, least: number, most: number): Term | null {
  const d = r.dates[i];
  const season = SEASONS[d.season!];
  const from = d.year !== undefined ? [d.year * 12 + season[0].start] : startsOf(r, season[0].start, i);
  if (!from) return null;
  // Told by the posting date alone, a winter is the coming one, not either of two.
  const yearless = r.about.year === undefined && r.loose === undefined && r.dates.every((x) => x.year === undefined);
  const forms = yearless && d.season === "winter" ? season.slice(0, 1) : season;
  const months = most || (RE_START.test(r.text) ? OPEN_MONTHS : 0);
  return from.flatMap((f) =>
    forms.map((form) => {
      // "Summer 2027 (4 months)" is May to August, not June to September.
      const first = Math.min(...forms.filter((x) => x.from === form.from).map((x) => x.start));
      const to = Math.max(form.to, first + months - 1);
      const end = Math.max(form.end, form.start + least - 1);
      return move({ ...form, to, end }, f - season[0].start);
    }),
  );
}

/** Whether any month from one to another passes. */
export const some = (from: number, to: number, ok: (m: number) => boolean) => {
  for (let m = from; m <= to; m++) if (ok(m)) return true;
  return false;
};
/** Whether two terms may share a month; `yearly`: of any year. */
export const overlaps = (a: Term, b: Term, yearly: boolean) =>
  a.some((x) =>
    b.some((y) => some(x.from, x.to, (m) => some(y.from, y.to, (n) => (yearly ? (m - n) % 12 === 0 : m === n)))),
  );

/** The terms a text offers: [] when it names none, null when it names dates that can't be read for certain. */
export function readTerms(raw: string, about: TermText): Term[] | null {
  const text = raw.replace(RE_NOT_DATE, (s) => " ".repeat(s.length));
  const found = findDates(text);
  if (!found?.dates.length) return found && [];
  if (RE_UNSETTLED.test(text)) return null;
  const r: Read = { text, about, ...found };
  const [shortest, most] = lengthsIn(text);
  // Beside another date, the length may be that one's.
  const least = r.dates.length > 1 ? 0 : shortest;

  const months: Term[] = [];
  const seasons: { term: Term; season: string }[] = [];
  /** Said in passing: fine beside the dates they are ("this summer, from June to August 2027"). */
  const asides: Term[] = [];
  for (let i = 0; i < r.dates.length; i++) {
    const [d, next] = [r.dates[i], r.dates[i + 1]];
    const [before, after] = [text.slice(0, d.at), text.slice(d.end)];
    if (RE_END_ALONE.test(before)) return null;
    const gap = next && text.slice(d.end, next.at);
    const to = !!next && (RE_TO.test(gap) || (RE_BETWEEN.test(before) && /^\s*and\s*$/i.test(gap)));
    if (to && d.month !== undefined && next.month !== undefined) {
      const term = readSpan(r, i++);
      if (!term) return null;
      months.push(term);
      continue;
    }
    // Between seasons, "Fall 2026 – Summer 2027", it covers those in the middle.
    if (to || RE_ON.test(after) || !about.intern) return null;
    if (d.year === undefined && !isOwn(text, d)) {
      if (about.titled) return null;
      asides.push(d.season ? SEASONS[d.season] : [span(d.month!, d.month!)]);
      continue;
    }
    const term = d.season ? readSeason(r, i, least, most) : readStart(r, i, least, most);
    if (!term) return null;
    if (d.season) seasons.push({ term, season: d.season });
    else months.push(term);
  }
  // "Winter 2027 (January - April)": the months say it is that year's, not the winter that ends the year after.
  const untold = seasons.filter(
    ({ term: [early], season }) =>
      season !== "winter" || !months.some((m) => m.every((x) => x.start >= early.start && x.start <= early.start + 3)),
  );
  const terms = [...months, ...untold.map((s) => s.term)];
  return asides.every((a) => terms.some((t) => overlaps(t, a, true))) ? terms : null;
}
