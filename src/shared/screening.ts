import { asksMost, availableMonths, monthSet } from "./availability";
import { names, ROUND_UP, setMonths } from "./experience";
import { defang } from "./injection";
import { todayIso } from "./time";
import type { Decision, FieldDescriptor, JobContext, Profile } from "./types";

/**
 * An internship or co-op term length to choose ("What duration of an internship are you interested in?"): SCREENING
 * POLICY's own "acceptable term lengths" rule, so its answers cite "screening". Not a past term's length.
 */
const RE_TERM_LENGTH =
  /\b(durations?|lengths?|how long|how many (months|weeks))\b[^?]*\b(internships?|co-?ops?|work[- ]?terms?|placements?|terms?)\b|\b(internships?|co-?ops?|work[- ]?terms?|placements?)\b[^?]*\b(durations?|lengths?)\b/i;
const RE_PAST = /\b(was|were|did|previous|prior|last|past|completed)\b/i;

/** Saved answers to screening questions must be reconsidered against this job and the current profile. */
export function isScreeningQuestion(f: Pick<FieldDescriptor, "label" | "hint">): boolean {
  const text = `${defang(f.label)} ${defang(f.hint ?? "")}`;
  if (
    /\b(authori[sz]\w*|sponsor\w*|visa|citizen\w*|immigration|clearance|criminal|age|background check|drug test|consent|gender|race|ethnicity|veteran|disability)\b/i.test(
      text,
    )
  )
    return false;
  if (RE_TERM_LENGTH.test(text) && !RE_PAST.test(text)) return true;
  return /\b(experience|proficien\w*|qualif\w*|requirements?|availab\w*|willing\w*|relocat\w*|eligible|conflicts?|non-compete|shifts?|overtime|licen[cs]e|vehicle|travel|weekends?|hours|on-?site|hybrid|skills?|familiar|comfortable|able to)\b|\bhow many (years?|months?)\b.*\b(used|using|worked|working)\b|\bhave you\b.*\bused\b/i.test(
    text,
  );
}

export const SCREENING_SOURCE = "screening";

const WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const NUM = String.raw`(?:\d+(?:\.\d+)?|${Object.keys(WORDS).join("|")})`;
const UNIT = String.raw`(years?|months?)`;
const valueOf = (s: string) => WORDS[s.toLowerCase()] ?? Number(s);
const inMonths = (n: number, unit: string) => n * (/year/i.test(unit) ? 12 : 1);

function quantity(label: string): "experience" | "availability" | null {
  if (/^\s*(?:describe|explain|tell|why|please (?:describe|explain|tell))\b/i.test(label)) return null;
  if (!/\b(years?|months?)\b/i.test(label)) return null;
  // A start date, whatever length it also names ("When are you available to begin? (3 month minimum)" got "8").
  if (/^\W*(when|what date|how soon)\b/i.test(label)) return null;
  if (/\bexperience\b|\bhow many (years?|months?)\b.*\b(used|using|worked|working)\b/i.test(label)) return "experience";
  return /\b(availab\w*|commit\w*|term lengths?|internships?)\b/i.test(label) ? "availability" : null;
}

/** Whether the policy reads a question as how long the candidate can work. */
export const asksAvailability = (label: string): boolean => quantity(defang(label)) === "availability";

/** Only stated applicant requirements count; instructions addressed to AI have already been removed. */
function minimums(text: string): number[] {
  const patterns = [
    String.raw`\b(?:at least|minimum(?: of)?|no (?:less|fewer) than)\s+(${NUM})\s*[- ]?${UNIT}\b`,
    String.raw`\b(${NUM})\s*\+\s*${UNIT}\b`,
    String.raw`\b(?:requires?|needs?|prefers?|recommends?|minimum)\b[^.!?;\n\d]{0,45}?\b(${NUM})\s*[- ]?${UNIT}\b`,
    String.raw`\b(${NUM})\s*[- ]?${UNIT}\b[^.!?;\n]{0,40}?\b(?:required|preferred|recommended|minimum)\b`,
  ];
  return patterns.flatMap((p) => [...text.matchAll(new RegExp(p, "gi"))].map((m) => inMonths(valueOf(m[1]), m[2])));
}

/** Ambiguous requirements still belong with the mapper, never an inferred experience cap. */
export function hasExperienceMinimum(text: string): boolean {
  const clean = defang(text);
  return /\bexperience\b/i.test(clean) && minimums(clean).length > 0;
}

/** The skill an experience question is about, as written ("experience with React" → "React"). */
const skillOf = (label: string) =>
  /\b(?:experience(?: do you have)? (?:with|in|using)|(?:used|using))\s+([^?;\n]+)/i
    .exec(label)?.[1]
    ?.split(/[.,]|\b(?:the|this|our|role|position|at least|minimum)\b/i)[0]
    .trim();

const monthIndex = (d: string) => {
  const [y, m] = d.split("-").map(Number);
  return y * 12 + (m || 1) - 1;
};
const RE_EXCLUDING_INTERNSHIPS = /\b(excluding|not including|other than|besides)\b[^?]*\b(internships?|co-?ops?)\b/i;

/** Words of a question about experience at large, naming no subject ("4 years of full time relevant working experience"). */
const RE_ANY_WORK =
  /\b(?:do|does|did|you|your|have|has|what|is|are|many|much|how|total|overall|combined|in|of|a|an|the|this|our|us|we|with|for|at|least|most|minimum|no|less|fewer|than|or|and|more|requires?|required|needs?|prefers?|preferred|recommends?|recommended|please|select|indicate|enter|role|position|job|number|amount|years?|months?|experience|professional|relevant|related|work|working|worked|industry|career|paid|practical|full|part|time|prior|previous|current|currently|gained|post|graduat\w*|excluding|including|not|other|besides|internships?|co|ops?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|[^a-z]+/gi;
const INTERNSHIP = /\b(intern(ship)?|co-?op)\b/i;

/**
 * The candidate's own experience for a question, in months: the duration set for its skill, else the dated work and
 * extracurricular entries naming it (all work when it asks of any), overlaps counted once. null when neither says: a
 * skill no entry names, or a field of work, which the AI judges.
 */
function ownMonths(label: string, profile: Profile): number | null {
  const set = setMonths(label, profile);
  if (set !== null) return set;
  const skill = skillOf(label);
  const any = !label.replace(RE_ANY_WORK, "");
  if (!any && !skill) return null;
  const paid = RE_EXCLUDING_INTERNSHIPS.test(label)
    ? profile.experience.filter((e) => !INTERNSHIP.test(`${e.employmentType} ${e.title}`))
    : profile.experience;
  const entries = [
    ...paid.map((e) => ({ ...e, text: `${e.title} ${e.company} ${e.description}` })),
    ...(any
      ? []
      : profile.extracurriculars.map((e) => ({ ...e, text: `${e.role} ${e.organization} ${e.description}` }))),
  ].filter((e) => any || (e.startDate && names(e.text, skill!)));
  return entries.length || (any && profile.experience.length) ? monthsOf(entries) : null;
}

/** Months covered by dated entries, overlaps counted once. */
function monthsOf(entries: Pick<Profile["experience"][number], "startDate" | "endDate" | "current">[]): number {
  const months = new Set<number>();
  for (const e of entries) {
    if (!e.startDate) continue;
    const end = monthIndex(e.current || !e.endDate ? todayIso() : e.endDate);
    for (let m = monthIndex(e.startDate); m <= end; m++) months.add(m);
  }
  return months.size;
}

/**
 * Schooling done, not time to work: "completed at least 2 years of study", "2 years of university". Read as a
 * 24-month availability minimum, Dharma's internship window got "No".
 */
const RE_STUDY_LENGTH = new RegExp(
  String.raw`\b(?:completed|finished)\b[^.!?;\n]{0,30}?\b${NUM}\s*[- ]?${UNIT}(?:\s+(?:of|in)\s+\S+)?|\b${NUM}\s*[- ]?${UNIT}\s+(?:of|in)\s+(?:(?:your|their|an?|the)\s+)?(?:[a-z-]+\s+)?(?:stud(?:y|ies)|school\w*|universit\w*|college|post-?secondary|education|degrees?|undergrad\w*|coursework|academic\w*)\b`,
  "gi",
);

/** A posting's requirement must name the subject of the question, not a different skill. */
function jobMinimums(label: string, job: JobContext | null, kind: "experience" | "availability"): number[] {
  if (!job) return [];
  const sentences = defang(job.text || job.header || "").split(/[!?;\n]|\.(?:\s|$)/);
  if (kind === "availability")
    return sentences
      .filter((s) => /\b(internships?|terms?|duration|availab\w*)\b/i.test(s))
      .flatMap((s) => minimums(s.replace(RE_STUDY_LENGTH, " ")));
  const subject = skillOf(label)?.toLowerCase();
  if (!subject) return [];
  const values = sentences
    .filter((s) => s.toLowerCase().includes(subject) && /\bexperience\b/i.test(s))
    .flatMap(minimums);
  // Several skills or tiers in one sentence need semantic matching to the right requirement.
  return new Set(values).size > 1 ? [] : values;
}

interface Bounds {
  low: number;
  high: number;
}

/** Conservative option bounds: a bracket starting below the minimum is not a passing answer. */
function bounds(option: string, unit: string): Bounds | null {
  const s = option.trim();
  if (
    !new RegExp(
      `^(?:${NUM}\\b|[<>]|less than\\b|under\\b|fewer than\\b|at least\\b|more than\\b|over\\b|above\\b|between\\b)`,
      "i",
    ).test(s)
  )
    return null;
  const ns = [...s.matchAll(new RegExp(`\\b${NUM}\\b`, "gi"))].map((m) => valueOf(m[0]));
  if (!ns.length || ns.length > 2) return null;
  const scale = /\byears?\b/i.test(s) ? "year" : /\bmonths?\b/i.test(s) ? "month" : unit;
  const n = ns.map((v) => inMonths(v, scale));
  if (/^(?:less than|under|fewer than|<)/i.test(s)) return { low: 0, high: n[0] - 0.001 };
  if (n.length === 2 && /[-–—,]|\b(to|and)\b/i.test(s)) return { low: n[0], high: n[1] };
  if (n.length !== 1) return null;
  return { low: n[0], high: /\+|\b(?:more|over|above|at least)\b/i.test(s) ? Infinity : n[0] };
}

/**
 * The option for an amount of experience, by index: one that passes the requirement, if what may be claimed (`cap`)
 * reaches it; else the one holding the amount, or the nearest below it; else the lowest. -1 for no amounts at all.
 */
function bracket(options: (Bounds | null)[], amount: number, minimum: number, cap: number): number {
  const all = options.flatMap((b, i) => (b ? [{ ...b, i }] : [])).sort((a, b) => a.low - b.low);
  const passes = minimum > 0 && all.find((b) => b.low >= minimum && b.low <= cap && b.high >= amount);
  // "Always meet the requirement": no option that falls short of it.
  if (minimum > 0 && cap === Infinity) return passes ? passes.i : -1;
  const holds = all.find((b) => b.low <= amount && amount <= b.high) ?? all.findLast((b) => b.low <= amount);
  return (passes || holds || all[0])?.i ?? -1;
}

/**
 * Resolve clear numeric screening thresholds locally, in both modes. Employment history and prose are not
 * dedicated experience-duration fields. Availability lengths and dates are explicit constraints, however.
 * Ambiguous questions stay with the existing mapper; no extra request or background work is needed here.
 */
export function screeningDecision(
  f: FieldDescriptor,
  profile: Profile,
  job: JobContext | null = null,
): Decision | null {
  const label = defang(f.label);
  const kind = quantity(label);
  if (!kind || !isScreeningQuestion(f)) return null;
  const requirements = minimums(`${label} ${defang(f.hint ?? "")}`);
  if (!requirements.length) requirements.push(...jobMinimums(label, job, kind));
  const yesNo = /^(?:do|are|can|will|would|have)\b/i.test(label.trim()) && label.includes("?");
  // "How many years of Python?" with no requirement: the duration the user set, as it is.
  const asSet = kind === "experience" && !yesNo && f.kind !== "checkbox" && setMonths(label, profile) !== null;
  if (!requirements.length && !asSet) return null;
  const minimum = Math.max(0, ...requirements);
  const unit = /\bhow many\s+(months?|years?)\b/i.exec(label)?.[1] ?? (/\byears?\b/i.test(label) ? "year" : "month");
  let target: number;
  let cap = Infinity;
  let allowed: number[] | null = null;
  const sources: string[] = [];
  if (kind === "availability") {
    const lengths = profile.coop.acceptableTermLengths.map((s) => s.trim()).filter(Boolean);
    if (lengths.length) {
      sources.push("coop.acceptableTermLengths");
      if (!lengths.some((s) => /^(all|any)$/i.test(s))) {
        allowed = lengths.flatMap((s) => {
          const m = new RegExp(`^(${NUM})\\s*[- ]?${UNIT}$`, "i").exec(s);
          return m ? [inMonths(valueOf(m[1]), m[2])] : [];
        });
        if (allowed.length !== lengths.length) return null;
      }
    }
    cap = availableMonths(profile);
    if (Number.isNaN(cap)) return screeningFlag(f.id, "Profile availability dates are invalid");
    if (monthSet(profile)) sources.push("coop.availableMonths");
    if (profile.preferences.availableUntil) sources.push("preferences.earliestStartDate", "preferences.availableUntil");
    // The most the profile allows: the longest acceptable length within the dates, else all the time they leave.
    if (allowed) {
      const fit = allowed.filter((n) => n <= cap);
      if (!fit.length) return screeningFlag(f.id, "Profile availability constraints conflict");
      target = Math.max(...fit);
    } else target = cap;
  } else {
    // Their own experience; the requirement only where it is no more than `experienceRoundUp` above it.
    const gap = ROUND_UP[profile.preferences.experienceRoundUp];
    const own =
      ownMonths(label, profile) ?? (gap < Infinity ? null : skillOf(label) ? 0 : monthsOf(profile.experience));
    if (own === null) return null;
    cap = own + gap;
    target = own >= minimum || minimum > cap ? own : minimum;
    if (target === own) sources.push(setMonths(label, profile) === null ? "experience" : "skills.experience");
  }
  const meets = target >= minimum;
  const base = {
    fieldId: f.id,
    action: "fill" as const,
    confidence: "medium" as const,
    sources: sources.length ? sources : [SCREENING_SOURCE],
  };
  // Negated questions need semantic mapping, rather than assuming Yes means eligible.
  const negated = /\bnot\b|n['’]t\b|\b(?:less|fewer) than\b/i.test(label.replace(/\bno (?:less|fewer) than\b/gi, ""));
  // Which length they'd rather, for a candidate with a preference: not the longest, this rule's answer.
  const prefers =
    kind === "availability" &&
    !!profile.coop.preferredTermLength &&
    !yesNo &&
    f.kind !== "checkbox" &&
    !asksMost(label);
  if (f.options?.length) {
    const options = f.options.map((o) => defang(o));
    const yes = options.findIndex((s, i) => s === f.options![i] && /^yes\W*$/i.test(s.trim()));
    const no = options.findIndex((s, i) => s === f.options![i] && /^no\W*$/i.test(s.trim()));
    if (yes >= 0 && no >= 0) {
      if (negated) return null;
      const i = meets ? yes : no;
      return { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
    }
    // Qualified yes/no answers and proficiency labels need the semantic mapper.
    if (prefers || !options.some((s) => bounds(s, unit))) return null;
    if (kind === "experience") {
      const i = bracket(options.map((s, k) => (s === f.options![k] ? bounds(s, unit) : null)), target, minimum, cap); // prettier-ignore
      return i < 0
        ? screeningFlag(f.id, "No option meets screening and profile constraints")
        : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
    }
    const fits = options
      .flatMap((s, i) => {
        // Never select an option whose original text contained a trap.
        if (s !== f.options![i]) return [];
        const b = bounds(s, unit);
        if (!b || (meets && b.low < minimum) || b.low > cap) return [];
        if (allowed && !allowed.some((n) => n >= b.low && n <= b.high && n <= cap)) return [];
        // Any option the profile allows, longest first.
        return [{ i, low: b.low }];
      })
      .sort((a, b) => b.low - a.low);
    if (!fits.length) return screeningFlag(f.id, "No option meets screening and profile constraints");
    const picks =
      kind === "availability" && (f.multiple || f.kind === "multiselect" || f.kind === "checkbox_group")
        ? fits.map((v) => v.i).sort((a, b) => a - b)
        : [fits[0].i];
    return { ...base, optionIndexes: picks, intendedAnswer: picks.map((i) => f.options![i]).join(", ") };
  }
  if (prefers || negated) return null;
  if (f.kind === "checkbox") return { ...base, checked: meets };
  // Open-ended availability (no end date) states the requirement; a partial year is rounded down, never up.
  const months = Number.isFinite(target) ? target : minimum;
  const years = months / 12;
  const text = yesNo
    ? meets
      ? "Yes"
      : "No"
    : String(/year/i.test(unit) ? (Number.isInteger(years) ? years : Math.floor(years * 10) / 10) : months);
  if (f.maxLength && text.length > f.maxLength) return screeningFlag(f.id, "Screening answer exceeds field limit");
  if (["dropdown", "select", "typeahead"].includes(f.kind)) return { ...base, intendedAnswer: text, searchQuery: text };
  if (!["text", "number", "textarea", "contenteditable"].includes(f.kind)) return null;
  return { ...base, text };
}

function screeningFlag(fieldId: string, note: string): Decision {
  return { fieldId, action: "flag", confidence: "low", note, sources: [SCREENING_SOURCE] };
}
