// §10.8.1 main batched mapping call.
import type {
  Decision,
  DocumentMeta,
  FieldDescriptor,
  FieldKind,
  JobContext,
  Pay,
  Profile,
  Settings,
} from "../../shared/types";
import {
  canonicalCountry,
  HUB_REGIONS,
  HUBS,
  NOT_LISTED,
  RE_ANY_DOC_BOX,
  RE_CONSENT,
  RE_ENTRY_SECTION,
  RE_JOB_BOARD,
  RE_OPTIONAL_CONSENT,
  commonHeardIndex,
  regionCode,
  needsNoCanadianPermit,
  regionCountry,
  sinAnswer,
} from "../../shared/constants";
import { PLEDGE_NOTE } from "../../shared/aiPledge";
import { plainDashes, RE_AI_TELL } from "../../shared/aiTell";
import { matchesProfileConsent, profileConsentDecision } from "../../shared/consents";
import { defang } from "../../shared/injection";
import {
  asksMost,
  availableMonths,
  coopForAi,
  lengthRank,
  lengthsBestFirst,
  longestWindow,
  monthNumber,
  monthsAllowed,
  monthsBetween,
  monthSet,
  monthSpans,
} from "../../shared/availability";
import {
  asksAvailability,
  hasExperienceMinimum,
  isScreeningQuestion,
  screeningDecision,
  SCREENING_SOURCE,
} from "../../shared/screening";
import { skillsForAi } from "../../shared/experience";
import { digitsOnly, normalize } from "../../shared/normalize";
import { emptyProfile } from "../../shared/profileSchema";
import { todayIso } from "../../shared/time";
import { trapWords } from "../../shared/trapWords";
import type { Gemini } from "../gemini/client";
import { AllKeysExhaustedError, BadOutputError, BlockedError } from "../gemini/errors";
import {
  AUDIT_PROMPT,
  BEST_GUESS_PROMPT,
  INSTRUCTION_RULE,
  AUDIT_REQUESTS_RULE,
  MAP_REQUESTS_RULE,
  MAP_FIELDS_PROMPT,
  UNSET_RULE,
} from "../gemini/prompts";
import {
  AUDIT_SCHEMA,
  AuditZ,
  DECISIONS_SCHEMA,
  type LengthQuestion,
  MAPPING_SCHEMA,
  MappingZ,
  type RawDecision,
  UNSET_DECISIONS_SCHEMA,
  UNSET_MAPPING_SCHEMA,
} from "../gemini/schemas";
import { unsetFields, type UnsetFields } from "./unsetFields";

export interface ServiceCtx {
  /** Gemini, or Claude bound to the task's model (serviceCtx in background/index.ts). */
  ai: Pick<Gemini, "call">;
  settings: Settings;
  model: string;
  fallback: string | null;
  signal?: AbortSignal;
}

/** Recursively drops "", [], {} and null. */
export function compactProfile<T>(v: T): T | undefined {
  if (v === null || v === "" || v === undefined) return undefined;
  if (Array.isArray(v)) {
    const a = v.map(compactProfile).filter((x) => x !== undefined);
    return (a.length ? a : undefined) as T | undefined;
  }
  if (typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      const c = compactProfile(val);
      if (c !== undefined) o[k] = c;
    }
    return (Object.keys(o).length ? o : undefined) as T | undefined;
  }
  return v;
}

const MULTI_KINDS = new Set<FieldKind>(["multiselect", "checkbox_group"]);
const CHOICE_KINDS = new Set<FieldKind>(["select", "multiselect", "radio_group", "checkbox_group", "dropdown"]);

const isMulti = (f: FieldDescriptor) => MULTI_KINDS.has(f.kind) || (f.kind === "dropdown" && !!f.multiple);

function suggestionOf(d: RawDecision, f: FieldDescriptor): string | undefined {
  if (d.text) return d.text;
  if (d.optionIndexes?.length && f.options)
    return d.optionIndexes
      .map((i) => f.options![i])
      .filter(Boolean)
      .join(", ");
  if (d.intendedAnswer) return d.intendedAnswer;
  if (d.checked !== undefined) return d.checked ? "checked" : "unchecked";
  return undefined;
}

const flag = (fieldId: string, note: string, suggestion?: string): Decision => ({
  fieldId,
  action: "flag",
  confidence: "low",
  note,
  ...(suggestion ? { suggestion } : {}),
});

/** For a question the blank Profile field the note names is for. */
const unsetFlag = (fieldId: string, note: string): Decision => ({ ...flag(fieldId, note), unset: true });

const NO_LENGTH_OFFERED = "No length offered fits your accepted lengths and dates";
/** What an internship length rests on; the AI cites it too (SCREENING_POLICY). */
const LENGTH_SOURCE = "coop.internshipLengthsBestFirst";

const NOT_IN_PROFILE = "Not in your profile";
const SINGLE_CHOICE = new Set<FieldKind>(["select", "radio_group", "dropdown"]);
const OPTIONAL_CHOICE = new Set<FieldKind>([...SINGLE_CHOICE, "multiselect", "checkbox_group"]);
const OPTIONAL_TEXT = new Set<FieldKind>(["text", "textarea", "number"]);
/** Facts only the data can give: an optional box asking for one stays empty rather than guessed. */
const RE_FACT_BOX =
  /\b(names?|e-?mails?|phones?|address(es)?|urls?|links?|web ?sites?|profiles?|handles?|user ?names?|twitter|linkedin|github|portfolios?|ids?|numbers?)\b/i;

/**
 * An optional field YOLO answers with a best guess when that strengthens the application: a choice, or a short answer
 * built from true facts. A single box stays unticked (an opt-in ticked "to be safe"), and a name, contact detail,
 * link or ID stays empty.
 */
export const guessesOptional = (f: Pick<FieldDescriptor, "kind" | "label">) =>
  OPTIONAL_CHOICE.has(f.kind) || (OPTIONAL_TEXT.has(f.kind) && !RE_FACT_BOX.test(f.label));
const NOT_APPLICABLE = "N/A";
/** The source YOLO's best-guess answers cite: made up for the application, logged for the user to review. */
export const GUESS = "guess";

// A sponsorship question, not "active funding (e.g., grants, sponsorships)?" (Violet Sys).
const RE_SPONSOR_Q = /\b(requir|need)\w*\b[^?]*\bsponsor|\bsponsor\w*\b[^?]*\b(visa|immigration|employment|work)\b/i;
/**
 * Allowed to work there, asked without "authorized". Kord: "would you be legally eligible to begin employment
 * immediately?"; Wonka: "the right to live and work". Not "able to work weekends?" or "allowed to work
 * overtime?": "able" and "allowed" only with "legally" or a place.
 */
const RE_ELIGIBLE =
  /\beligib\w* to (immediately )?(work|begin|start)\b|\bright to (live and )?work\b|\blegally (\w+ to )?work\b|\bentitled to work\b|\b(permitted|allowed) to work in\b|\b(can you|able to) work in (this|the|that) country\b/i;
const RE_WORK_AUTH = /\b(authori[sz]|visa\b|work permit)/i;
/**
 * Holding a visa or work permit now, of no named type (Mishima: "Do you currently hold a Visa or Work Permit for
 * the country …?"). Not "have you ever been denied a visa?", "a passport and visa to travel?", "any visa
 * restrictions?" or "a visa sponsor?"; "Do you hold an H-1B / OPT visa?" asks which one, for the model.
 */
const RE_PERMIT =
  /\b(hold|have|possess)( an?| any)?( valid| current)?( [\w-]+)? (visa|work permit)\b(?!\s*(restriction|requirement|sponsor|status|type|application|interview)s?\b)/i;
const RE_VISA_TYPE = /\b([A-Z]{1,2}-?\d[A-Z]?|OPT|CPT|TN|PGWP)\b/;
const RE_CITIZEN = /\bcitizen(s|ship)?\b|\bnationals? of\b|\bpermanent resident|\bgreen card\b/i;
/** A question whose answer depends on the country it is about: authorization, sponsorship, citizenship. */
const isWorkAuth = (label: string) =>
  RE_WORK_AUTH.test(label) || RE_ELIGIBLE.test(label) || RE_SPONSOR_Q.test(label) || RE_CITIZEN.test(label);
// GitLab: "require sponsorship for a visa to remain in your current location?".
const RE_RESIDENCE = /\b(reside|live|living|currently (located|based)|residence|current (location|country))\b/i;

/** Sources an answer may rest on: the candidate's profile sections, résumé and learned answers. */
const CANDIDATE_DATA = new Set([...Object.keys(emptyProfile()).filter((k) => k !== "resumeText"), "resume"]);
const citesCandidate = (source: string) => CANDIDATE_DATA.has(source.replace(/^profile\./, "").split(/[.[]/)[0]);

/** A signature date: the answer holds today's year (or its last two digits: Hosaka's "MM/DD/YY"), month and day. */
function isToday(text = ""): boolean {
  const nums = (text.match(/\d+/g) ?? []).map(Number);
  const [y, m, d] = todayIso().split("-").map(Number);
  return (nums.includes(y) || nums.includes(y % 100)) && nums.includes(m) && nums.includes(d);
}

/** Pay already earned, which the profile's desired pay doesn't answer: Ono-Sendai' "current or most recent salary?". */
const RE_PAST_PAY =
  /^(?!.*\b(expect\w*|desired|target|requir\w*)\b).*\b(current|present|previous|last|prior|recent)\b[^.?]{0,25}\b(compensation|salary|pay|wages?)\b/i;
/** Or asked of a past job: Paylocity's "Starting Salary" and "Ending Salary" of each got the desired pay. */
const pastPay = (f: FieldDescriptor) =>
  RE_PAST_PAY.test(f.label) || (RE_PAY_Q.test(f.label) && RE_ENTRY_SECTION.test(f.section ?? ""));

/**
 * The model answers questions the data never covers ("offer deadlines?" → "No") citing nothing, or only the job
 * posting. Those are guesses: leave them to the user. Consents, uploads and signature dates need no profile source.
 */
function guessed(d: Decision, f: FieldDescriptor): boolean {
  const past = pastPay(f);
  if (
    d.action !== "fill" ||
    d.sources?.some((s) => citesCandidate(s) && !(past && /desiredCompensation/.test(s))) ||
    d.sources?.includes(GUESS) ||
    (d.sources?.includes(SCREENING_SOURCE) && isScreeningQuestion(f)) ||
    isToday(d.text) ||
    d.text === NOT_APPLICABLE
  )
    return false;
  // An optional box left unticked claims nothing (Buynlarge's "Custom" pronouns).
  if (f.kind === "checkbox" && d.checked === false && !f.required) return false;
  return !needsNoSource(f);
}

/** Uploads and acknowledgements: a lone option ("I will read the agreement below"), a policy or agreement, a consent. */
const needsNoSource = (f: FieldDescriptor) =>
  f.kind === "file" ||
  f.options?.length === 1 ||
  /\b(polic(y|ies)|agreement)\b/i.test(f.label) ||
  RE_CONSENT.test(`${f.label} ${f.hint ?? ""} ${(f.options ?? []).join(" ")}`);

/**
 * A work authorization answer for a known country, or a yes/no one: the mapping prompt derives it from the job's
 * country, which the audit won't weigh ("authorized in the country where you are applying?" → "No" for a US job,
 * Tricell's "I require … sponsorship" for Warsaw got flagged).
 */
const workAuthAnswer = (f: FieldDescriptor & { workCountry?: string }, answer: string) =>
  isWorkAuth(f.label) && (!!f.workCountry || /^(yes|no)\b/i.test(answer));

const RE_HEARD = /\b(hear|heard|learn(ed)?) (about|of)\b/i;
/** "Other" for how they heard: no option matches the profile's source; the audit flagged it (Tasmanian, Grey Lantern Co). */
const heardOther = (f: FieldDescriptor | undefined, answer = "") =>
  !!f && RE_HEARD.test(f.label) && /^other\b/i.test(answer);

/** The text box beside a list's "Other". */
const explainsOther = (f: FieldDescriptor) =>
  f.kind === "text" && !f.options && /^(if )?other\b|^(please )?specify\b/i.test(f.label.trim());

/**
 * That box asked as a question of its own ("If you selected "Other," please specify how you heard about us"): blank when
 * the list before it says something else. Roxxon's got "LinkedIn" beside "LinkedIn".
 */
const ifOtherDecision = (f: FieldDescriptor, list?: FieldDescriptor, answer?: string): Decision | null =>
  !f.required &&
  !f.options &&
  !!answer &&
  !!list?.options &&
  RE_HEARD.test(list.label) &&
  !/^other\b/i.test(answer) &&
  /^if\b[^.?]{0,40}\bother\b/i.test(f.label.trim())
    ? { fieldId: f.id, action: "skip", confidence: "high", sources: ["referral"] }
    : null;

/**
 * How they heard, when one option is the profile's source: itself, or the company's site for "Company website"
 * ("Character Careers Page", "Riot Games Website"). The model picked "Other" over "Character Careers Page". With
 * neither a site nor "Other", the company's own channel ("Supabase platform / Newsletter"), else blank if optional:
 * the model picked Grey Summit Co's "Other online job boards".
 */
function heardDecision(f: FieldDescriptor, heard: string, company = "", next?: FieldDescriptor): Decision | null {
  if (!RE_HEARD.test(f.label)) return null;
  // Typed: the profile's source, not a referrer's name ("If referred, who?").
  if (!f.options)
    return heard.trim() &&
      (f.kind === "text" || f.kind === "textarea") &&
      !/\b(who|whom|name)\b/i.test(f.label) &&
      !RE_YES_NO_Q.test(f.label.trim())
      ? { fieldId: f.id, action: "fill", text: heard.trim(), confidence: "high", sources: ["referral"] }
      : null;
  const site = /\b(web ?site|careers? (page|site))\b/i.test(heard);
  const siteish = (o: string) => /\b(web ?site|careers? (page|site|portal))\b|\w\.(com|io|ai|co)\b/i.test(o);
  let hits = f.options.flatMap((o, i) =>
    (heard && normalize(o) === normalize(heard)) ||
    (site && siteish(o) && !/^other\b|\bjob ?(board|site)|social|blog/i.test(o))
      ? [i]
      : [],
  );
  // No site among them (Bubba Gump: campus, career platforms, blog, …): "Other" it is. Not beside "Bubba Gump Careers".
  const maybeSite = (o: string) => siteish(o) || /\b(company|official|direct(ly)?)\b|\bcareers$/i.test(o);
  if (site && !hits.length && !f.options.some(maybeSite)) {
    hits = f.options.flatMap((o, i) => (/^other\s*(\([^)]*\))?\W*$/i.test(o) ? [i] : []));
    const name = normalize(company).split(" ")[0];
    if (!hits.length && name.length > 2)
      hits = f.options.flatMap((o, i) =>
        normalize(o).split(" ").includes(name) && !/\b(referr\w*|employee|event)\b/i.test(o) ? [i] : [],
      );
    if (!hits.length && !f.required)
      return { fieldId: f.id, action: "skip", confidence: "high", sources: ["referral"] };
  }
  // A job board under a category of a custom list (Workday's "Job Board" › "LinkedIn"): searched for itself, else
  // chosen among the options as they read. The model picked categories, which open their own list instead.
  const board = RE_JOB_BOARD.test(heard);
  if (
    !hits.length &&
    board &&
    f.kind === "dropdown" &&
    f.options.some((o) => /\bjob ?(boards?|sites?)\b|\bsocial\b/i.test(o))
  )
    return {
      fieldId: f.id,
      action: "fill",
      intendedAnswer: heard,
      searchQuery: heard,
      confidence: "high",
      sources: ["referral"],
    };
  if (hits.length > 1) return null;
  // None is the profile's source: a common plain answer, never flagged (it hardly sways a hire).
  if (!hits.length) {
    // "Other" with its own box right after says the source itself: Vault-Tec's list had but a co-op office, a fair and
    // references besides.
    const other = heard && next && explainsOther(next) ? f.options.findIndex((o) => /^other\W*$/i.test(o.trim())) : -1;
    const common = commonHeardIndex(f.options, heard, other < 0);
    hits = [common < 0 ? other : common].filter((i) => i >= 0);
  }
  if (!hits.length) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["referral"],
  };
}

// Asks whether someone referred them ("Were you referred by a current employee?", "Did an employee refer you?").
const RE_REFERRED_Q =
  /\b(were|was|been|get|got) (you )?referred\b|\breferred (by|you)\b|\bdid (an?|any|some)\w* (\w+ ){0,3}refer you\b|\b(is this|an?) (employee )?referral\b|\bemployee referral\b|^(employee )?referral\W*$|\bhear(d)? (about|of)\b[^?]*\bfrom (an?|our|one of our) (current )?(employees?|team members?|staff members?)\b/i;
// Not a referral program, other or future roles, or a question folding in others ("previously applied or referred?").
const RE_REFERRED_NOT =
  /^if\b|\b(program|bonus|other|future|additional|similar|previous(ly)?|applied|relatives?|family|related to)\b|\brefer (an?|someone|others|friends?)\b/i;

/**
 * Referred, as yes/no, for a profile naming no referrer: "No". The model might guess "Yes" for the stronger
 * application, a claim the candidate can't back.
 */
function referredDecision(f: FieldDescriptor, referrer: string): Decision | null {
  if (referrer.trim() || !RE_REFERRED_Q.test(f.label) || RE_REFERRED_NOT.test(f.label)) return null;
  if (RE_OPTIONAL_CONSENT.test(f.label) || (f.options && !f.options.some((o) => /^yes\b/i.test(o.trim())))) return null;
  return yesNoDecision(f, false, ["referral"]);
}

/** A country the text names. Short codes only as written ("US", "U.S."), never the pronoun "us". */
function countryIn(text: string): string | undefined {
  if (/\bU\.?S\.?(A\.?)?(?![a-z])|\bUnited States\b/.test(text)) return "united states";
  if (/\bUK\b/.test(text)) return "united kingdom";
  const words = normalize(text).split(" ");
  for (let n = 3; n >= 1; n--)
    for (let i = 0; i + n <= words.length; i++) {
      const s = words.slice(i, i + n).join(" ");
      const c = s.length > 3 ? canonicalCountry(s) : null;
      if (c) return c;
    }
}

const US = "united states";

/** Every country the text names, longest name first so "North Korea" isn't also read as "Korea". */
function countriesIn(text: string): string[] {
  const out = new Set<string>();
  if (/\bU\.?S\.?(A\.?)?(?![a-z])|\bUnited States\b/.test(text)) out.add(US);
  if (/\bUK\b/.test(text)) out.add("united kingdom");
  const words = normalize(text).split(" ");
  for (let i = 0; i < words.length; i++)
    for (let n = 3; n >= 1; n--) {
      const s = words.slice(i, i + n).join(" ");
      const c = s.length > 3 ? canonicalCountry(s) : null;
      if (c) {
        out.add(c);
        i += n - 1;
        break;
      }
    }
  return [...out];
}

/**
 * "Which office are you applying to?": the one option the job's location names. Blue Kettle Co's "Vienna" for a Vienna job
 * cited only the job, so it was dropped as a guess. With several, the first for a candidate open to anywhere (Shield
 * AI's Dallas / San Diego / Boston). For that candidate "Preferred Location" too, by its province in a list of them: a
 * Winnipeg job's got the home province (IG).
 */
function appliedOfficeDecision(
  f: FieldDescriptor,
  location: string | undefined,
  prefs: Profile["preferences"],
): Decision | null {
  if (!f.options || isMulti(f) || !location) return null;
  const anywhere =
    prefs.willingToRelocate === "yes" &&
    /^(any(where)?)?$/i.test(prefs.relocationNotes.trim()) &&
    prefs.preferredLocations.includes("Any");
  if (
    !/\b(which|what) (office|location)s? are you applying\b|\bapplying (to|for) which (office|location)\b/i.test(
      f.label,
    ) &&
    !(anywhere && /\bpreferred (work |job |office )?(location|office|province)\b/i.test(f.label))
  )
    return null;
  const where = ` ${normalize(location)} `;
  let hits = f.options.flatMap((o, i) => (normalize(o) && where.includes(` ${normalize(o)} `) ? [i] : []));
  const region = location.split(/[,;]/).map(regionCode).find(Boolean);
  if (!hits.length && region) hits = f.options.flatMap((o, i) => (regionCode(o) === region ? [i] : []));
  if (!hits.length || (hits.length > 1 && !anywhere)) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits.slice(0, 1),
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["job.location"],
  };
}

/**
 * "Are you applying to a role in:" a list of countries: the job's, else "Other". Tricell's Warsaw internship got
 * "Other", and a blank on a later run; it asks about the role, not the candidate.
 */
function roleCountryDecision(f: FieldDescriptor, job: string | undefined): Decision | null {
  if (!f.options || isMulti(f) || !job || !/\bapplying (to|for) (an? |this )?(role|position|job)s? in\b/i.test(f.label))
    return null;
  const named = f.options.findIndex((o) => canonicalCountry(o.trim()) === job);
  const i = named >= 0 ? named : f.options.findIndex((o) => /^other\b/i.test(o.trim()));
  if (i < 0) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["job.location"],
  };
}

/**
 * The one country a job's location names, if just one. Each part narrows the candidates, a state or province first:
 * "San Francisco, CA" → united states, "Toronto, ON, CA" → canada, "Atlanta, Georgia" → united states.
 * With neither, a tech hub's name alone ("Hybrid - San Francisco", Grey Lantern Co).
 * shortcut: a lone code that is also a state ("Bengaluru, IN") reads as the US state, and hubs are a short list;
 * a full city list would fix both.
 */
export function jobCountry(location: string): string | undefined {
  const countries = new Set(
    location.split(";").map((place) => {
      let pick: string[] = [];
      const parts = place.split(/[,()/]| - /);
      for (const p of parts) {
        const options = [regionCountry(p), canonicalCountry(p)].filter((c): c is string => !!c);
        const both = pick.filter((c) => options.includes(c));
        pick = pick.length ? (both.length ? both : pick) : options;
      }
      const hub = parts.map((p) => HUBS[normalize(p)]).find(Boolean);
      return pick[0] ?? (hub ? (canonicalCountry(hub) ?? hub) : null);
    }),
  );
  return countries.size === 1 ? ([...countries][0] ?? undefined) : undefined;
}

/**
 * The country a work authorization question is about: the one it names, the candidate's own for "where you live",
 * else the job's. The model mixed these up ("authorized in the country you reside?" → the job's country). With no
 * job country, a U.S. visa it names: Amber Lantern Co's "require sponsorship for employment visa status (e.g. H-1B visa
 * status)?" got "No" for a U.S. job whose page gave no parseable location.
 * Given the `posting` and no one job country, the candidate's own when nothing says where the job is, or one of its
 * places is there: unsure, the answer that keeps the application alive. Mishima's apply page named no place and
 * the model took its "/us/en/" site for a U.S. job: "authorized?" → No, "require sponsorship?" → Yes, for a Montreal
 * co-op. A description, though, may say where ("based in Munich"): the model reads it.
 */
export function workCountry(
  label: string,
  home: string,
  job: string | undefined,
  posting?: Pick<JobContext, "location" | "text"> | null,
): string | undefined {
  if (!isWorkAuth(label)) return undefined;
  const own = canonicalCountry(home) ?? normalize(home);
  // Yoyodyne's "authorized to work in Canada if the position is located in Canada OR … in the USA if the position
  // is located in the USA?": the job's country of those named, else the candidate's (the first named was "the USA").
  const perJob = /\bif (the |this )?(position|role|job)\b/i.test(label);
  // Either will do: "eligible to work in the United States or Canada?" got "No" for a Canadian (Gekko).
  const either = /\bor\b/i.test(label) && !/\b(sponsor\w*|visas?|both|locat\w*|positions?|role|job)\b/i.test(label);
  const named = perJob || either ? countriesIn(label) : [];
  const pick = named.length > 1 ? [perJob && job, own].find((c) => c && named.includes(c)) || undefined : undefined;
  return (
    pick ??
    countryIn(label) ??
    ((RE_RESIDENCE.test(label) ? own : job) || undefined) ??
    (/\bH-?1-?B\b|\bgreen card\b/i.test(label) ? US : undefined) ??
    (posting !== undefined && own && mayBeIn(own, posting) ? own : undefined)
  );
}

/** No location or description to say where the job is, or `own` among its places ("San Francisco, CA; Toronto, ON"). */
function mayBeIn(own: string, posting: Pick<JobContext, "location" | "text"> | null): boolean {
  return posting?.location ? posting.location.split(";").map(jobCountry).includes(own) : !posting?.text;
}

const SITES: [RegExp, string[]][] = [
  ...["github", "gitlab", "bitbucket", "linkedin", "replit", "kaggle", "leetcode", "devpost", "huggingface"].map(
    (s): [RegExp, string[]] => [new RegExp(`\\b${s}\\b`, "i"), [s]],
  ),
  // Linear labels its Twitter field just "X".
  [/\b(twitter|x\.com)\b|^x( profile)?( url)?$/i, ["twitter", "x.com"]],
  [/\bhugging face\b/i, ["huggingface"]],
];

/**
 * A link for a field that names one site, pointing elsewhere: Blue Anchor Co's "Replit Profile URL" got the GitHub URL and
 * the audit let it through. Fields that also take any site ("LinkedIn, personal website or blog") are left alone.
 */
export function wrongSiteLink(label: string, answer: string, sources: string[] = []): boolean {
  if (/website|portfolio|blog|personal|other|\bor\b/i.test(label)) return false;
  const named = SITES.filter(([re]) => re.test(label));
  const onSite = (x: string) => named.some(([, hosts]) => hosts.some((h) => x.includes(h)));
  const host = answer.match(/^https?:\/\/([^/\s]+)/i)?.[1]?.toLowerCase();
  // A username taken from another site's link: GitLab's "What is your GitLab username?" got the GitHub handle.
  const cited = sources.flatMap((s) => s.match(/links\.(\w+)/)?.[1] ?? []);
  return named.length > 0 && (host ? !onSite(host) : cited.length > 0 && !cited.some(onSite));
}

const entryFor = (country: string, entries: Profile["workAuthorization"]["entries"]) =>
  entries.find((x) => (canonicalCountry(x.country) ?? normalize(x.country)) === country);

/**
 * The explanation a follow-up asks for after a work authorization status answered "Other" here, from the profile:
 * Etched's "If you answered other:" was skipped, leaving "Other (please explain below)" unexplained.
 */
function otherStatusDecision(
  f: FieldDescriptor,
  fields: FieldDescriptor[],
  local: Map<string, Decision>,
  countries: Map<string, string | undefined>,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  const prev = fields[fields.indexOf(f) - 1];
  const d = prev && local.get(prev.id);
  if ((f.kind !== "text" && f.kind !== "textarea") || !f.hint?.startsWith("Follow-up to the previous question"))
    return null;
  if (d?.action !== "fill" || !/^other\b/i.test(suggestionOf(d, prev) ?? "")) return null;
  if (!/\b(authori[sz]ation|visa|immigration|citizenship)\b/i.test(prev.label)) return null;
  const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  const held = entries.filter((e) => e.country && e.authorized === "yes");
  const parts = held.map((e) =>
    e.status && e.status !== "None" ? `${e.status} of ${e.country}.` : `Authorized to work in ${e.country}.`,
  );
  const there = countries.get(prev.id);
  const e = there && entryFor(there, entries);
  if (there && (!e || e.authorized !== "yes" || e.requiresSponsorshipNow === "yes"))
    parts.push(`I would need employer sponsorship to work in ${/^united /.test(there) ? "the " : ""}${title(there)}.`);
  if (!parts.length) return null;
  return { fieldId: f.id, action: "fill", text: parts.join(" "), confidence: "high", sources: ["workAuthorization"] };
}

// Not after an abbreviation: Blue Lantern Co's "(e.g. H1B, OPT)?" would split off.
const lastSentence = (s: string) => s.split(/(?<=[a-z]{2}[.!])\s+(?=[A-Z])/).pop()!;

/**
 * "What is your current immigration status / basis of your current work authorization?" in a country the profile
 * isn't authorized in: no current authorization. Cyberdyne's got "None", which the list's "N/A (I do not require work
 * authorization)" would have matched. Without a job location, the country of the question it follows up.
 */
function currentStatusDecision(
  f: FieldDescriptor,
  where: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  const q = lastSentence(f.label);
  const country = where ?? countryIn(f.hint ?? "");
  // Omni Consumer's "If you answered no …, what type of visa are you on": the model picked "F1 or OPT/CPT" for a
  // Canadian with no US visa.
  const visa = /\b(type of|which|what) visa\b[^?]*\b(are you (currently )?on|do you (currently )?(hold|have))\b/i.test(
    q,
  );
  if (
    !country ||
    isMulti(f) ||
    !(
      visa ||
      /\bcurrent (immigration|visa|work authori[sz]ation) status\b|\bbasis of your current work authori[sz]ation\b/i.test(
        q,
      )
    )
  )
    return null;
  if (entryFor(country, entries)?.authorized === "yes" || !(f.options || f.kind === "dropdown")) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["workAuthorization"] };
  if (!f.options?.length) return { ...base, intendedAnswer: "No current work authorization" };
  let i = f.options.findIndex((o) => /\bno (current )?(work )?(authori[sz]ation|status|visa)\b/i.test(o));
  if (i < 0 && visa) i = f.options.findIndex((o) => /^(none|other)\b/i.test(o.trim()) && !/\bcitizen\b/i.test(o));
  return i < 0 ? null : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
}

/**
 * An AI answer of "None"/"No" to a sponsorship question for a country where the profile needs sponsorship (no entry,
 * or one requiring it). Blue Lantern Co's "will you require any of the below sponsorship? J1 / F1 / None / Other" got "None".
 */
export function deniesNeededSponsorship(
  f: FieldDescriptor,
  answer: string,
  country: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): boolean {
  // Only "will you require/need …": "If you are currently on a visa sponsorship, what type?" → "N/A" is right (Sirocco).
  // Not "authorized … without requiring sponsorship?", where "No" is the answer that admits needing it.
  // The question itself, not a lead-in ("If you answered Yes above to requiring visa sponsorship, … What is your
  // current immigration status?", Cyberdyne).
  const q = lastSentence(f.label);
  const asks =
    /\b(requir|need)\w*\b[^?]*\bsponsor/i.test(q) &&
    !/\bcurrently (on|hold)/i.test(q) &&
    !/\bwithout\b[^?]*\bsponsor/i.test(q);
  // Tailspin's choices say it whole: "Yes, I have the right to work and do not require sponsorship …" / "No, I require
  // sponsorship …", whose "No" was taken for a denial.
  const says = /\b(requir|need)\w*\b[^.]*\bsponsor/i.test(answer);
  const denies = says
    ? /\b(not|never|no longer|no need)\b|n['’]t\b/i.test(answer)
    : /^(none|no|n\/?a|not applicable)\b/i.test(answer);
  if (!country || !asks || !denies) return false;
  const e = entryFor(country, entries);
  return !e || e.requiresSponsorshipNow === "yes" || e.requiresSponsorshipFuture === "yes";
}

/**
 * Yes/no "authorized to work?" / "require sponsorship?" questions with a known country, answered from the profile.
 * The model, even told the country, still answered from the home country's entry (Okta, Dublin: "require
 * sponsorship?" → "No"). Negated questions ("do you not require sponsorship?") stay with the model.
 */
function workAuthDecision(
  f: FieldDescriptor,
  country: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  // A text box asking a yes/no question takes "Yes"/"No" (Violet Sys: "Do you require sponsorship ...?").
  // Ro asks in a textarea; Gamma adds "If yes, please share more details below".
  const text =
    (f.kind === "text" || f.kind === "textarea") && /^(are|do|does|will|would|have|is|can)\b[^?]*\?/i.test(f.label);
  // Also a lone box or an unread list (yesNoDecision).
  const other = !f.options && (f.kind === "checkbox" || f.kind === "dropdown" || f.kind === "typeahead");
  // Lever asks yes/no as a two-box checkbox group (Violet Sys).
  if (
    !country ||
    (!f.options && !text && !other) ||
    (isMulti(f) && f.options?.length !== 2) ||
    /\bnot\b|n['’]t\b/i.test(f.label)
  )
    return null;
  const sponsor = RE_SPONSOR_Q.test(f.label);
  const allowed = (t: string) =>
    /authori[sz]ed|\b(have|hold|possess)\b[^?]*\bauthori[sz]ation to work\b/i.test(t) || RE_ELIGIBLE.test(t);
  const authorized = allowed(f.label);
  // The employer's terms before the question, not the question: "will only employ those … without … sponsorship. Do you
  // … have permanent authorization to work …?" got a citizen's "No", they need no sponsorship (Fabrikam).
  const q = lastSentence(f.label);
  const terms = allowed(q) && !/sponsor/i.test(q) && /sponsor/i.test(f.label);
  // Asked alone: "authorized, or do you hold a work permit?" still asks whether they may work there.
  const permit = !sponsor && !authorized && RE_PERMIT.test(f.label) && !RE_VISA_TYPE.test(f.label);
  // "Authorized … without requiring sponsorship?" (Funnel): yes only if authorized and needing none.
  const without = authorized && (terms || /\bwithout\b[^?]*\bsponsor/i.test(f.label));
  if (!permit && !without && (sponsor === authorized || (authorized && /sponsor/i.test(f.label)))) return null;
  const only = (re: RegExp) => {
    const hits = (f.options ?? []).flatMap((o, i) => (re.test(o) ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
  };
  const e = entryFor(country, entries);
  // Soylent splits "Yes, … sponsorship now …" from "Yes, … in the future …": pick by when it is needed. Else a bare
  // "Yes" beside a qualified one (Sterling Cooper's "Yes (I have OPT / CPT)").
  const now = !e || e.requiresSponsorshipNow === "yes";
  const when = only(now ? /^yes\b.*\bnow\b/i : /^yes\b.*\bfuture\b/i);
  const yes = only(/^yes\b/i) >= 0 ? only(/^yes\b/i) : sponsor && when >= 0 ? when : only(/^yes\W*$/i);
  const no = only(/^no\b/i);
  if (f.options && (yes < 0 || no < 0)) return null;
  // No entry for the country: not authorized there, so sponsorship needed (and no visa or permit held).
  const says = !e
    ? [sponsor ? "yes" : "no"]
    : permit
      ? [holdsPermit(e)]
      : sponsor
        ? [e.requiresSponsorshipNow, ...(/future/i.test(f.label) ? [e.requiresSponsorshipFuture] : [])]
        : [e.authorized];
  const flip = (s: string) => (s === "yes" ? "no" : s === "no" ? "yes" : s);
  const all = !e
    ? ["no"]
    : [
        e.authorized,
        flip(e.requiresSponsorshipNow),
        ...(/future/i.test(f.label) ? [flip(e.requiresSponsorshipFuture)] : []),
      ];
  const answer = without
    ? all.includes("no")
      ? false
      : all.every((s) => s === "yes")
        ? true
        : null
    : says.includes("yes")
      ? true
      : says.every((s) => s === "no")
        ? false
        : null;
  if (answer === null) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["workAuthorization"] };
  if (text) return { ...base, text: answer ? "Yes" : "No" };
  if (!f.options) return yesNoDecision(f, answer, ["workAuthorization"]);
  const i = answer ? yes : no;
  if (sponsor || !belies(f.options[i], e)) return { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
  // Another question's options ("Authorized to work for any employer?": "No, I can work … without sponsorship" / "Yes, I
  // require sponsorship"): the one that is true says so in words, whatever it opens with.
  const swap = answer ? no : yes;
  const said = MAY_WORK.test(f.options[swap]) || NEEDS_SPONSOR.test(f.options[swap]);
  return said && !belies(f.options[swap], e)
    ? { ...base, optionIndexes: [swap], intendedAnswer: f.options[swap] }
    : null;
}

const MAY_WORK =
  /^(?!.*(\bnot\b|n['’]t\b|\bcannot\b|\bwith sponsor)).*\b(can|able to|authori[sz]ed to|eligible to|right to) (legally |lawfully )?work\b/i;
const NEEDS_SPONSOR = /^(?!.*(\bnot\b|n['’]t\b|\bwithout\b|\bno longer\b)).*\b(need|requir)\w*\b[^.]*\bsponsor/i;
/** Whether an option claims a right to work, or a need of sponsorship, that the country's entry denies. */
const belies = (option: string, e: Profile["workAuthorization"]["entries"][number] | undefined): boolean =>
  (MAY_WORK.test(option) && (!e || e.authorized === "no")) ||
  (NEEDS_SPONSOR.test(option) && e?.requiresSponsorshipNow === "no" && e.requiresSponsorshipFuture === "no");

/**
 * Whether an entry's right to work rests on a visa or work permit: a citizen or permanent resident holds neither. A
 * permit is checked first ("Open work permit (spouse of a Canadian citizen)"); a blank or other status says nothing.
 */
function holdsPermit(e: Profile["workAuthorization"]["entries"][number]): string {
  if (e.authorized !== "yes") return e.authorized;
  if (/\b(visa|permit)\b/i.test(e.status) || RE_VISA_TYPE.test(e.status)) return "yes";
  return /\bcitizen|\bpermanent residen(t|ce)\b|\bPR\b|\bgreen card\b/i.test(e.status) ? "no" : "";
}

/**
 * A right-to-work status list for a country where the profile needs sponsorship: its one option saying so. Octopus
 * Energy's London "what's your current right to work status?" got flagged rather than "I will need visa sponsorship
 * to start this role" for a Canadian with no UK entry.
 */
function needsSponsorshipDecision(
  f: FieldDescriptor,
  country: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  if (!country || !f.options || isMulti(f)) return null;
  const e = entryFor(country, entries);
  if (e && e.requiresSponsorshipNow !== "yes") return null;
  const hits = f.options.flatMap((o, i) =>
    /\b(need|require)\w*\b[^.]*\bsponsor/i.test(o) && !/\bfuture\b|\bnot\b|n['’]t\b|^no\b/i.test(o) ? [i] : [],
  );
  if (hits.length !== 1 || f.options.some((o) => /^yes\b/i.test(o))) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["workAuthorization"],
  };
}

/**
 * A work authorization status list for a country the profile is a citizen of: its one option saying so by
 * citizenship or nationality. Grey Lantern Co's "Your authorization to work in the country where you live" got "I am not
 * authorized to work in the country and need visa support" for a Canadian in Canada.
 */
function nationalityDecision(
  f: FieldDescriptor,
  country: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  if (!country || !f.options || isMulti(f)) return null;
  const e = entryFor(country, entries);
  if (e?.authorized !== "yes" || !/\bcitizen/i.test(e.status)) return null;
  const hits = f.options.flatMap((o, i) =>
    /\b(citizen\w*|nationality)\b/i.test(o) && !/\bnot\b|n['’]t\b|^no\b|\bsponsor|\bpermit\b/i.test(o) ? [i] : [],
  );
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["workAuthorization"],
  };
}

/**
 * Workday's "Citizenship Status" prompt lists countries, each holding its own "Citizen (Canada)", "Permanent Resident
 * (Canada)" …: searched for by that whole name. "Citizen" found every country's, "Canada" only the country (Allsafe).
 * A plain "Citizenship" list may name countries or their people: "Canad" finds "Canada" and "Canadian". Oracle's,
 * searched for "Citizen", offered and got "Vatican Citizen" (Lumon).
 */
function citizenshipPromptDecision(
  f: FieldDescriptor,
  country: string | undefined,
  entries: Profile["workAuthorization"]["entries"],
): Decision | null {
  const label = f.label.trim();
  const which = /^(country of )?(citizenship|nationality)( country)?\W*$/i.test(label);
  if ((!which && !/^citizenship status\W*$/i.test(label)) || (f.kind !== "dropdown" && f.kind !== "typeahead"))
    return null;
  if (which ? f.options : f.options?.some((o) => /citizen|resident/i.test(o))) return null;
  const citizen = (e?: (typeof entries)[number]) => (e && /^\W*(\w+ )?citizen\W*$/i.test(e.status) ? e : undefined);
  const e = citizen(country ? entryFor(country, entries) : undefined) ?? entries.find(citizen);
  // A country whose people's name starts as it does; the model knows "French" from "France".
  if (!e || (which && !/^\w{3,}(a|[^aeiou\W]y)$/i.test(e.country))) return null;
  const name = which ? e.country : `Citizen (${e.country})`;
  return {
    fieldId: f.id,
    action: "fill",
    intendedAnswer: name,
    searchQuery: which ? name.slice(0, -1) : name,
    confidence: "high",
    sources: ["workAuthorization"],
  };
}

/**
 * "Are you a U.S. citizen?" Yes/No from the status the profile gives that country: the audit flagged Encom's
 * "meet the special requirements …, specifically being a U.S. Citizen?" → "No" for a Canadian citizen. A list
 * ("citizen of Cuba, Iran, North Korea, or Syria?") is "Yes" when it names a country the profile is a citizen of, else
 * "No" only if the profile holds no other citizenship: such lists were left blank. "Permanent resident status in a
 * country outside the US?" asks about every other country, and citizenship there counts: it was flagged. Not a group
 * defined "regardless of their place of birth, citizenship or religion" (Slate Rock's visible minority got "No").
 */
function citizenDecision(
  f: FieldDescriptor,
  country: string | undefined,
  wa: Profile["workAuthorization"],
): Decision | null {
  const pr = /\bpermanent resident|\bgreen card\b/i.test(f.label);
  const asked = f.label.replace(/\b(regardless|irrespective|without regard)\b((?!\byou\b)[^.!?])*/gi, "");
  if (isMulti(f) || !RE_CITIZEN.test(asked) || /\bnot\b|n['’]t\b/i.test(f.label)) return null;
  // Without options (a lone box, a text box, an unread list): the answer in that form.
  const yes = f.options ? f.options.findIndex((o) => /^yes\b/i.test(o)) : 1;
  const no = f.options ? f.options.findIndex((o) => /^no\b/i.test(o)) : 0;
  if (yes < 0 || no < 0) return null;
  const inLabel = countriesIn(f.label);
  // Else the hint's, else the job's ("a citizen or permanent resident of the country where this job is located?").
  const hinted = countriesIn(f.hint ?? "");
  const named = inLabel.length ? inLabel : hinted.length ? hinted : country ? [country] : [];
  // The one country it asks about: named alone in the label, else the job's ("Do you have a green card?").
  const one = inLabel.length
    ? inLabel.length === 1 && !/[;:]|,[^,]*,/.test(f.label)
      ? inLabel[0]
      : undefined
    : hinted.length
      ? undefined
      : country;
  // "U.S. citizen or permanent resident?" also takes a green card.
  const holds = (status: string) => /citizen/i.test(status) || (pr && /permanent|resident|green card/i.test(status));
  let i: number;
  if (/\b(outside( of)?|other than|besides|except)\b/i.test(f.label)) {
    if (!named.length) return null;
    const others = wa.entries.filter((e) => !named.includes(canonicalCountry(e.country) ?? normalize(e.country)));
    if (others.some((e) => holds(e.status))) i = yes;
    else if (!pr && wa.noOtherCitizenship === "yes") i = no;
    else return null;
  } else if (one) {
    const status = entryFor(one, wa.entries)?.status ?? "none";
    if (!status) return null;
    i = holds(status) ? yes : no;
  } else if (named.some((c) => holds(entryFor(c, wa.entries)?.status ?? ""))) i = yes;
  else if (named.length && wa.noOtherCitizenship === "yes") i = no;
  else return null;
  if (!f.options) return yesNoDecision(f, i === yes, ["workAuthorization"]);
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["workAuthorization"],
  };
}

/** The job the profile marks current, or whose dates hold today. */
export const currentJob = (experience: Profile["experience"], today = todayIso().slice(0, 7)) =>
  experience.find((e) => e.company && (e.current || (e.startDate && (!e.endDate || e.endDate >= today))));

/**
 * "Current company?" or "current job title?" from the role the profile marks current. With none, the model named a
 * past one (an internship ended two months before, on Buynlarge, Zscaler and Endframe) or skipped a required box
 * (Acme): "N/A" if required, else blank. "Current or most recent employer" stays with the model.
 */
function currentCompanyDecision(f: FieldDescriptor, experience: Profile["experience"]): Decision | null {
  const label = normalize(f.label).replace(/^(what is |please (provide|enter) )?(the name of )?(your )?/, "");
  const company = /^current (company|employer)( name)?$/.test(label);
  const title = /^current (job )?(title|position)$/.test(label);
  if ((f.kind !== "text" && f.kind !== "textarea") || !(company || title)) return null;
  const now = currentJob(experience);
  const base = { fieldId: f.id, confidence: "high" as const, sources: ["experience"] };
  if (now && (company || now.title)) return { ...base, action: "fill", text: company ? now.company : now.title };
  return f.required ? { ...base, action: "fill", text: NOT_APPLICABLE } : { ...base, action: "skip" };
}

/**
 * "Other School (if not in school picklist)": the profile's school. iCIMS's picklist lacks most schools outside the
 * US, so it takes "Other" (fill/engine.ts) and this box names the school; the model skipped it as optional.
 */
function otherSchoolDecision(f: FieldDescriptor, education: Profile["education"]): Decision | null {
  if (f.kind !== "text" || !/^other (school|college|university|institution)\b/i.test(f.label.trim())) return null;
  const school = education.find((e) => e.school)?.school;
  return school ? { fieldId: f.id, action: "fill", text: school, confidence: "high", sources: ["education"] } : null;
}

/**
 * "Do you currently work at/for …?" with no current role in the profile: "No". Trey Research's "currently work at a company
 * or partner that uses or sells Trey Research products?" was left blank.
 */
function notWorkingDecision(f: FieldDescriptor, experience: Profile["experience"]): Decision | null {
  if (isMulti(f) || !/^(do|are) you currently (work|employed)\w*\b[^?]*\b(at|for|by)\b/i.test(f.label)) return null;
  const today = todayIso().slice(0, 7);
  if (experience.some((e) => e.current || (e.startDate && (!e.endDate || e.endDate >= today)))) return null;
  return yesNoDecision(f, false, ["experience"]);
}

const RE_CONTACT_EMPLOYER = /\b(?:may|can|could) we contact\b[^?]*\b(?:employer|supervisor|manager|company)s?\b/i;
/**
 * "May we contact your current / previous employer?", and a job entry's "May we contact this employer?": the Profile's
 * answer for each it asks about. With no current role, "Not applicable" when offered (Munson's required one was blank).
 */
function contactEmployerDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  if (isMulti(f) || !RE_CONTACT_EMPLOYER.test(f.label)) return null;
  const { experience, background } = profile;
  const working = !!currentJob(experience);
  const entry = RE_ENTRY_SECTION.exec(f.section ?? "");
  const past = /\b(previous|past|former|prior)\b/i.test(f.label);
  const current =
    /\b(current|present)\b/i.test(f.label) ||
    (!past && (entry ? !!experience[(Number(entry[2]) || 1) - 1]?.current : working));
  if (current && !past && !working) {
    const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["experience"] };
    if (f.kind === "text" || f.kind === "textarea") return { ...base, text: NOT_APPLICABLE };
    // An unread list may hold "Not applicable": its options decide.
    if (!f.options && f.kind !== "checkbox") return null;
    const na = f.options?.findIndex((o) => /\bnot (applicable|currently employed)\b|^n\/?a\b/i.test(o)) ?? -1;
    if (na >= 0) return { ...base, optionIndexes: [na], intendedAnswer: f.options![na] };
  }
  const answers = [
    ...(current && (working || !past) ? [background.contactCurrentEmployer] : []),
    ...(past || !current ? [background.contactPastEmployers] : []),
  ];
  if (answers.includes("")) return unsetFlag(f.id, "Set whether your employers may be contacted in your Profile");
  return yesNoDecision(f, !answers.includes("no"), ["background"]);
}

/**
 * "Do you hold / are you eligible for a (U.S.) security clearance?" for a U.S. job or one the label names, when the
 * profile says none is held and no U.S. citizenship, which U.S. clearances require: "No". Ollivander's were flagged.
 */
function clearanceDecision(f: FieldDescriptor, job: string | undefined, profile: Profile): Decision | null {
  const l = f.label;
  if (isMulti(f) || !/\bsecurity clearance\b/i.test(l) || /\bnot\b|n['’]t\b|\bunable\b/i.test(l)) return null;
  const held = profile.workAuthorization.securityClearance.trim();
  if ((held && held !== "None") || (countryIn(l) ?? job) !== US) return null;
  if (/citizen/i.test(entryFor(US, profile.workAuthorization.entries)?.status ?? "")) return null;
  if (!held) return unsetFlag(f.id, "Set your security clearance in your Profile");
  return yesNoDecision(f, false, ["workAuthorization"]);
}

/** "Do you have a valid SIN?" from the Profile: the content script lets it past the sensitive check only then. */
function sinDecision(f: FieldDescriptor, wa: Profile["workAuthorization"]): Decision | null {
  const answer = sinAnswer(f, wa.hasSin, needsNoCanadianPermit(wa.entries));
  if (!answer) return null;
  const base = { fieldId: f.id, confidence: "high" as const, sources: ["workAuthorization"] };
  if (f.kind === "checkbox") return { ...base, action: "fill", checked: true };
  if (!f.options) return { ...base, action: "fill", intendedAnswer: answer === "yes" ? "Yes" : "No" };
  const hits = f.options.flatMap((o, i) => (new RegExp(`^${answer}\\b`, "i").test(o.trim()) ? [i] : []));
  return hits.length === 1
    ? { ...base, action: "fill", optionIndexes: hits, intendedAnswer: f.options[hits[0]] }
    : { ...base, action: "flag", note: "No option matches your Profile's SIN answer" };
}

/**
 * A country's status picked from a list naming its citizen, permanent resident and a catch-all (Metacortex's
 * export-control "Are you any of the following?": "Other" for a Canadian, which the model flagged instead; Wonka's
 * "Working Rights in Singapore" was left blank, Qualtrics' "Individual born or naturalized in Mexico" list flagged).
 */
function statusDecision(f: FieldDescriptor, entries: Profile["workAuthorization"]["entries"]): Decision | null {
  if (!f.options || isMulti(f)) return null;
  const only = (re: RegExp) => {
    const hits = f.options!.flatMap((o, i) => (re.test(o) ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
  };
  const citizen = only(/\bcitizen\b|\bborn or naturali[sz]ed\b/i);
  const resident = only(/\bpermanent resident\b|\bgreen ?card\b/i);
  const other = only(/^(other|none( of the above)?|neither|not applicable|n\/a)\b/i);
  const country = citizen < 0 ? undefined : countryIn(f.options[citizen]);
  if (!country || resident < 0 || other < 0) return null;
  const status = entryFor(country, entries)?.status ?? "none";
  if (!status || /refugee|asyl/i.test(status)) return null;
  const i = /citizen/i.test(status) ? citizen : /permanent|green ?card/i.test(status) ? resident : other;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["workAuthorization"],
  };
}

/** Months of work experience in the profile, end dates included ("2025-02" to "2025-09" is 8). */
function experienceMonths(experience: Profile["experience"]): number {
  const month = (d: string) => {
    const [y, m] = d.split("-").map(Number);
    return y * 12 + (m || 1) - 1;
  };
  return experience.reduce((sum, e) => {
    const end = e.current || !e.endDate ? todayIso() : e.endDate;
    return e.startDate ? sum + Math.max(0, month(end) - month(e.startDate) + 1) : sum;
  }, 0);
}

/**
 * "How many years of experience?" when even the candidate's total experience is under the lowest bracket's top
 * ("Less than 2", "0-1 years"): relevant experience can only be less. The model picked "2,4" for 11 months. Some
 * experience below a lowest "1-2 years" with nothing under it is nearest that: Blue Anchor Co's got "3-5 years".
 */
function experienceDecision(f: FieldDescriptor, months: number, jobMinimum: boolean): Decision | null {
  if (!f.options || isMulti(f) || !/\bhow many years\b|\byears of\b.*\bexperience\b/i.test(f.label)) return null;
  // Time as a site's user isn't work ("How many years have you been active on the platform?").
  if (/\b(active|a (member|user|customer|player)|an account)\b/i.test(f.label) && !/\bexperience\b/i.test(f.label))
    return null;
  if (jobMinimum || hasExperienceMinimum(`${f.label} ${f.hint ?? ""}`)) return null;
  const tops = f.options.map((o) => {
    const n = (o.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    if (/^(less than|under|fewer than|<)/i.test(o.trim()) && n.length === 1) return { low: 0, top: n[0] };
    if (n.length === 2 && n[0] < n[1]) return { low: n[0], top: n[1] };
    return null;
  });
  const lows = tops.flatMap((t) => (t ? [t.low] : []));
  const i = tops.findIndex((t) => t && t.low === Math.min(...lows));
  // Below the lowest bracket's floor too ("1-2" when there is also "None"): the model decides.
  const lower = f.options.some((o, k) => !tops[k] && /\b(none|no experience|0)\b|^(less than|under|<)/i.test(o));
  if (i < 0 || months / 12 >= tops[i]!.top || (months / 12 < tops[i]!.low && (lower || !months))) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["experience"],
  };
}

/**
 * "Are you able to work from our office 3 days a week?" (plain Yes/No) for a candidate open to on-site or hybrid work
 * and to relocating: "Yes". Pied Piper's got "No"; the audit blanked Plaid's. Where they live stays with the model.
 */
function officeDecision(f: FieldDescriptor, prefs: Profile["preferences"]): Decision | null {
  const l = f.label;
  if (isMulti(f) || !/\b(office|on-?site|in[- ]person)\b/i.test(l)) return null;
  if (!/\b(able|willing|can you|comfortable|commit|open|excited)\b/i.test(l)) return null;
  // Where the candidate is, not where the office is ("office (located at 441 9th Avenue)", Wernham Hogg).
  const where =
    /\b(are you|you are|you're|currently) (located|based|living|local)\b|\b(you|currently) (live|reside)\b/i;
  if (where.test(l) || /\breside\b|\bnot\b|n['’]t\b/i.test(l) || prefs.willingToRelocate !== "yes") return null;
  const daily = /\b(5|five) days\b|\bevery ?day\b|\bfully on-?site\b/i.test(l);
  if (!prefs.workArrangement.some((w) => w === "onsite" || (!daily && w === "hybrid"))) return null;
  if (!f.options) return yesNoDecision(f, true, ["preferences"]);
  // A lone plain "Yes": not "Yes, I live in Campinas", nor beside "Yes but I would need to relocate" (Zip).
  const yes = f.options.flatMap((o, i) => (/^yes\b/i.test(o) ? [i] : []));
  if (yes.length !== 1 || !/^yes\W*$/i.test(f.options[yes[0]]) || !f.options.some((o) => /^no\b/i.test(o))) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: yes,
    intendedAnswer: f.options[yes[0]],
    confidence: "high",
    sources: ["preferences"],
  };
}

/**
 * "Are you local to Kitchener and willing to work onsite?" for a candidate in another province or state: No, however
 * willing (Globex's got "Yes" for Nelson, BC). Their own city is a Yes; a place nearby stays with the model.
 */
function localToDecision(f: FieldDescriptor, address: Profile["personal"]["address"]): Decision | null {
  if (isMulti(f) || !/\bare you (currently )?local to\b/i.test(f.label)) return null;
  if (/\brelocat|\bnot\b|\bor\b/i.test(f.label)) return null;
  const words = ` ${normalize(f.label)} `;
  const city = normalize(address.city);
  const hub = Object.keys(HUB_REGIONS).find((c) => words.includes(` ${c} `));
  // "local to New Jersey and able to …" (Rossum).
  const named =
    /\blocal to (?:the )?([\w .'’-]+?)(?= (?:and|with|for|area|region)\b|[,?(]|$)/i.exec(f.label)?.[1] ?? "";
  const there = regionCode(named) ?? (hub && HUB_REGIONS[hub]);
  const region = regionCode(address.regionCode || address.region);
  const here = (!!city && words.includes(` ${city} `)) || (!!region && regionCode(named) === region);
  if (!here && !(there && region && there !== region)) return null;
  return yesNoDecision(f, here, ["personal.address"]);
}

/**
 * "Are you located in or willing to relocate to the United Kingdom?" for a candidate living in another country, from
 * the relocation preference: Carrington's got "No, and I am not willing to relocate." for one willing to go anywhere.
 * The same country stays with the model unless the named hub is in another province or state: Munson's "office in
 * Toronto … are you open to relocating?" got "I already reside within commutable distance to Toronto" for BC.
 */
function relocationDecision(
  f: FieldDescriptor,
  prefs: Profile["preferences"],
  address: Profile["personal"]["address"],
): Decision | null {
  const willing = prefs.willingToRelocate;
  // Negation in the question itself, not in a lead-in clause ("if you do not reside …, are you open to relocating?").
  const ask = f.label.replace(/\bif you (do not|don['’]t)\b[^,?]*,/i, "");
  if (isMulti(f) || !/\brelocat/i.test(ask) || /\bnot\b|n['’]t\b/i.test(ask) || /^if\b/i.test(f.label)) return null;
  // Living there already, not moving there ("Will you be residing in the Netherlands …, without the need for relocation?").
  if (/\b(without|no need)\b[^?]*\brelocat/i.test(ask)) return null;
  if ((willing !== "yes" && willing !== "no") || !/^(any(where)?)?$/i.test(prefs.relocationNotes.trim())) return null;
  const words = ` ${normalize(f.label)} `;
  const hub = Object.keys(HUBS).find((c) => words.includes(` ${c} `));
  const there = countryIn(f.label) ?? (hub ? (canonicalCountry(HUBS[hub]) ?? HUBS[hub]) : undefined);
  const mine = canonicalCountry(address.country);
  const region = regionCode(address.regionCode || address.region);
  const elsewhere = there !== mine || (hub && HUB_REGIONS[hub] && region && HUB_REGIONS[hub] !== region);
  if (!there || !mine || !elsewhere) return null;
  if (!f.options) return yesNoDecision(f, willing === "yes", ["preferences.willingToRelocate"]);
  const neg = /\bnot\b|n['’]t\b|\bunwilling\b|\bunable\b/i;
  const only = (ok: (o: string) => boolean) => {
    const hits = f.options!.flatMap((o, i) => (ok(o) ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
  };
  const yes = willing === "yes";
  const named = only((o) => /\brelocat/i.test(o) && neg.test(o) !== yes);
  const i = named >= 0 ? named : only((o) => (yes ? /^yes\W*$/i : /^no\W*$/i).test(o.trim()));
  if (i < 0) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["preferences.willingToRelocate"],
  };
}

// Where a split state's time zones differ, its most populous one.
const ZONES: [string, RegExp, string[]][] = (
  [
    // Abbreviations in capitals only: not "at", "et".
    ["Pacific", /\b[Pp]acific\b|\bP[SD]?T\b/, "BC WA OR CA NV"],
    ["Mountain", /\b[Mm]ountain\b|\bM[SD]?T\b/, "AB CO UT NM WY MT ID AZ"],
    ["Central", /\b[Cc]entral\b(?! [Ee]urop)|\bC[SD]?T\b/, "SK MB TX IL MN WI IA MO AR LA MS AL OK KS NE SD ND TN"],
    [
      "Eastern",
      /\b[Ee]astern\b(?! [Ee]urop)|\bE[SD]?T\b/,
      "ON QC NY NJ PA MA CT RI VT NH ME DE MD DC VA WV NC SC GA FL OH MI IN KY",
    ],
    ["Atlantic", /\b[Aa]tlantic\b|\bA[SD]?T\b/, "NB NS PE"],
  ] as const
).map(([name, re, codes]) => [name, re, codes.split(" ")]);

/**
 * "What time zone are you based in?" from a Canadian or US address: Sarif's "Pacific Time (PT)" for British
 * Columbia was rejected by the audit.
 */
function timezoneDecision(f: FieldDescriptor, address: Profile["personal"]["address"]): Decision | null {
  if (!/\btime ?zone\b/i.test(f.label) || isMulti(f) || !/^(text|textarea|select|dropdown|radio_group)$/.test(f.kind))
    return null;
  const code = regionCode(address.regionCode || address.region);
  const zone = code && ZONES.find(([, , codes]) => codes.includes(code));
  if (!zone) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["personal.address"] };
  // Northwind's "What country and time zone are you based in?" wants both.
  const text = /\bcountry\b/i.test(f.label) ? `${address.country}, ${zone[0]} Time` : `${zone[0]} Time`;
  if (!f.options) return f.kind === "text" || f.kind === "textarea" ? { ...base, text } : null;
  const hits = f.options.flatMap((o, i) => (zone[1].test(o) ? [i] : []));
  return hits.length === 1 ? { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] } : null;
}

/**
 * "Highest level of education you have obtained/completed?" while no degree is finished yet: high school. Vandelay's
 * got "Bachelor's Degree" for a student graduating in 2028. With a finished degree, the model decides, as it does
 * for "completed or are pursuing" (iCIMS's got high school).
 */
function obtainedEducationDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const done = /\b(obtained|completed|attained|earned|achieved|received|finished)\b/i;
  // A list not read yet (SuccessFactors' typeahead got "Bachelor's Degree" from the model): its search finds it.
  const unread = !f.options && (f.kind === "typeahead" || f.kind === "dropdown");
  const typed = !f.options && (f.kind === "text" || f.kind === "textarea");
  if (
    (!f.options && !unread && !typed) ||
    isMulti(f) ||
    !/\bhighest\b/i.test(f.label) ||
    !/\b(education|degree)\b/i.test(f.label)
  )
    return null;
  if (
    !done.test(f.label) ||
    /\b(pursu\w*|enrolled|in progress|working (toward|on))\b|\bnot\s+(yet\s+)?(completed?|finished|obtained)\b/i.test(
      f.label,
    )
  )
    return null;
  // An education entry's "Highest Degree Achieved" (Uroboros's, beside its school) is that entry's degree.
  if (RE_ENTRY_SECTION.test(f.section ?? "")) return null;
  if (!profile.highSchool.graduationYear) return null;
  const today = todayIso().slice(0, 7);
  const finished = profile.education.some(
    (e) =>
      e.currentlyEnrolled !== "yes" &&
      !!(e.endDate || e.expectedGraduation) &&
      (e.endDate || e.expectedGraduation) <= today,
  );
  if (finished || !profile.education.length) return null;
  if (typed)
    return {
      fieldId: f.id,
      action: "fill",
      text: "High School",
      confidence: "high",
      sources: ["highSchool", "education"],
    };
  if (!f.options)
    return {
      fieldId: f.id,
      action: "fill",
      intendedAnswer: "High School",
      searchQuery: "High School",
      confidence: "high",
      sources: ["highSchool", "education"],
    };
  // Part of a degree done: a list's "Some College" says just that, beyond high school (Contoso's BambooHR lists
  // "GED or Equivalent", "High School", "Some College", …, and the model took "High School").
  const attending = profile.education.some(
    (e) => e.currentlyEnrolled === "yes" || (!!e.startDate && e.startDate <= today),
  );
  const some = f.options.flatMap((o, i) => (/\bsome (college|university|post-?secondary)\b/i.test(o) ? [i] : []));
  const hits =
    attending && some.length === 1
      ? some
      : f.options.flatMap((o, i) => (/\bhigh school\b|\bsecondary\b|\bGED\b/i.test(o) ? [i] : []));
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["highSchool", "education"],
  };
}

/** Degree levels, lowest first, as profile entries and options word them. */
const DEGREE_LEVELS: [Profile["education"][number]["degreeLevel"], RegExp][] = [
  ["diploma", /\bdiploma\b|\bcertificate\b/i],
  ["associate", /\bassociate/i],
  ["bachelor", /\bbachelor|\bundergrad\w*|\bb\.?\s?(a|s|sc|eng|comm)\b/i],
  ["master", /\bmaster|\bm\.?\s?(s|sc|eng|a|asc)\b|\bmba\b/i],
  ["doctorate", /\bph\.?\s?d\b|\bdoctor/i],
];
const RE_SCHOOL_LEVEL = /\bhigh school\b|\bsecondary\b|\bGED\b/i;
// DEGREE_LEVELS' names, typed or searched for.
const DEGREE_NAMES = ["Diploma", "Associate Degree", "Bachelor's Degree", "Master's Degree", "Doctorate"];

/**
 * "Highest Degree (Completed or Not Completed)" (Oscorp's iCIMS) or "completed or are pursuing": the highest level among
 * the education entries, in progress or not. The model answered Oscorp's "High School" for a bachelor's student.
 */
function pursuedEducationDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const typed = f.kind === "text" || f.kind === "textarea";
  if (
    (!f.options && !typed && f.kind !== "dropdown" && f.kind !== "typeahead") ||
    isMulti(f) ||
    !/\bhighest\b/i.test(f.label) ||
    !/\b(education|degree)\b/i.test(f.label) ||
    !/\bnot\s+(yet\s+)?(completed?|finished|obtained)\b|\bpursu\w*|\bin progress\b|\bworking (toward|on)\b/i.test(
      f.label,
    ) ||
    RE_ENTRY_SECTION.test(f.section ?? "")
  )
    return null;
  const levelOf = (e: Profile["education"][number]) =>
    DEGREE_LEVELS.findIndex(([l, re]) => e.degreeLevel === l || (!e.degreeLevel && re.test(e.degree)));
  const top = Math.max(-1, ...profile.education.map(levelOf));
  if (top < 0) return null;
  if (!f.options) {
    const name = DEGREE_NAMES[top];
    const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["education"] };
    // Searched by its stem: lists word it "Bachelors", "Bachelor's Degree", "Bachelor of Science".
    return typed ? { ...base, text: name } : { ...base, intendedAnswer: name, searchQuery: name.split(/['’ ]/)[0] };
  }
  const re = DEGREE_LEVELS[top][1];
  const hits = f.options.flatMap((o, i) => (re.test(o) && !RE_SCHOOL_LEVEL.test(o) ? [i] : []));
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["education"],
  };
}

/**
 * "Yes" to remote-work basics (consistent internet, power, a phone, a place to work) and to English fluency when the
 * profile lists English as fluent or better. Datum's were all rejected by the audit.
 */
function basicsDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  if (isMulti(f) || /\bnot\b|n['’]t\b/i.test(f.label)) return null;
  const setup =
    /^(do|will) you have\b[^?]*\b(internet|power|electricity|phone|cellular|remote work environment|workspace)\b/i.test(
      f.label,
    );
  const english = /\b(fluent|proficient|fluency|proficiency)\b[^?]*\bEnglish\b/i.test(f.label);
  if (!setup && !english) return null;
  if (english) {
    const listed = profile.skills.languages.find((l) => /^english$/i.test(l.language.trim()));
    if (!listed?.proficiency) return unsetFlag(f.id, "Add English to the languages in your Profile");
    if (!/native|fluent|bilingual|professional|advanced/i.test(listed.proficiency)) return null;
  }
  return yesNoDecision(f, true, [english ? "skills.languages" : "preferences"]);
}

/**
 * "Language skills (check all that apply)": the profile's languages. Ollivander's
 * got only "English (ENG)", leaving out another the profile lists.
 */
function languagesDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  if (!f.options || !isMulti(f) || !/\blanguages?\b/i.test(f.label)) return null;
  const names = profile.skills.languages.map((l) => normalize(l.language)).filter(Boolean);
  // Left out, it would say the candidate speaks none.
  if (!names.includes("english") && f.options.some((o) => /\benglish\b/i.test(o)))
    return unsetFlag(f.id, "Add English to the languages in your Profile");
  const opts = f.options.map((o) => normalize(o).split(" "));
  const picks = names.map((n) => {
    const hits = opts.flatMap((words, i) => (words.join(" ").startsWith(n) || words.includes(n) ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
  });
  if (!picks.length || picks.includes(-1)) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [...new Set(picks)],
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: ["skills.languages"],
  };
}

/** A technology's name for comparing: "React.js", "ReactJS" and "React" read alike. */
const techName = (t: string) => {
  const n = t.toLowerCase().replace(/\s+/g, "");
  return n.replace(/\.?js$/, "") || n;
};
const techNames = (t: string) =>
  t
    .split(/[/,()]| or /)
    .map(techName)
    .filter(Boolean);

/**
 * "Which languages are you proficient in?" (checklist of technologies): each one the profile's skills or projects
 * name. Nimbus's got Python and Java, leaving out the profile's TypeScript and C++.
 */
function skillsDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  if (!f.options || !isMulti(f) || /\bnot\b|n['’]t\b/i.test(f.label)) return null;
  if (!/\b(languages?|technolog\w*|frameworks?|tools?|skills?|tech stack)\b/i.test(f.label)) return null;
  // In the profile's order: "select up to 3" keeps the ones it lists first.
  const known = [
    ...profile.skills.technical,
    ...profile.skills.soft,
    ...profile.projects.flatMap((p) => p.tech),
  ].flatMap(techNames);
  const rank = (o: string) =>
    Math.min(
      ...techNames(o)
        .map((n) => known.indexOf(n))
        .filter((r) => r >= 0),
    );
  const max = Number(f.label.match(/\b(?:up to|at most|max(?:imum)?(?: of)?|top)\s+(\d)\b/i)?.[1]) || undefined;
  const picks = f.options
    .flatMap((o, i) => (Number.isFinite(rank(o)) ? [i] : []))
    .sort((a, b) => rank(f.options![a]) - rank(f.options![b]))
    .slice(0, max)
    .sort((a, b) => a - b);
  if (!picks.length) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: ["skills.technical", "projects"],
  };
}

/**
 * "How many prior internships have you had?" and "How many work terms have you completed?": the Profile's own counts.
 * Counted from its roles, an 8-month co-op was one term or two, as the form had it.
 */
function termsDoneDecision(f: FieldDescriptor, coop: Profile["coop"]): Decision | null {
  // Not a stretch of time ("How many months … in an internship?" got "2", STAGG), nor terms still to come.
  if (/\bhow many\s+(\w+\s+)?(hours|days|weeks|months|years)\b|\b(will you|available|remaining)\b/i.test(f.label))
    return null;
  if (!/\bhow many\b[^?]*\b(internships?|co-?ops?|work[- ]terms?)\b/i.test(f.label) || isMulti(f)) return null;
  const terms = /\bwork[- ]terms?\b/i.test(f.label);
  const done = terms ? coop.workTermsCompleted : coop.internshipsCompleted;
  if (!done) return unsetFlag(f.id, `Add your completed ${terms ? "work terms" : "internships"} to your Profile`);
  const n = Number(done);
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["coop"] };
  if (!f.options)
    return /^(text|textarea|number)$/.test(f.kind) ? { ...base, text: done } : { ...base, intendedAnswer: done };
  const hits = f.options.flatMap((o, i) => {
    const m = (o.match(/\d+/g) ?? []).map(Number);
    const ok =
      m.length === 2 ? n >= m[0] && n <= m[1] : m.length === 1 && /\+|or more/.test(o) ? n >= m[0] : m[0] === n;
    return ok || (n === 0 && /^(none|no|zero)\b/i.test(o)) ? [i] : [];
  });
  return hits.length === 1 ? { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] } : null;
}

const RE_ATTACH_DOC = /\b(transcript|cover letter|portfolio|writing sample)s?\b/i;

/**
 * "Have you attached your unofficial transcript?" on a page whose only upload box is the résumé: nothing else went in.
 * Consolidated Messenger's got "Yes, my unofficial transcript has been attached". Pages with a box that could hold it are left to
 * the AI; so are pages with no upload box at all (the file may have gone in on an earlier page). Yes for a transcript
 * with a box of its own: Vehement dropped an application that answered No.
 */
function attachedDecision(
  f: FieldDescriptor,
  uploads: string[] | undefined,
  documents: DocumentMeta[],
): Decision | null {
  const doc = RE_ATTACH_DOC.exec(f.label)?.[1].toLowerCase();
  if (!doc || !uploads?.length || !/\b(attach|upload|includ|submitt?)\w*\b/i.test(f.label)) return null;
  if (!/^(have|did|are|is|has)\b/i.test(f.label.trim()) && !/\b(have|did) you\b/i.test(f.label)) return null;
  if (uploads.some((u) => new RegExp(`\\b${doc}`, "i").test(u)))
    return doc === "transcript" && f.options && !isMulti(f) && documents.some((d) => d.kind === "transcript")
      ? yesNoDecision(f, true, ["documents"])
      : null;
  if (uploads.some((u) => RE_ANY_DOC_BOX.test(u.trim()))) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["documents"] };
  if (f.kind === "text" || f.kind === "textarea")
    return { ...base, text: `No: this application has no place to upload my ${doc}. I can send it on request.` };
  return isMulti(f) ? null : yesNoDecision(f, false, ["documents"]);
}

/**
 * "How do you pronounce your name?": the Profile's own words, never made up. Green Harbour Co's "Name pronounciation" got the pronouns, and
 * Cyberdyne's "how your name is pronounced phonetically" a made-up one. Sense Net's "Preferred name and
 * pronunciation" also asks the preferred name: that part is filled alone when the pronunciation is unset.
 */
function pronunciationDecision(f: FieldDescriptor, p: Profile["personal"]): Decision | null {
  if (!/\bpronoun(ce|ced|ci?ation)\b|\bpronunciation\b/i.test(f.label)) return null;
  const said = p.namePronunciation.trim();
  const name = /\bpreferred (first )?name\b/i.test(f.label) ? p.preferredName || p.firstName : "";
  const text = name && said ? `${name} (${said})` : name || said;
  return text && (f.kind === "text" || f.kind === "textarea")
    ? { fieldId: f.id, action: "fill", text, confidence: "high", sources: ["personal.namePronunciation"] }
    : unsetFlag(f.id, "Add how your name is pronounced to your Profile");
}

/** What an availability answer rests on: the dates, and the months when only some are selected. */
const availabilitySources = (profile: Profile) => [
  "preferences.earliestStartDate",
  "preferences.availableUntil",
  ...(monthSet(profile) ? ["coop.availableMonths"] : []),
];

const RE_DATE_RANGE = /\b([a-z]{3,9})\.? (\d{1,2}),? ?(\d{4})?\s*[-–—]\s*([a-z]{3,9})\.?,? (\d{1,2}),? ?(\d{4})\b/i;

/**
 * "Indicate all cohort dates you would be able to work": each dated option inside the profile's availability window.
 * Blue Harbour Co's got two of its five, all of which fell between the earliest start and the available-until date.
 */
function cohortDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const prefs = profile.preferences;
  if (!f.options || !isMulti(f) || !prefs.earliestStartDate || !prefs.availableUntil) return null;
  const iso = (mon: string, day: string, year: string) => {
    const m = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
    return m ? `${year}-${String(m).padStart(2, "0")}-${day.padStart(2, "0")}` : "";
  };
  const fits = f.options.map((o) => {
    const r = RE_DATE_RANGE.exec(o);
    if (!r) return null;
    const [start, end] = [iso(r[1], r[2], r[3] ?? r[6]), iso(r[4], r[5], r[6])];
    return start && end
      ? start >= prefs.earliestStartDate &&
          end <= prefs.availableUntil &&
          monthsAllowed(profile, monthsBetween(monthNumber(start), monthNumber(end)))
      : null;
  });
  if (fits.includes(null) || !fits.includes(true)) return null;
  const picks = fits.flatMap((ok, i) => (ok ? [i] : []));
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: availabilitySources(profile),
  };
}

// A term's middle month, to place it in the availability window.
const TERM_MID: [RegExp, number][] = [
  [/\bwinter\b/i, 2],
  [/\bspring\b/i, 4],
  [/\bsummer\b/i, 7],
  [/\b(fall|autumn)\b/i, 10],
];

/**
 * Whether the selected months hold a term a text names: one of its ranges ("Winter (January - May)"), else a season's
 * middle month. True when it names neither.
 */
function termAllowed(profile: Profile, text: string): boolean {
  const spans = monthSpans(text);
  const terms = spans.length ? spans : TERM_MID.filter(([re]) => re.test(text)).map(([, mid]) => [mid - 1]);
  return !terms.length || terms.some((months) => monthsAllowed(profile, months));
}

/** Whether a term option ("Summer 2027", "Winter (January - May)") suits the profile; null when it names no season. */
function termFits(o: string, profile: Profile): boolean | null {
  const { earliestStartDate: from, availableUntil: to } = profile.preferences;
  const season = TERM_MID.find(([re]) => re.test(o));
  if (!season) return null;
  if (!termAllowed(profile, o)) return false;
  const year = o.match(/\b20\d\d\b/)?.[0];
  if (!year) return true;
  const mid = `${year}-${String(season[1]).padStart(2, "0")}`;
  return !!from && mid >= from.slice(0, 7) && (!to || mid <= to.slice(0, 7));
}

/**
 * "Which term(s) would you like to be considered for?" (checklist of seasons): each term inside the availability
 * window and in the months the profile selects ("All" for any). Etched's "Winter (January - May)" and "Summer
 * (May - August)" were left blank. Asked for one ("which term works for you?", "winter or summer internship?"),
 * the term the posting is for ("… Intern - Summer 2027": Amazon's first choice of season got "Winter" beside summer
 * dates), else the first that fits: Grey Lantern Co's and Daggett's were left blank. Not a second or later choice, which
 * depends on the first: Amazon's got the first choice's season again.
 */
function termsDecision(f: FieldDescriptor, profile: Profile, job: JobContext | null): Decision | null {
  const asks = isMulti(f) ? /\b(terms?|semesters?|seasons?)\b/i : /\b(terms?|semesters?|seasons?|internship)\b/i;
  if (!f.options || !asks.test(f.label) || !profile.preferences.earliestStartDate) return null;
  if (/\b(second|2nd|third|3rd|next|alternat\w+|back-?up)\s+(choice|preference|option|pick)\b/i.test(f.label))
    return null;
  // "Other" beside the terms names none (Rippling: left to the AI, every term got ticked, two before the start date).
  const fits = f.options.map((o) =>
    /^(others?|none( of (the above|these))?|n\/?a)\b/i.test(o) ? false : termFits(o, profile),
  );
  if (fits.includes(null) || !fits.includes(true)) return null;
  const fit = fits.flatMap((ok, i) => (ok ? [i] : []));
  // The posting's season: its title's, else the one season the top of its page names (an apply page's header).
  const top = [job?.header, job?.text].map((t) => (t ?? "").slice(0, 300)).join(" ");
  const seasons = [job?.jobTitle ?? "", top].map((t) => TERM_MID.filter(([re]) => re.test(t)));
  const named = (seasons[0].length ? seasons[0] : seasons[1].length === 1 ? seasons[1] : [])[0]?.[0];
  const own = named ? fit.filter((i) => named.test(f.options![i])) : [];
  const picks = isMulti(f) ? fit : (own.length ? own : fit).slice(0, 1);
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: ["preferences.earliestStartDate", "preferences.availableUntil", "coop.availableMonths"],
  };
}

/** An option's length in months: "4 months", "8-month term", "12 months (3 terms)". */
const monthsIn = (o: string) => Number(o.match(/\b(\d{1,2})[- ]?months?\b/i)?.[1]) || null;
/** "4-6 months", "Less than 4 months", "9 months +": not one length. */
const RE_NOT_ONE_LENGTH =
  /(?<!\d)\d{1,2}\s*(?:[-–—]|to|or)\s*\d{1,2}[- ]?months?\b|[<>≤≥+]|\b(?:less|more|longer|under|over|up to|at least|at most|min\w*|max\w*)\b/i;

/**
 * "Which work term lengths are you available for? (select all that apply)": each length among the profile's
 * acceptable ones ("All" for any). The AI ticked only the posting's own 8 months for a candidate open to all. Asked
 * for one, with two or more that suit, the list's "Either": JazzHR's got "Jan–Aug 2027 (8 months)". Else, of lengths
 * that suit and fit the availability dates, the one the posting names, else the best by the profile's preference
 * (Black Mesa' "6 months" / "8 months" for a candidate open to any got the shorter, not the longest).
 * Only for plain "N months" lists: every other wording is the AI's to read (SCREENING_POLICY), not a pattern to add.
 */
function termLengthsDecision(f: FieldDescriptor, profile: Profile, job: JobContext | null): Decision | null {
  const lengths = profile.coop.acceptableTermLengths.map((t) => t.trim()).filter(Boolean);
  if (!f.options || !lengths.length || f.options.some((o) => RE_NOT_ONE_LENGTH.test(o))) return null;
  // Bare lengths ("4 months", "8 months") answer any wording: Lamna's "indicate your availability for the internship".
  const bare = f.options.every((o) => /^\d{1,2}[- ]?months?$/i.test(o.trim()));
  if (
    !bare &&
    !/\b(lengths?|durations?|how long|months?)\b/i.test(f.label) &&
    (isMulti(f) || !/\bterms?\b/i.test(f.label))
  )
    return null;
  const months = f.options.map(monthsIn);
  const any = lengths.some((t) => /^(all|any)$/i.test(t));
  const ok = new Set(lengths.map(monthsIn));
  const cap = availableMonths(profile);
  // Only some months selected: a length must fit in a stretch of them, and an option's own months must be among them.
  const some = !!monthSet(profile);
  const inMonths = (m: number, o: string) => !some || (m <= cap && termAllowed(profile, o));
  const fit = months.flatMap((m, i) => (m !== null && (any || ok.has(m)) && inMonths(m, f.options![i]) ? [i] : []));
  const either = f.options.flatMap((o, i) =>
    /^(either|both|any|no preference|flexible|open to (either|any|both))\b/i.test(o.trim()) ? [i] : [],
  );
  const single = (): number[] => {
    if (!months.every((m) => m !== null)) return [];
    const within = fit.filter((i) => months[i]! <= cap);
    const sentences = defang(job?.text || job?.header || "").split(/[!?;\n]|\.(?:\s|$)/);
    const lengthsIn = (s: string) => [...s.matchAll(/\b(\d{1,2})[- ]?months?\b/gi)].map((m) => Number(m[1]));
    // The title's first: Prestige Worldwide's "Software Developer (Co-op/Internship) - 8 Months" got "16 months".
    const titled = lengthsIn(`${job?.jobTitle ?? ""} ${job?.title ?? ""}`);
    const named = new Set(
      titled.length
        ? titled
        : sentences
            .filter((s) => /\b(internships?|co-?ops?|terms?|durations?|placements?)\b/i.test(s))
            .flatMap(lengthsIn),
    );
    const stated = within.filter((i) => named.has(months[i]!));
    const pool = stated.length ? stated : within;
    const rank = asksMost(f.label) ? (m: number) => -m : lengthRank(profile.coop);
    return pool.length ? [pool.reduce((a, b) => (rank(months[b]!) < rank(months[a]!) ? b : a))] : [];
  };
  const picks = isMulti(f)
    ? months.includes(null)
      ? []
      : fit
    : fit.length >= 2 && either.length === 1 && months.every((m, i) => m !== null || i === either[0])
      ? either
      : single();
  if (!picks.length) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: [
      "coop.acceptableTermLengths",
      ...(some || (!isMulti(f) && Number.isFinite(cap)) ? availabilitySources(profile) : []),
    ],
  };
}

/**
 * An internship length question in any wording, from the AI's reading of its options in months: the option for the
 * best accepted length, by the job's requirement and then the profile's preference. Null when the reading doesn't
 * match the list, or no accepted lengths are set: the AI's own answer stands.
 */
function lengthDecision(f: FieldDescriptor, q: LengthQuestion, profile: Profile): Decision | null {
  const accepted = lengthsBestFirst(profile);
  if (!accepted || !f.options?.length || q.options.length !== f.options.length) return null;
  const open = q.options.flatMap((o, i) => (o.min <= 0 && o.max >= 99 ? [i] : []));
  const covers = (i: number, m: number) => !open.includes(i) && q.options[i].min <= m && m <= q.options[i].max;
  const offered = q.options.flatMap((_, i) =>
    termAllowed(profile, f.options![i]) && accepted.some((m) => covers(i, m)) ? [i] : [],
  );
  if (!offered.length) return { ...flag(f.id, NO_LENGTH_OFFERED), sources: [SCREENING_SOURCE] };
  const { min, max } = q.required ?? { min: 0, max: Infinity };
  const asked = (m: number) => m >= min && m <= max;
  const best = [...(q.asksLongest ? [...accepted].sort((a, b) => b - a) : accepted)]
    .sort((a, b) => Number(asked(b)) - Number(asked(a)))
    .find((m) => offered.some((i) => covers(i, m)))!;
  const width = (i: number) => q.options[i].max - q.options[i].min;
  // "Flexible" beside one accepted length would claim the others too.
  const either = offered.length > 1 ? open.slice(0, 1) : [];
  const picks = isMulti(f)
    ? offered
    : either.length
      ? either
      : [offered.filter((i) => covers(i, best)).reduce((a, b) => (width(b) < width(a) ? b : a))];
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: [LENGTH_SOURCE],
  };
}

/**
 * "Indicate all locations you would be interested in relocating to" for a candidate willing to relocate anywhere:
 * every one. Blue Lantern Co's got only "San Francisco, CA" of New York and San Francisco. "Preferred office location(s) …
 * Select 1-3" takes the first that many (Ollivander's was left blank).
 */
function relocateAllDecision(
  f: FieldDescriptor,
  prefs: Profile["preferences"],
  job?: JobContext | null,
): Decision | null {
  // Encom: "Which of the following locations are you open to living and working in Summer 2027?" (a multi-select).
  const all = /\ball\b[^?]*\blocations?\b|\blocations?\b[^?]*\b(all that apply|open to|willing to)\b/i.test(f.label);
  const preferred = /\bpreferred (office )?locations?\b/i.test(f.label);
  const anywhere = /^(any(where)?)?$/i.test(prefs.relocationNotes.trim()) && prefs.preferredLocations.includes("Any");
  if (prefs.willingToRelocate !== "yes" || !anywhere || !(all || preferred)) return null;
  // Its text box ("Insert other preferred location(s) and/or further context on preference").
  if (!f.options && preferred && (f.kind === "text" || f.kind === "textarea"))
    return {
      fieldId: f.id,
      action: "fill",
      text: "Open to any location; willing to relocate.",
      confidence: "high",
      sources: ["preferences.willingToRelocate", "preferences.preferredLocations"],
    };
  // One pick: the posting's own city. Queen Consol's Oracle lists only "CAN Toronto (121 Bloor Street East)" for a Toronto
  // posting, and the model left the required field for the user. A list not read yet is searched for it.
  const city = job?.location?.split(/[,;]/)[0].trim();
  // Its list unread, a multi-pick search too (Oracle's Preferred Locations takes several): the city searched for.
  if (preferred && city && (f.options ? !isMulti(f) : f.kind === "typeahead" || f.kind === "dropdown")) {
    const at = f.options?.flatMap((o, i) => (` ${normalize(o)} `.includes(` ${normalize(city)} `) ? [i] : []));
    if (at && at.length !== 1) return null;
    return {
      fieldId: f.id,
      action: "fill",
      // Searched without its address in parentheses: Oracle's search lists nothing for the whole name.
      ...(at
        ? { optionIndexes: at, intendedAnswer: f.options![at[0]] }
        : { intendedAnswer: city, searchQuery: city.replace(/\s*\([^)]*\)\s*$/, "") || city }),
      confidence: "high",
      sources: ["preferences.willingToRelocate", "preferences.preferredLocations"],
    };
  }
  if (!f.options || !isMulti(f)) return null;
  const cap = Number(/\bselect (?:up to |\d+ ?[-–] ?|between \d+ and )?(\d+)\b/i.exec(f.label)?.[1] ?? Infinity);
  const picks = f.options
    .flatMap((o, i) => (/^(none|other|n\/a|not applicable|remote)\b/i.test(o) ? [] : [i]))
    .slice(0, cap);
  if (!picks.length) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: picks,
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: ["preferences.willingToRelocate"],
  };
}

/**
 * An undergraduate GPA among 4.0-scale options ("3.9 out of 4.0", "3.5 - 3.99"), converted from the profile's scale
 * (a 4.33 scale tops out at 4.0). The model would not convert one and picked "Not applicable".
 * A bare value ("3.9", "4.0") is the floor of its step: Cyberdyne's list got ">4.0", which the audit rejected.
 */
function gpaDecision(f: FieldDescriptor, education: Profile["education"]): Decision | null {
  const e = education.find((x) => x.gpa || x.gpaPercent);
  const [gpa, scale] = [Number(e?.gpa), Number(e?.gpaScale || 4)];
  if (isMulti(f) || !/\bGPA\b|grade point/i.test(f.label) || !e) return null;
  if (/\b(graduate|doctorate|master'?s?|ph\.?d|high school)\b/i.test(f.label)) return null;
  // A percentage is the Profile's own, never scaled from grade points: a full GPA became "100".
  const asked = `${f.label} ${f.hint ?? ""}`;
  if (!f.options && /^(text|number)$/.test(f.kind) && /\bpercent|%|\bout of 100\b/i.test(asked))
    return e.gpaPercent
      ? { fieldId: f.id, action: "fill", text: e.gpaPercent, confidence: "high", sources: ["education"] }
      : unsetFlag(f.id, "Add your GPA percentage to your Profile");
  if (!gpa || !scale) return null;
  if (!f.options) {
    // Asked on a stated scale in a box: Wonka's "on a 5.0 scale … please convert" got it on the Profile's own scale. xAI states
    // it in the hint ("Please convert your GPA to a 4.0 scale"): the audit rejected the model's 4.00, the guess wrote 3.98.
    const m = /\b(\d+(?:\.\d+)?)[- ]?(?:point )?scale\b|\bout of (\d+(?:\.\d+)?)\b/i.exec(asked);
    const to = Number(m?.[1] ?? m?.[2]);
    if (!to || (f.kind !== "text" && f.kind !== "number")) return null;
    const text = String(to === scale ? gpa : Math.round((gpa / scale) * to * 100) / 100);
    return { fieldId: f.id, action: "fill", text, confidence: "high", sources: ["education"] };
  }
  const v = scale >= 4 && scale <= 4.34 ? Math.min(gpa, 4) : (gpa / scale) * 4;
  let best = -1;
  let bestLow = -Infinity;
  f.options.forEach((o, i) => {
    const m = o.match(/^\s*(\d(?:\.\d+)?)\s*(?:[-–]\s*(\d(?:\.\d+)?)|(?:out of|\/)\s*4(?:\.0+)?\b|$)/i);
    if (!m) return;
    const low = Number(m[1]);
    const top = m[2] ? Number(m[2]) + 0.01 : Infinity;
    if (low <= v + 1e-9 && v < top && low > bestLow) [best, bestLow] = [i, low];
  });
  if (best < 0) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [best],
    intendedAnswer: f.options[best],
    confidence: "high",
    sources: ["education"],
  };
}

/** Current-student attestations, including a lone checkbox such as "I currently attend". */
const RE_CURRENT_STUDENT =
  /\b(?:currently|presently|now)\b[^?.]{0,40}\b(?:attend(?:ing)?|enrol(?:led|ment)?|stud(?:y|ying)|student)\b|\b(?:attend(?:ing)?|enrol(?:led|ment)?|stud(?:y|ying)|student)\b[^?.]{0,40}\b(?:currently|presently|now)\b|\bcurrent(?:ly)?\s+(?:enrol(?:led|ment)|student)\b|\b(?:currently|presently|now)\b[^?.]{0,40}\bpursu(?:e|ing)\b[^?.]{0,20}\b(?:degree|program|course|education)\b/i;
const RE_NEGATED_CURRENT_STUDENT =
  /\b(?:not|no longer|never|do not|don't|does not|doesn't|is not|isn't|are not|aren't)\b[^?.]{0,35}\b(?:attend|enrol|stud|student|pursu)/i;

/**
 * A job entry's "Current Employer" / "I currently work here" (Primatech's SuccessFactors "Previous Employment 1"): that
 * entry's current flag. The review cleared Primatech's, optional, each round; it is the profile's to say.
 */
function currentEmployerDecision(f: FieldDescriptor, experience: Profile["experience"]): Decision | null {
  if (
    !/^(current employer|(i )?currently (work|working|employed) here|current (job|position|role))\??\*?$/i.test(
      f.label.trim(),
    )
  )
    return null;
  const n = /\b(employment|experience|job|position)\s*(\d+)\s*$/i.exec(f.section ?? "")?.[2];
  const e = n ? experience[Number(n) - 1] : undefined;
  if (!e) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["experience"] };
  if (f.kind === "checkbox") return { ...base, checked: e.current };
  const answer = e.current ? "yes" : "no";
  if (!f.options)
    return f.kind === "typeahead" || f.kind === "dropdown"
      ? { ...base, intendedAnswer: e.current ? "Yes" : "No" }
      : null;
  const i = f.options.findIndex((o) => new RegExp(`^${answer}\\b`, "i").test(o.trim()));
  return i < 0 ? null : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
}

/** The number of a language row's section: "Languages 2", "1. Language Skills". */
const languageRow = (f: FieldDescriptor) => {
  const n = /\blanguages?\b/i.test(f.section ?? "") && /^(\d+)[.)]\s|\s(\d+)\s*$/.exec(f.section ?? "");
  return n ? Number(n[1] ?? n[2]) : 0;
};
const asksLanguage = (f: FieldDescriptor) => languageRow(f) > 0 && !isMulti(f) && /^\W*language\W*$/i.test(f.label);
/** Names lists use for a language beside its own: Ryan's Workday has Chinese for Mandarin. */
const LANGUAGE_NAMES: Record<string, string[]> = {
  mandarin: ["chinese"],
  cantonese: ["chinese"],
  farsi: ["persian"],
  persian: ["farsi"],
  tagalog: ["filipino"],
  filipino: ["tagalog"],
};
function languageOption(language: string, options: string[]): number {
  const own = normalize(language);
  const words = options.map((o) => normalize(o).split(" "));
  for (const name of [own, ...(LANGUAGE_NAMES[own] ?? [])]) {
    const i = words.findIndex((w) => w.join(" ") === name);
    if (i >= 0) return i;
    const hits = words.flatMap((w, k) => (name && w.includes(name) ? [k] : []));
    if (hits.length) return hits.length === 1 ? hits[0] : -1;
  }
  return -1;
}

/**
 * The profile's languages in the order this page's rows hold them: only those its Language list offers. Ryan's lists
 * no English, so row 1 is Mandarin; both rows got Chinese, which it refused.
 */
export function rowLanguages(fields: FieldDescriptor[], languages: Profile["skills"]["languages"]) {
  const options = fields.find((f) => asksLanguage(f) && f.options?.length)?.options;
  return options ? languages.filter((l) => languageOption(l.language, options) >= 0) : languages;
}

/** A language row's Language, when the list lacks one of the profile's; a row past those it offers is NOT_LISTED. */
function languageRowDecision(
  f: FieldDescriptor,
  rows: Profile["skills"]["languages"],
  languages: Profile["skills"]["languages"],
): Decision | null {
  if (!asksLanguage(f) || !f.options?.length || rows.length === languages.length) return null;
  const lang = rows[languageRow(f) - 1];
  if (!lang) return flag(f.id, NOT_LISTED);
  const i = languageOption(lang.language, f.options);
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["skills.languages"],
  };
}

/**
 * A language row's "Years of Experience" offering "Native" (SuccessFactors' "1. Language Skills": Native, 1 year,
 * 3 years…): Native for a language the profile has as native. The review answered "0 - 1 Years".
 */
function languageYearsDecision(f: FieldDescriptor, languages: Profile["skills"]["languages"]): Decision | null {
  if (!/\byears? of experience\b|\bexperience\b/i.test(f.label)) return null;
  const lang = languages[languageRow(f) - 1];
  if (!lang || !/native|bilingual|mother tongue|first language/i.test(lang.proficiency)) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["skills"] };
  if (!f.options) return f.kind === "dropdown" || f.kind === "typeahead" ? { ...base, intendedAnswer: "Native" } : null;
  const i = f.options.findIndex((o) => /^native\b/i.test(o.trim()));
  return i < 0 ? null : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
}

/**
 * What a student may also be in or hold, which studying doesn't answer: Amazon's "Are you currently a part of a study
 * abroad or student exchange program with your current university?" got "Yes" for being enrolled.
 */
const RE_STUDENT_OTHER =
  /\bstud(?:y|ying|ies) abroad\b|\b(?:student|study|academic) exchange\b|\bexchange (?:program(?:me)?|student|term|semester)\b|\bstudent (?:visa|permit|loans?|debt)\b/i;

/**
 * One other school the question is about: Inferact's "currently enrolled at the University of Waterloo and eligible …
 * for this internship?" got "Yes" for a student elsewhere. A question naming the candidate's own, or taking others, isn't.
 */
function otherSchoolNamed(label: string, education: Profile["education"]): boolean {
  const named = /\bUniversity of (?:[A-Z][\w'’-]+ ?)+/.exec(label)?.[0];
  if (!named || /\b(or|other|another|any)\b/i.test(label)) return false;
  const words = ` ${normalize(label)} `;
  const initials = named
    .replace(/\bof\b/, "")
    .match(/\b[A-Z]/g)!
    .join("")
    .toLowerCase();
  return !education.some((e) => {
    const school = normalize(e.school).replace(/^the /, "");
    return !school || words.includes(` ${school} `) || initials.startsWith(school);
  });
}

/**
 * Another school by its own name ("Northeastern University"), which can be the candidate's under a former one: the model
 * decides. Asked whether enrolled there, a student elsewhere got "Yes". Not "a Canadian University".
 */
function maybeOtherSchool(label: string, education: Profile["education"]): boolean {
  const m =
    /\b(?:(an?|any|your)\s+)?((?:[A-Z][\w'’.&-]*\s+){1,4}(?:University|College|Polytechnic|Institute(?: of [A-Z]\w+)?))\b(\s+(?:co-?op )?students?\b)?/.exec(
      label,
    );
  if (!m || (m[1] && !m[3]) || /\b(other|another|any)\b/i.test(label)) return false;
  // "Are You Enrolled In An Accredited University?"
  if (/\b(A|An|Your|The|In|At|Accredited|Recogni[sz]ed|Canadian|American|Post-?[Ss]econdary)\s+\S+$/.test(m[2]))
    return false;
  const words = ` ${normalize(label)} `;
  return !education.some((e) => e.school && words.includes(` ${normalize(e.school).replace(/^the /, "")} `));
}

function currentStudentDecision(f: FieldDescriptor, education: Profile["education"]): Decision | null {
  if (!RE_CURRENT_STUDENT.test(f.label) || RE_NEGATED_CURRENT_STUDENT.test(f.label)) return null;
  if (RE_STUDENT_OTHER.test(f.label) || maybeOtherSchool(f.label, education)) return null;
  const section = RE_ENTRY_SECTION.exec(f.section ?? "");
  const scoped = section && /education/i.test(section[1]) ? education[(Number(section[2]) || 1) - 1] : undefined;
  // Asked only about graduate programs (Entertainment 720: "enrolled in a PhD or master's program, or have you graduated from
  // one …?"), a bachelor's student is not: they got "Yes, I have graduated with an MS or PhD".
  const graduate =
    /\b(ph\.?d|doctora\w*|master'?s|mba|graduate (school|program|degree|studies))\b/i.test(f.label) &&
    !/\b(bachelor'?s?|undergrad\w*|college)\b/i.test(f.label);
  const inGraduate = (e: Profile["education"][number]) =>
    e.degreeLevel === "master" ||
    e.degreeLevel === "doctorate" ||
    /\b(master|ph\.?d|doctor\w*|m\.?sc|mba|m\.?eng|m\.?a\.?s?c?)\b/i.test(e.degree);
  if (graduate && education.some(inGraduate)) return null;
  const enrolled =
    graduate || otherSchoolNamed(f.label, education)
      ? "no"
      : (scoped?.currentlyEnrolled ?? (education.some((e) => e.currentlyEnrolled === "yes") ? "yes" : ""));
  const answer = enrolled || (education.length && education.every((e) => e.currentlyEnrolled === "no") ? "no" : "");
  if (!answer) return null;
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["education"] };
  if (f.kind === "checkbox") return { ...base, checked: answer === "yes" };
  if (!f.options) return yesNoDecision(f, answer === "yes", ["education"]);
  if (isMulti(f)) return null;
  const i = f.options.findIndex((o) => new RegExp(`^${answer}\\b`, "i").test(o));
  return i < 0 ? null : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
}

const RE_DEGREE_STATUS =
  /\b(degree|education(al)?|diploma|program(me)?|stud(y|ies)|qualification)\s+(completion\s+)?status\b|\bstatus\s+of\s+(your\s+|this\s+|the\s+)?(degree|education|diploma|program(me)?|studies|qualification)\b/i;
const RE_ONGOING_OPTION =
  /\bin[- ]?progress\b|\bongoing\b|\bpursuing\b|\bcurrently\b|\benrolled\b|\battending\b|\bexpected\b|\banticipated\b|\bworking (toward|on)\b/i;
const RE_DONE_OPTION = /\b(completed?|graduated|finished|conferred|awarded|obtained|earned|attained)\b/i;
const RE_NOT_DONE_OPTION =
  /\b(not|never|un|in|non)[- ]?(yet )?(complete|completed|finished|graduated)\b|\b(did not|didn't|withdr[ae]wn?|discontinued|dropped)\b/i;

/** "done" or "ongoing" for an education entry; undefined when neither is certain. */
function degreeState(e: Profile["education"][number], today: string): "done" | "ongoing" | undefined {
  const dates = [e.startDate, e.endDate, e.expectedGraduation];
  if (dates.some((d) => d && !/^\d{4}-\d\d/.test(d))) return undefined;
  const month = (d: string) => d.slice(0, 7);
  // Admitted but not started: neither "in progress" nor "uncompleted" (started, then left) is true.
  if (e.startDate && month(e.startDate) > today) return undefined;
  const end = e.endDate ? month(e.endDate) : "";
  if (end && end <= today) return e.currentlyEnrolled === "yes" ? undefined : "done";
  if (!e.startDate && e.currentlyEnrolled !== "yes") return undefined;
  const grad = end || (e.expectedGraduation ? month(e.expectedGraduation) : "");
  return e.currentlyEnrolled === "yes" || grad > today ? "ongoing" : undefined;
}

/**
 * "Degree Status" among completion options ("Completed", "In-Progress", "Uncompleted"), from the education entry's
 * start, end, expected graduation and enrollment: left to the model, it rested on the model reading those right.
 * Options that don't sort into exactly one completed and one ongoing choice (full-time/part-time) stay with the model.
 */
function degreeStatusDecision(f: FieldDescriptor, education: Profile["education"]): Decision | null {
  const section = RE_ENTRY_SECTION.exec(f.section ?? "");
  const scopedEdu = !!section && /education/i.test(section[1]);
  const bare = scopedEdu && /^(degree\s+)?status\??$/i.test(f.label.trim());
  if (!f.options || isMulti(f) || (!RE_DEGREE_STATUS.test(f.label) && !bare)) return null;
  // A named level or "highest" asks about one degree, maybe one not in the profile: the model matches it.
  if (/\b(highest|bachelor\w*|master\w*|ph\.?\s?d|doctora\w*|mba|associate\w*|high school|secondary)\b/i.test(f.label))
    return null;
  const today = todayIso().slice(0, 7);
  const entries = scopedEdu ? [education[(Number(section![2]) || 1) - 1]].filter(Boolean) : education;
  const states = new Set(entries.map((e) => degreeState(e, today)));
  const state = states.size === 1 ? [...states][0] : undefined;
  if (!state) return null;
  const quit =
    /\b(did not|didn't|withdr[ae]wn?|discontinued|dropped|never)\b|\bnot (currently |yet )?(enrolled|attending|pursuing|in[- ]?progress)\b/i;
  const hits = f.options.flatMap((o, i) => {
    const ongoing = RE_ONGOING_OPTION.test(o) && !quit.test(o);
    const done = RE_DONE_OPTION.test(o) && !RE_NOT_DONE_OPTION.test(o) && !ongoing;
    return (state === "done" ? done : ongoing) ? [i] : [];
  });
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["education"],
  };
}

/** A box for a whole date asking from when: "Available to Start", "Date available", "Earliest start date". */
const RE_AVAILABLE_FROM =
  /\bavailab(le|ility) (to (start|begin|work)|from|(start )?date)\b|\bdate (you are |you're )?available\b|\b(earliest|desired|preferred|requested) (possible |available )?start(ing)?( date)?\b/i;
const RE_DATE_BOX = /^[mdy]{1,4}([/. -])[mdy]{1,4}\1[mdy]{2,4}$/i;

/**
 * "How soon could you start?" among ranges ("2 weeks or less", "8 - 12 weeks", "more than 12 weeks"), counted from
 * today to the profile's earliest start date. Enable's got "more than 12 weeks" for a start 10 weeks away. Asked in
 * a text box, that date: Zorin's "How soon are you able to join if selected?" and Hugging Face's "Notice period /
 * availability" got "Immediately" for January.
 */
function startDecision(f: FieldDescriptor, earliest: string): Decision | null {
  // The model moved it to suit a summer posting (Margie's Paylocity: June 1 for a September start).
  if (
    !f.options &&
    (f.kind === "date" || RE_DATE_BOX.test(f.placeholder ?? "")) &&
    RE_AVAILABLE_FROM.test(f.label) &&
    !RE_RETURN_OFFER.test(f.label) &&
    !RE_ENTRY_SECTION.test(f.section ?? "") &&
    /^\d{4}-\d\d-\d\d$/.test(earliest) &&
    earliest > todayIso()
  )
    return {
      fieldId: f.id,
      action: "fill",
      text: earliest,
      confidence: "high",
      sources: ["preferences.earliestStartDate"],
    };
  const label =
    /\bhow soon\b|\bwhen (can|could|would) you (start|begin|join)\b|\b(availability|able) to (start|begin)\b|\bnotice period\b[^?]*\bavailab/i;
  // A return offer starts after graduating (returnOfferDecision), not at the internship's start.
  if (isMulti(f) || !earliest || !label.test(f.label) || RE_RETURN_OFFER.test(f.label)) return null;
  const weeks = Math.max(0, (Date.parse(earliest) - Date.parse(todayIso())) / 6048e5);
  if (!f.options) {
    if (f.kind !== "text" && f.kind !== "textarea") return null;
    const on = new Date(earliest).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
    const text = weeks > 0 ? `From ${on}` : "Immediately";
    return { fieldId: f.id, action: "fill", text, confidence: "high", sources: ["preferences.earliestStartDate"] };
  }
  // Bare amounts ("1 week", "2 months"): Hugging Face's notice periods. The longest not past the start date.
  const points: [number, number][] = [];
  const hits = f.options.flatMap((o, i) => {
    const unit = /\bmonths?\b/i.test(o) ? 4.345 : /\bweeks?\b/i.test(o) ? 1 : 0;
    const n = (o.match(/\d+(\.\d+)?/g) ?? []).map((x) => Number(x) * unit);
    let range: [number, number] | null = null;
    if (/\bimmediate/i.test(o) && !n.length) range = [0, 0];
    else if (!unit) range = null;
    else if (n.length === 2) range = [n[0], n[1]];
    else if (n.length === 1 && /\bor less\b|\bwithin\b|\bless than\b|\bunder\b/i.test(o)) range = [0, n[0]];
    else if (n.length === 1 && /\bmore than\b|\bover\b|\bor more\b|\+/i.test(o)) range = [n[0], Infinity];
    else if (n.length === 1) points.push([n[0], i]);
    return range && weeks >= range[0] && weeks <= range[1] ? [{ i, width: range[1] - range[0] }] : [];
  });
  const point = points.filter(([w]) => w <= weeks).sort((a, b) => b[0] - a[0])[0];
  if (!hits.length && point) hits.push({ i: point[1], width: 0 });
  // The narrowest wins: "immediately" over "2 weeks or less" for a start date already passed.
  hits.sort((a, b) => a.width - b.width);
  if (!hits.length || hits[1]?.width === hits[0].width) return null;
  const i = hits[0].i;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: ["preferences"],
  };
}

const RE_RETURN_OFFER = /\breturn offer\b|\bfull[- ]time\b/i;

/** The day a full-time job could start: the Profile's date, or the month after graduating. */
function fullTimeStart(profile: Profile): string {
  const set = profile.preferences.fullTimeStart;
  if (set !== "graduation") return set;
  const school = profile.education.find((e) => e.expectedGraduation || e.endDate);
  const [y, m] = (school?.expectedGraduation || school?.endDate || "").split("-").map(Number);
  return y && m ? new Date(Date.UTC(y, m)).toISOString().slice(0, 10) : "";
}

/**
 * "If given a return offer, what year would you be able to start?", "If you were offered full-time employment, when
 * …?" (Jakobs's list of months): the Profile's full-time start. Black Sun's got the internship's earliest start.
 */
function returnOfferDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const offer = /\breturn offer\b|\boffered full[- ]time\b|\bfull[- ]time (employment|role|position|offer)\b/i;
  if (!offer.test(f.label) || !/\b(what year|when)\b[^?]*\b(start|begin)\b/i.test(f.label) || isMulti(f)) return null;
  const start = fullTimeStart(profile);
  if (!start) return unsetFlag(f.id, "Set your full-time start in your Profile");
  const year = start.slice(0, 4);
  const base = {
    fieldId: f.id,
    action: "fill" as const,
    confidence: "high" as const,
    sources: ["preferences.fullTimeStart"],
  };
  if (f.kind === "date") return { ...base, text: start };
  if (f.kind === "text" || f.kind === "textarea") {
    const day = new Date(start).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
    return { ...base, text: /\bwhat year\b/i.test(f.label) ? year : day };
  }
  if (!f.options) return null;
  let i = f.options.findIndex((o) => o.trim() === year);
  const month = MONTHS[Number(start.slice(5, 7)) - 1];
  if (i < 0) i = f.options.findIndex((o) => new RegExp(`^${month}[a-z]*\\.?$`, "i").test(o.trim()));
  return i < 0 ? null : { ...base, optionIndexes: [i], intendedAnswer: f.options[i] };
}

const RE_AFTER_INTERNSHIP =
  /\b(after|following|upon|once|post|at the (end|conclusion|completion) of)\b[^?.]{0,40}\b(internships?|co-?ops?|placements?|work terms?)\b/i;
const RE_BACK_TO_SCHOOL =
  /\b(return(ing)?|go(ing)? back|head(ing)? back)\s+to\s+(school|university|college|campus|class(es)?|(your |my )?(studies|degree|program|education))\b|\b(continu|resum)\w*\s+(your |my )?(studies|education|degree|program)\b|\b(one|1|a|another)\s+(more\s+)?(academic\s+)?(term|semester|quarter)\b[^?.]{0,25}\b(remaining|left)\b/i;
const RE_NAMED_START =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?(20\d\d)\b|\b(winter|spring|summer|fall|autumn)\s+(?:of\s+)?(20\d\d)\b|\b(20\d\d)\b/gi;
/** Lasting employment: "full-time", "a permanent role", "regular employment". */
const RE_LASTING = /\b(full[- ]?time|permanent|regular|long[- ]term)\b/i;
const STINT = String.raw`(?:internships?|co-?ops?|placements?|work[- ]terms?|terms?|semesters?|students?|stud(?:y|ies|ying)|enrol\w*|programs?|course\w*)`;
/**
 * "Full-time" describing the internship or studies, not a job after them: "a full-time, 12-month co-op", "a full-time
 * software internship", "co-op on a full-time basis", "full-time student". Words between must not start a new phrase
 * ("full-time after the co-op", "full-time role following your internship").
 */
const RE_LASTING_STINT = new RegExp(
  String.raw`\b(?:full[- ]?time|long[- ]term|regular)(?:[\s,()/]+(?!(?:after|following|upon|once|post|at|of|the|your|my|a|an|in|by|from|on|to|when|before|until|then|immediately|right|directly|role|position|job|employment|offer|opportunit\w*|career|work|hire|start\w*|begin\w*|join\w*)(?=[\s,()/?.]|$))[\w-]+){0,3}?[\s,()/]+${STINT}\b|\b${STINT}(?:[\s,()]+(?:on\s+a|is|be|as|basis))?[\s,()]+full[- ]?time\b(?!\s+(?:role|position|job|employment|work|offer|opportunit\w*|career|hire|conversion))`,
  "gi",
);
/** A stint with an end: "from January to April 2027", "Jan–Apr 2027", "for 12 months", "a 4-month work term". */
const RE_BOUNDED =
  /\b(\d+|one|two|three|four|five|six|eight|twelve|sixteen)[- ]?(months?|weeks?)\b|(?<!long[- ])\b(work )?terms?\b|\bsemesters?\b|\b(from|between)\b[^?.]{0,30}\b(to|through|until|till|and)\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(-|–|—|to|through|until)\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
const STINT_NOUN = String.raw`(?:internship|co-?op|placement|work[- ]term)`;
/** The internship's own span: "the whole internship", "the entire duration of the co-op", "for the 12-week internship". */
const RE_STINT_PERIOD = new RegExp(
  String.raw`\b(?:whole|entire|full|complete)\s+(?:(?:duration|length|period)\s+of\s+)?(?:(?:the|this|your)\s+)?(?:${STINT_NOUN}|(?:work\s+)?term)\b|\b(?:duration|length|entirety|course|period)\s+of\s+(?:the|this|your)\s+(?:[\w-]+\s+){0,3}?${STINT_NOUN}\b|\bfor\s+(?:the|this)\s+(?:[\w-]+\s+){0,3}?${STINT_NOUN}\b`,
  "i",
);
/** Words that make "full-time" a job after the internship: "after your co-op", "a full-time role", "return to school". */
const RE_JOB_AFTER = new RegExp(
  String.raw`${RE_AFTER_INTERNSHIP.source}|${RE_BACK_TO_SCHOOL.source}|\b(?:roles?|positions?|employment|offers?|hire|conversion|graduat\w*|permanent|new[- ]grad)\b`,
  "i",
);
/** "full-time for the internship position" names the internship, not a job. */
const jobAfter = (text: string) =>
  RE_JOB_AFTER.test(
    text.replace(new RegExp(String.raw`\b(?:intern|${STINT_NOUN})\s+(?:roles?|positions?)\b`, "gi"), " "),
  );
const TERM_MONTH = String.raw`(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const TERM_DAY = String.raw`\s+(\d{1,2})(?:st|nd|rd|th)?`;
const RE_TERM_DATES = new RegExp(
  String.raw`\b${TERM_MONTH}\.?${TERM_DAY}(?:,?\s+(20\d\d))?\s*(?:[-–—]|\b(?:to|through|until)\b)\s*${TERM_MONTH}\.?${TERM_DAY},?\s+(20\d\d)\b`,
  "i",
);

/**
 * Whether a statement about starting full-time holds for a student graduating in `grad` (negation not read):
 * "begin working full-time immediately following your internship (August 2027)" is false while the degree runs past
 * it. Yes says the candidate won't go back to school, and an internship needs a term left, so it rules them out. A
 * named start ("full-time in Summer 2028") holds from `from`, a month's number.
 * "Return to school after your internship" holds. Null when it is another statement.
 */
function fullTimeTruth(text: string, grad: string, from: number, internship: boolean): boolean | null {
  if (/\bauthori[sz]|\bsponsor|\bvisa\b|\brelocat|\bpermanent residen/i.test(text)) return null;
  // "Can you work full-time for the whole internship (starting May 2027)?" asks about the internship (windowDecision).
  if (RE_STINT_PERIOD.test(text) && !jobAfter(text)) return null;
  // Hyperion Arms's "eligible for a full-time, 12-month co-op beginning January 2027?" got No: it asks about the co-op.
  text = text.replace(RE_LASTING_STINT, " ");
  // After the candidate's present internship, the next one may be the job applied for.
  if (
    /\b(current|present|existing|ongoing)(ly)?\b[^?.]{0,20}\b(internships?|co-?ops?|placements?|work terms?)\b/i.test(
      text,
    )
  )
    return null;
  const months = [...text.matchAll(RE_NAMED_START)].map((m) => {
    if (m[1]) return Number(m[2]) * 12 + MONTHS.indexOf(m[1].toLowerCase()) + 1;
    if (m[3]) return Number(m[4]) * 12 + TERM_MID.find(([re]) => re.test(m[3]))![1];
    return Number(m[5]) * 12 + 12;
  });
  const [gy, gm] = grad.split("-").map(Number);
  const at = months.length ? Math.max(...months) : null;
  if (RE_BACK_TO_SCHOOL.test(text)) return at !== null && at > gy * 12 + gm ? null : true;
  const verb = /\b(start|begin|commenc|join|availab|able|work|transition|convert|continu|stay|remain|hire)/i;
  const after = RE_AFTER_INTERNSHIP.test(text);
  // A role right after the internship is a job ("start a role immediately following your co-op"); otherwise only
  // lasting employment is.
  const job = RE_LASTING.test(text) || (after && /\b(employ\w*|position|role|job|offer)\b/i.test(text));
  if (!job || !verb.test(text)) return null;
  // Interest in a future offer, or full-time hours during the internship, is another question.
  if (/\binterest|\bconsider|\bopen to\b|\bprefer|\bduring\b|\bhours?\b|\bper week\b|\bweekly\b/i.test(text))
    return null;
  // On an internship's form, "available to work full-time starting May 2027?" is the internship itself.
  if (internship && !jobAfter(text)) return null;
  if (at !== null) {
    // "Full-time from January to April 2027" is an internship's term; a job has no end.
    if (!after && (RE_BOUNDED.test(text) || RE_TERM_DATES.test(text))) return null;
    return RE_LASTING.test(text) ? at >= from : null;
  }
  // Undated, only right after the internship: "after your internship and graduation" stays with the model.
  return after && !/\b(graduat|degree|studies|school)/i.test(text) ? false : null;
}

const RE_NEGATED = /\b(not|cannot|unable|never|no longer)\b|n't\b/i;

/**
 * Gizmonic's "Would you be able to begin working full-time at Gizmonic immediately following your internship (August
 * 2027) should an offer be available to you?" got Yes, which rules out a student (fullTimeTruth). Also among
 * statements ("I cannot start working full-time immediately after the internship"), each read on its own, as a
 * single checkbox, and in a text box.
 */
export function fullTimeAfterDecision(
  f: FieldDescriptor,
  profile: Profile,
  job?: Pick<JobContext, "jobTitle" | "title"> | null,
): Decision | null {
  const internship = internshipJob(job);
  const today = todayIso().slice(0, 7);
  const grad = profile.education
    .filter((e) => e.currentlyEnrolled !== "no" && (e.expectedGraduation ?? "").slice(0, 7) > today)
    .map((e) => e.expectedGraduation)
    .sort()
    .pop();
  if (!grad) return null;
  // The date the candidate chose, else a month before graduating: a start they can negotiate.
  const chosen = /^\d/.test(profile.preferences.fullTimeStart) ? profile.preferences.fullTimeStart : "";
  const from = chosen ? monthNumber(chosen) + 1 : monthNumber(grad);
  // The asking sentence: a preamble ("Internships can lead to full-time roles following the internship.") is not it.
  const q =
    f.label
      .split(/(?<=[.?!])\s+/)
      .filter((s) => s.includes("?"))
      .pop() ?? f.label;
  // A "when" or "which" question isn't answered Yes or No (returnOfferDecision has "when could you start?").
  const yes =
    RE_NEGATED.test(q) || /\b(when|what|which|how)\b/i.test(q) ? null : fullTimeTruth(q, grad, from, internship);
  // A statement's own truth; else, on a question this answers, its polarity ("I can" / "I cannot").
  const truth = (o: string) => {
    const t = o.trim();
    if (/^(yes|no)\b/i.test(t)) return yes === null ? null : /^yes/i.test(t) === yes;
    if (/\b(prefer not|not sure|unsure|maybe|depends|other|n\/a|decline|don't know)\b/i.test(t)) return null;
    const neg = RE_NEGATED.test(t);
    // "I cannot start full-time until I graduate": the negation doesn't flip the statement.
    if (neg && /\b(until|unless|before|only|except)\b/i.test(t)) return null;
    const own = fullTimeTruth(t, grad, from, internship);
    if (own !== null) return own !== neg;
    return yes === null ? null : neg !== yes;
  };
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources: ["education"] };
  // A Yes/No pair of boxes, or a list not read yet.
  if (isMulti(f) || (!f.options && (f.kind === "dropdown" || f.kind === "typeahead")))
    return yes === null ? null : yesNoDecision(f, yes, ["education"]);
  if (f.kind === "checkbox") {
    const checked = truth(q);
    return checked === null ? null : { ...base, checked };
  }
  if (!f.options) {
    if ((f.kind !== "text" && f.kind !== "textarea") || yes === null) return null;
    const [gy, gm] = grad.split("-").map(Number);
    const on = monthYear(gy, gm);
    const text = !yes
      ? `No, I graduate in ${on} and could start full-time ${chosen ? `in ${monthYear(+chosen.slice(0, 4), +chosen.slice(5, 7))}` : "then"}.`
      : RE_BACK_TO_SCHOOL.test(q)
        ? `Yes, I'll be returning to school to finish my degree, graduating in ${on}.`
        : `Yes, I graduate in ${on}.`;
    return { ...base, text: f.maxLength && text.length > f.maxLength ? (yes ? "Yes" : "No") : text };
  }
  // Statements count under a question on this: an "academic status" list may hold "Returning to school in Fall 2027".
  if (yes === null && !RE_LASTING.test(q) && !/\b(internships?|co-?ops?|placements?|work terms?)\b/i.test(q))
    return null;
  const hits = f.options.flatMap((o, i) => (truth(o) ? [i] : []));
  if (hits.length !== 1) return null;
  return { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] };
}

const RE_FULL_DATE = /\b([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/gi;

/**
 * "Are you available to start on either Tuesday, May 25th, 2026 or Tuesday, June 8th, 2027?" (plain Yes/No): Yes
 * when one of the dates falls inside the profile's availability. Black Sun's got "No" for a January 2027 start.
 */
function startOnDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const { earliestStartDate: from, availableUntil: to } = profile.preferences;
  if (isMulti(f) || !from || !/\bavailable to (start|begin)\b/i.test(f.label)) return null;
  const dates = [...f.label.matchAll(RE_FULL_DATE)].map(([, mon, day, year]) => {
    const m = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
    return m ? `${year}-${String(m).padStart(2, "0")}-${day.padStart(2, "0")}` : "";
  });
  // shortcut: one date or "either … or" only; a "from … to" range stays with the model.
  if (!dates.length || dates.includes("") || (dates.length > 1 && !/\bor\b/i.test(f.label))) return null;
  const ok = dates.some((d) => d >= from && (!to || d <= to) && monthsAllowed(profile, [monthNumber(d)]));
  const sources = availabilitySources(profile).filter((s) => to || s !== "preferences.availableUntil");
  return yesNoDecision(f, ok, sources, true);
}

const RE_MONTH_YEAR =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?(20\d\d)\b/gi;

/** "late May to early August 2027": the year, said once, on its first month too ("November to April 2028": 2027). */
const RE_SPAN_ONE_YEAR =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)([a-z]*\.?(?:\s+\d{1,2}(?:st|nd|rd|th)?)?)(\s*(?:[-–—]|\b(?:to|through|thru|until|till)\b)\s*(?:the )?(?:(?:early|mid|late|beginning of|middle of|end of)[- ])?)(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)([a-z]*\.?,?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?)(20\d\d)\b/gi;
const bothYears = (text: string) =>
  text.replace(RE_SPAN_ONE_YEAR, (_, a: string, rest: string, to: string, b: string, end: string, year: string) => {
    const later = MONTHS.indexOf(a.toLowerCase()) > MONTHS.indexOf(b.toLowerCase());
    return `${a}${rest} ${later ? Number(year) - 1 : year}${to}${b}${end}${year}`;
  });

export const RE_INTERN_TITLE = /\b(?:intern(?:ship)?s?|co-?ops?|work terms?|placements?)\b/i;
const internshipJob = (job?: Pick<JobContext, "jobTitle" | "title"> | null) =>
  !!job && RE_INTERN_TITLE.test(job.jobTitle || job.title || "");
/** Asks whether the candidate can work or is available: "Can you commit to…", "Are you able to work…", "I am available…". */
const RE_CAN_WORK =
  /\b(?:can|could|will|would)\s+(?:you|i)\s+(?:be\s+)?(?:(?:able|available|willing)\s+to\s+)?(?:work|commit)|\b(?:are\s+you|i\s+am|i'm|i\s+will\s+be|(?:do\s+you|i)\s+have(?:\s+the)?)\s+(?:(?:able|willing)\s+to\s+(?:work|commit)|availab)/i;
/** Another commitment than the hours and dates: where, which hours, papers. */
const RE_OTHER_TERMS =
  /\bpart[- ]?time\b|\bsponsor|\bvisa\b|\bauthori[sz]|\bpermit\b|\brelocat|\bremote(ly)?\b|\bon-?site\b|\bin[- ]person\b|\bhybrid\b|\boffice\b|\bcommut|\bovertime\b|\bweekends?\b|\bnights?\b|\bevenings?\b|\bshifts?\b|\btravel/i;
const RE_MONTH_SPAN =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(?:-|–|—|\bto\b|\bthrough\b|\buntil\b)\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(20\d\d)\b/gi;
const RE_SEASON_YEAR = /\b(winter|spring|summer|fall|autumn)\s+(?:of\s+)?(20\d\d)\b/gi;

/**
 * "Can you work full-time for the whole internship, May 4 to August 31, 2027?", "Are you able to commit to the entire
 * duration of the co-op?", and on an internship's form "available to work full-time starting May 2027?": Yes when its
 * dates fit the earliest start to available-until (by day, else by month) and the selected months, and with no dates
 * at all; No when they don't, or the profile's hours per week fall short of full-time (35) or the hours named. Every
 * year named must be read, else null.
 */
function stintDecision(f: FieldDescriptor, profile: Profile, internship: boolean): Decision | null {
  const prefs = profile.preferences;
  const sources = availabilitySources(profile);
  const q =
    f.label
      .split(/(?<=[.?!])\s+/)
      .filter((s) => s.includes("?"))
      .pop() ?? f.label;
  const fullTime = /\bfull[- ]?time\b/i.test(q);
  if (!RE_CAN_WORK.test(q) || RE_NEGATED.test(q) || RE_OTHER_TERMS.test(q) || jobAfter(q)) return null;
  // A full-time stint with an end ("from May 2027 through August 2027", "a 4-month term") is an internship's.
  const bounded = RE_BOUNDED.test(q) || RE_TERM_DATES.test(q);
  if (!RE_STINT_PERIOD.test(q) && !(fullTime && (internship || bounded))) return null;
  const { earliestStartDate: from, availableUntil: to } = prefs;
  const today = todayIso();
  const earliest = from && from > today ? from : today;
  // The question's own dates, else a lead-in's ("The internship runs May 4 – Aug 31, 2027.").
  const text = [q, f.label].find((t) => /\b20\d\d\b/.test(t));
  let fits: boolean;
  const range = text && RE_TERM_DATES.exec(text);
  if (range) {
    // In "May 4 to August 31, 2027" the final year applies to both dates.
    const [, firstMonth, firstDay, firstYear, lastMonth, lastDay, lastYear] = range;
    const start = dayOfWindow(firstMonth, firstDay, firstYear || lastYear);
    const end = dayOfWindow(lastMonth, lastDay, lastYear);
    if (!start || !end || start > end) return null;
    fits =
      start >= earliest &&
      (!to || end <= to) &&
      monthsAllowed(profile, monthsBetween(monthNumber(start), monthNumber(end)));
  } else if (text) {
    const at = (mon: string, year: string) => Number(year) * 12 + MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
    const points: number[] = [];
    const rest = text
      .replace(RE_MONTH_SPAN, (_, a: string, b: string, year: string) => {
        points.push(at(a, year), at(b, year));
        return " ";
      })
      .replace(RE_MONTH_YEAR, (_, mon: string, year: string) => {
        points.push(at(mon, year));
        return " ";
      })
      .replace(RE_SEASON_YEAR, (_, season: string, year: string) => {
        points.push(Number(year) * 12 + TERM_MID.find(([re]) => re.test(season))![1] - 1);
        return " ";
      });
    // shortcut: named months and seasons only; "05/2027" or a bare year stays with the model.
    if (/\b20\d\d\b|\d\/\d/.test(rest) || points.some((p) => p < 0)) return null;
    const [start, ...ends] = points;
    if (ends.some((e) => e < start)) return null;
    // Alternatives ("ending May 2028 (Aug 2028 if 16 months)") count when one fits.
    fits =
      start >= monthNumber(earliest) &&
      (ends.length
        ? ends.some((e) => (!to || e <= monthNumber(to)) && monthsAllowed(profile, monthsBetween(start, e)))
        : (!to || start < monthNumber(to)) && monthsAllowed(profile, [start]));
  } else {
    // No year: "for the whole summer internship", "the entire January to April co-op term".
    fits = termAllowed(profile, q);
  }
  // "For the 12-week internship" / "a 4-month term" must fit between the earliest start and available-until.
  const length = /\b(\d+|one|two|three|four|five|six|eight|twelve|sixteen)[- ]?(months?|weeks?)\b/i.exec(q);
  const longest = longestWindow(profile);
  if (length && longest.to) {
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, twelve: 12 };
    const n = Number(length[1]) || words[length[1].toLowerCase()] || 16;
    const days = /^w/i.test(length[2]) ? n * 7 : n * 30;
    if ((Date.parse(longest.to) - Date.parse(longest.from)) / 864e5 + 3 < days) fits = false;
  }
  const need = Math.max(
    fullTime ? 35 : 0,
    ...[...q.matchAll(/\b(\d{2})\s*\+?\s*(?:hours|hrs|h)\b/gi)].map((m) => +m[1]),
  );
  const hours = parseFloat(prefs.hoursPerWeek);
  const yes = fits && !(hours < need);
  // Unset hours too: the answer rests on them.
  const all = need && !(hours >= need) ? [...sources, "preferences.hoursPerWeek"] : sources;
  const d = yesNoDecision(f, yes, all);
  if (d || !f.options) return d;
  // Statements without Yes or No: "I can commit to the whole term" / "I cannot commit to the whole term".
  const hits = f.options.flatMap((o, i) =>
    !/\b(prefer not|not sure|unsure|maybe|depends|other|n\/a|decline)\b/i.test(o) && RE_NEGATED.test(o) !== yes
      ? [i]
      : [],
  );
  return hits.length === 1
    ? {
        fieldId: f.id,
        action: "fill",
        optionIndexes: hits,
        intendedAnswer: f.options[hits[0]],
        confidence: "high",
        sources: all,
      }
    : null;
}

function dayOfWindow(mon: string, day: string, year: string): string | null {
  const month = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
  if (!month) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/**
 * "The internship start date will be in May 2027 and will end in May 2028. (Ending in Aug 2028 if 16 months) Are you
 * available for work within this timeframe?": Yes when one of the windows it offers (the first date to each later
 * one) fits the profile's earliest start to available-until and its selected months, by month. Dharma's got "No",
 * which rejects. A job after the internship is fullTimeAfterDecision's; a start date alone is startOnDecision's.
 */
export function windowDecision(
  f: FieldDescriptor,
  profile: Profile,
  job?: Pick<JobContext, "jobTitle" | "title"> | null,
): Decision | null {
  const { earliestStartDate: from, availableUntil: to } = profile.preferences;
  if (isMulti(f)) return null;
  const term = stintDecision(f, profile, internshipJob(job));
  if (term || (!to && !monthSet(profile))) return term;
  if (!/\bavailab|\bable to (work|commit|complete)\b|\bcommit\b/i.test(f.label)) return null;
  if (/\bavailable to (start|begin)\b|\bstart\w* between\b/i.test(f.label)) return null;
  if (!/\b(end\w*|finish\w*|conclud\w*|until|through|thru|till)\b|\bfrom\b[^?]*\bto\b/i.test(f.label)) return null;
  const stint = f.label.replace(RE_LASTING_STINT, " ");
  if (RE_LASTING.test(stint) || RE_AFTER_INTERNSHIP.test(stint) || RE_RETURN_OFFER.test(stint)) return null;
  // The asking sentence, without a lead-in aside: "(Ending in Aug 2028 if 16 months) Are you available …?".
  const q = (
    f.label
      .split(/(?<=[.?!])\s+/)
      .filter((s) => s.includes("?"))
      .pop() ?? f.label
  ).replace(/^\([^)]*\)\s*/, "");
  if (RE_NEGATED.test(q)) return null;
  // shortcut: named months only ("May 2027"); seasons or "05/2027" stay with the model.
  const months = [...bothYears(f.label).matchAll(RE_MONTH_YEAR)].map(
    ([, mon, year]) => Number(year) * 12 + MONTHS.indexOf(mon.toLowerCase()),
  );
  const [start, ...ends] = months;
  if (!ends.length || ends.some((e) => e <= start)) return null;
  const today = todayIso();
  const earliest = monthNumber(from && from > today ? from : today);
  const ok =
    start >= earliest &&
    ends.some((e) => (!to || e <= monthNumber(to)) && monthsAllowed(profile, monthsBetween(start, e)));
  return yesNoDecision({ ...f, label: q }, ok, availabilitySources(profile));
}

/**
 * "How many months are you available?" in a text box: the longest stretch the dates and selected months allow.
 * Bluth's got "12 months - January to December 2027" for January 2027 to May 2028.
 */
function durationDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const { earliestStartDate, availableUntil } = profile.preferences;
  if ((f.kind !== "text" && f.kind !== "textarea") || !earliestStartDate || !availableUntil) return null;
  if (!/\bhow (many months|long)\b[^?]*\bavailab/i.test(f.label)) return null;
  const { from, to } = longestWindow(profile);
  const months = availableMonths(profile);
  if (!months || !to) return null;
  const name = (d: string) =>
    new Date(d).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return {
    fieldId: f.id,
    action: "fill",
    text: `${months} months – ${name(from)} to ${name(to)}`,
    confidence: "high",
    sources: availabilitySources(profile),
  };
}

const RE_PAY_Q = /\b(compensation|salary|pay|wages?|(hourly|pay) rate)\b/i;
// "Current salary" isn't the pay asked for, nor is a share of it ("Allowance / Bonus - % of Basic Salary", Taleo), and
// "Are you comfortable with the range?" is a yes/no question.
const RE_NOT_DESIRED =
  /\b(current|previous|last|prior|currency)\b|(%|\bpercent(age)?) of\b|^(are|do|does|is|would|will|can|have)\b/i;
const YEAR_HOURS = 2080;
const POINTS = { min: 0, q1: 0.25, mid: 0.5, q3: 0.75, max: 1 };
const DOLLARS: Record<string, string> = { [US]: "USD", canada: "CAD" };
const SYMBOLS: Record<string, string> = { USD: "$", CAD: "$", AUD: "$", GBP: "£", EUR: "€" };

export interface PayTarget {
  amount: number;
  period: Pay["period"];
  currency: string;
}

const per = (amount: number, from: Pay["period"], to: Pay["period"]) =>
  from === to ? amount : from === "hour" ? amount * YEAR_HOURS : amount / YEAR_HOURS;
const rounded = (amount: number, period: Pay["period"]) =>
  period === "hour" ? Math.round(amount * 100) / 100 : Math.round(amount);

/**
 * The pay to answer: the profile's chosen point in the posting's lowest range in the profile's currency (else the
 * job country's, else any), never below the profile's lowest pay, which is the answer when no range is known.
 * shortcut: no exchange rates, so the lowest pay compares to another currency's range by number (fine for CAD vs
 * USD); a bare "$" is the job country's dollar, else the profile's currency.
 */
export function payTarget(
  c: Profile["preferences"]["desiredCompensation"],
  pays: Pay[],
  country?: string,
): PayTarget | null {
  const n = Number(c.amount.replace(/[^\d.]/g, "")) * (/\dk\b/i.test(c.amount) ? 1000 : 1);
  const currency = c.currency.trim().toUpperCase();
  const floor: PayTarget | null =
    n > 0 ? { amount: n, period: c.period || (n < 500 ? "hour" : "year"), currency } : null;
  if (!c.strategy || !pays.length) return floor;
  const local = (country && DOLLARS[country]) || "";
  const ranges = pays.map((p) => ({ ...p, currency: p.currency || local || currency }));
  const mine = [currency, local].map((cur) => ranges.filter((p) => cur && p.currency === cur)).find((r) => r.length);
  const [r] = (mine ?? ranges).sort((a, b) => per(a.min, a.period, "year") - per(b.min, b.period, "year"));
  const at = r.min + (r.max - r.min) * POINTS[c.strategy];
  if (floor && per(floor.amount, floor.period, r.period) > at) return floor;
  return { amount: at, period: r.period, currency: r.currency };
}

/**
 * Desired pay among ranges ("$60,000 - $80,000", "$30-40/hr", "Under $50K", "$100,000+"): the one holding the target,
 * in the period the option names, else the question's. An unread list gets the amount, which the fill matches to its
 * range. shortcut: currencies aren't compared, as in payTarget.
 */
function payRangeDecision(f: FieldDescriptor, pay: PayTarget, asked: Pay["period"]): Decision | null {
  const base = {
    fieldId: f.id,
    action: "fill" as const,
    confidence: "high" as const,
    sources: ["preferences.desiredCompensation"],
  };
  if (!f.options) {
    // An amount, not "Pay frequency" or "Salary type".
    const amount = /\b(expect\w*|desired|requir\w*|target|range|how much)\b/i.test(f.label);
    if (!amount || /\b(frequency|type|period|basis|schedule)\b/i.test(f.label)) return null;
    return { ...base, intendedAnswer: String(rounded(per(pay.amount, pay.period, asked), asked)) };
  }
  if (isMulti(f)) return null;
  const hits = f.options.flatMap((o, i) => {
    const raw = o.match(/\d[\d,]*(?:\.\d+)?k?/gi) ?? [];
    const ns = raw.map((x) => parseFloat(x.replace(/,/g, "")) * (/k$/i.test(x) ? 1000 : 1));
    // "60-80K": the K is both ends'.
    if (ns.length === 2 && /k$/i.test(raw[1] ?? "") && !/k$/i.test(raw[0] ?? "") && ns[0] < 1000) ns[0] *= 1000;
    let range: [number, number];
    if (ns.length === 2) range = [ns[0], ns[1]];
    else if (ns.length !== 1) return [];
    else if (/\b(under|less than|below|up to)\b|</i.test(o)) range = [0, ns[0]];
    else if (/\+|\b(or more|and above|over|above|more than|at least)\b/i.test(o)) range = [ns[0], Infinity];
    else return [];
    const period: Pay["period"] = /\bhour(ly)?\b|\/\s?hr\b|\bhr\b/i.test(o)
      ? "hour"
      : /\b(annual(ly)?|year(ly)?|yr|annum)\b/i.test(o)
        ? "year"
        : // Unworded, by size: "$30 - $40" is hourly, "$60,000 - $80,000" yearly.
          ns.every((n) => n < 500)
          ? "hour"
          : ns.every((n) => n >= 5000)
            ? "year"
            : asked;
    const t = per(pay.amount, pay.period, period);
    return t >= range[0] && t <= range[1] ? [i] : [];
  });
  return hits.length === 1 ? { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] } : null;
}

/**
 * Desired pay in a text or number box, in the period the question names, else the target's: "$85,000 CAD per year",
 * or digits for a number box or a bare-number example.
 */
function compensationDecision(f: FieldDescriptor, pay: PayTarget | null): Decision | null {
  if (!pay || !RE_PAY_Q.test(f.label) || RE_NOT_DESIRED.test(f.label) || pastPay(f)) return null;
  const asked = `${f.label} ${f.hint ?? ""} ${f.placeholder ?? ""}`;
  const period = /\bhour(ly)?\b|\/\s?hr\b/i.test(asked)
    ? "hour"
    : /\b(annual(ly)?|yearly|per year|annum)\b/i.test(asked)
      ? "year"
      : pay.period;
  if (f.options || f.kind === "dropdown" || f.kind === "typeahead") return payRangeDecision(f, pay, period);
  if (!["text", "textarea", "number"].includes(f.kind)) return null;
  // Taleo's "Expected Salary (per month)".
  const monthly = /\b(monthly|per month)\b|\/\s?month\b/i.test(asked);
  const amount = monthly
    ? Math.round(per(pay.amount, pay.period, "year") / 12)
    : rounded(per(pay.amount, pay.period, period), period);
  const shown = amount.toLocaleString("en-US", { minimumFractionDigits: amount % 1 ? 2 : 0 });
  const text = [`${SYMBOLS[pay.currency] ?? ""}${shown}`, pay.currency, `per ${monthly ? "month" : period}`]
    .filter(Boolean)
    .join(" ");
  const digits =
    f.kind === "number" ||
    // Relecloud's SuccessFactors box (type="currency") answered "$20 CAD per hour" with "Invalid number."
    /^(currency|numeric|decimal|integer)$/.test(f.inputType ?? "") ||
    /^\D{0,6}\d[\d,.]*$/.test(f.placeholder?.trim() ?? "") ||
    (f.maxLength ?? 1e9) < text.length ||
    // As the form says once it refuses the text (Avature: "Salary Requirements: Input should be numeric").
    /\b(numeric|numbers? only|digits only|invalid (number|value))\b/i.test(f.hint ?? "");
  return {
    fieldId: f.id,
    action: "fill",
    text: digits ? String(amount) : text,
    confidence: "high",
    sources: ["preferences.desiredCompensation"],
  };
}

/**
 * An age bracket ("18-20", "21-29", "60 or older") from the date of birth. Lever's "What is your age range?" got
 * "21-29" for someone younger on Tala and Paytm.
 */
function ageDecision(f: FieldDescriptor, dob: string): Decision | null {
  // Typed: "How old are you?", "Age".
  const typed =
    !f.options && (f.kind === "text" || f.kind === "number") && /\bhow old\b|^(your )?age\W*$/i.test(f.label.trim());
  if (!dob || (!typed && (!f.options || isMulti(f) || !/\bage (range|group|bracket)\b|\bhow old\b/i.test(f.label))))
    return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = todayIso().split("-").map(Number);
  if (!y) return null;
  const age = ty - y - (tm < (m || 1) || (tm === (m || 1) && td < (d || 1)) ? 1 : 0);
  if (!f.options)
    return { fieldId: f.id, action: "fill", text: String(age), confidence: "high", sources: ["personal.dateOfBirth"] };
  const hits = f.options.flatMap((o, i) => {
    const n = (o.match(/\d+/g) ?? []).map(Number);
    const [lo, hi] =
      n.length === 2
        ? n
        : n.length === 1 && /\b(or (younger|under|less)|under|below)\b/i.test(o)
          ? [0, /\bunder|below\b/i.test(o) ? n[0] - 1 : n[0]]
          : n.length === 1 && /\b(or (older|over|more)|over|above|\+)/i.test(o)
            ? [/\bover|above\b/i.test(o) ? n[0] + 1 : n[0], Infinity]
            : [NaN, NaN];
    return age >= lo && age <= hi ? [i] : [];
  });
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["personal.dateOfBirth"],
  };
}

/** "Country/Territory" too: Vladof's Oracle form offered only its own "United States", which the model then picked. */
const RE_HOME_COUNTRY = /^country( ?(\/|or) ?(region|territory))?( of residence)?$/i;

/**
 * A bare "Country" list (Greenhouse's phone country, "Canada +1") gets the candidate's country: the audit rejected
 * Raviga's "Canada +1" as unsupported.
 */
function countryDecision(f: FieldDescriptor, home: string): Decision | null {
  const want = canonicalCountry(home);
  if (isMulti(f) || !want || !RE_HOME_COUNTRY.test(f.label.trim()) || RE_ENTRY_SECTION.test(f.section ?? ""))
    return null;
  const hits = (f.options ?? []).flatMap((o, i) =>
    canonicalCountry(o.replace(/\s*\(?\+[\d\s-]+\)?$/, "")) === want ? [i] : [],
  );
  // A list read only as it is typed in: Paylocity's got the job's country. Oracle's shows what matches the text it holds.
  if ((!f.options && f.kind === "dropdown") || (f.kind === "typeahead" && !hits.length))
    return {
      fieldId: f.id,
      action: "fill",
      intendedAnswer: home,
      searchQuery: home,
      confidence: "high",
      sources: ["personal.address.country"],
    };
  if (!f.options || hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["personal.address.country"],
  };
}

/**
 * A list of another country's states for a candidate living elsewhere takes its "Not Applicable" option: the audit
 * rejected it for Paper Street's US "State" with a British Columbia address.
 */
function regionDecision(f: FieldDescriptor, address: Profile["personal"]["address"]): Decision | null {
  const bare = /^(state|province|state\s*(\/|or)\s*province)$/i.test(f.label.trim());
  // The home address's region in a list that loads as you type: VanArsdel's iCIMS one (address-level1) and Consolidated Messenger's
  // bare "State / Province" got the job's.
  if (
    (f.kind === "dropdown" || f.kind === "typeahead") &&
    !f.optionsKnown &&
    (bare || /\baddress-level1$/i.test(f.autocomplete ?? "")) &&
    address.region &&
    !RE_ENTRY_SECTION.test(f.section ?? "")
  )
    return {
      fieldId: f.id,
      action: "fill",
      intendedAnswer: address.region,
      searchQuery: address.region,
      confidence: "high",
      sources: ["personal.address.region"],
    };
  // The list holding the home region: UKG calls its provinces "County" (Benthic), and the model gave the job's.
  const code = regionCode(address.regionCode || address.region);
  const own = f.options && code ? f.options.flatMap((o, i) => (regionCode(o) === code ? [i] : [])) : [];
  if (
    own.length === 1 &&
    (bare || /^county$/i.test(f.label.trim())) &&
    f.options!.filter((o) => regionCode(o)).length > f.options!.length / 2 && // not a state's counties ("Washington")
    !isMulti(f) &&
    !RE_ENTRY_SECTION.test(f.section ?? "")
  )
    return {
      fieldId: f.id,
      action: "fill",
      optionIndexes: own,
      intendedAnswer: f.options![own[0]],
      confidence: "high",
      sources: ["personal.address.region"],
    };
  const home = canonicalCountry(address.country);
  if (!f.options || isMulti(f) || !home || !bare || RE_ENTRY_SECTION.test(f.section ?? "")) return null;
  const regions = f.options.map(regionCountry).filter(Boolean);
  if (regions.length < 5 || regions.includes(home)) return null;
  const none = f.options.flatMap((o, i) =>
    /^(not applicable|n\/?a|none|other|outside\b|non-u\.?s\.?|international)/i.test(o.trim()) ? [i] : [],
  );
  if (none.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: none,
    intendedAnswer: f.options[none[0]],
    confidence: "high",
    sources: ["personal.address"],
  };
}

/** An option for people of several races: "Two or more races", "Mixed - White and Asian", "White and Black Caribbean". */
const RE_MIXED_RACE = /\b(two or more|multi\w*|mixed|biracial|(white|black|asian) and (white|black|asian))\b/;
/**
 * Race/ethnicity options for the profile's: the same name, else the one option naming its last word ("East Asian" →
 * "Asian or Asian American"). The audit rejected that pick on Ashby's own survey.
 */
function raceDecision(f: FieldDescriptor, races: string[]): Decision | null {
  if (!f.options || !races.length || !/\b(race|racial|ethnicit)/i.test(f.label)) return null;
  const opts = f.options.map(normalize);
  const picks = races.map((r) => {
    const exact = opts.indexOf(normalize(r));
    if (exact >= 0) return exact;
    const word = normalize(r).split(" ").pop()!;
    // Words apart: of "Asian/Asian British - Chinese" and the like, only "Mixed - White and Asian" had the word "asian".
    const hits = f.options!.flatMap((o, i) => {
      const text = normalize(o.replace(/[/-]/g, " "));
      return text.split(" ").includes(word) && !RE_MIXED_RACE.test(text) ? [i] : [];
    });
    return hits.length === 1 ? hits[0] : -1;
  });
  if (picks.includes(-1) || (!isMulti(f) && picks.length !== 1)) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [...new Set(picks)],
    intendedAnswer: picks.map((i) => f.options![i]).join(", "),
    confidence: "high",
    sources: ["demographics.raceEthnicity"],
  };
}

/**
 * The man/woman option for the profile's male/female gender. The model flagged Encom's "Gender Identity" (Woman /
 * Man / Non Binary …) as unknown, and the guess then declined it. Not transgender or "same as at birth" questions.
 */
function genderDecision(f: FieldDescriptor, gender: string): Decision | null {
  const want = /^(male|man)$/i.test(gender)
    ? /^(male|man)\b/i
    : /^(female|woman)$/i.test(gender)
      ? /^(female|woman)\b/i
      : null;
  if (!want || !f.options || !/\bgender\b/i.test(f.label) || /\b(trans|cis)|\bsame as\b|\bassigned\b/i.test(f.label))
    return null;
  const hits = f.options.flatMap((o, i) => (want.test(o.trim()) ? [i] : []));
  if (hits.length !== 1) return null;
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: hits,
    intendedAnswer: f.options[hits[0]],
    confidence: "high",
    sources: ["demographics.gender"],
  };
}

/**
 * A school email, or "I don't have a school email". City Power's "Your primary college/university/school email" got
 * the personal address, with "I don't have a school email" ticked too.
 */
function schoolEmailDecision(f: FieldDescriptor, email: string): Decision | null {
  if (!/\b(school|university|college|student|\.?edu)\b[^?]*\be-?mail\b/i.test(f.label)) return null;
  const base = {
    fieldId: f.id,
    action: "fill" as const,
    confidence: "high" as const,
    sources: ["personal.schoolEmail"],
  };
  if (email && (f.kind === "text" || f.kind === "email")) return { ...base, text: email };
  if (email && f.kind === "checkbox" && /\bnot\b|n['’]t\b|\bno\b/i.test(f.label)) return { ...base, checked: false };
  return unsetFlag(f.id, "Add your school email to your Profile");
}

/** Someone to vouch for the candidate, by the part of the form ("Internship | Reference 1") or the question. */
const asksReference = (f: FieldDescriptor): boolean =>
  /^(text|textarea|email|tel)$/.test(f.kind) &&
  (/\b(references?|referees?)\b(?! (number|code|id)\b)/i.test(f.section ?? "")
    ? /\b(name|e-?mail|phone|telephone|relation\w*|title|position|company|organi[sz]ation|employer|contact|references?)\b/i
    : /\breference (#? ?\d|name|contact)|\b(professional|academic|work|character|provide|list)\b[^?]*\breferences\b/i
  ).test(f.label);

/**
 * Facts only the Profile states, with what to set when it doesn't: never drawn from its other answers (Mr. from the
 * gender, neurodivergent from the disability answer, an advisor's address from the school's name).
 */
function unsetFactDecision(f: FieldDescriptor, p: Profile): Decision | null {
  const l = f.label;
  const title = /^(title|prefix|salutation|(name|courtesy) (title|prefix))$/i.test(l.trim());
  const facts: [asked: boolean, said: string, note: string][] = [
    [asksReference(f), p.referral.references.map((r) => r.name).join(""), "References in Referral and references"],
    [title && !!f.options?.some((o) => /^(mr|ms|mrs|mx)\b/i.test(o.trim())), p.personal.title, "Title in Personal"],
    [
      /\b(identify|consider|are you)\b[^?]*\bneuro-?(diver|atypical)/i.test(l) && !/\bdisab/i.test(l),
      p.demographics.neurodivergent,
      "Neurodivergent in Self-identification",
    ],
    [
      /\bco-?op\b[^?]*\b(advis[eo]r|co-?ordinator)\b/i.test(l),
      p.coop.advisorName || p.coop.advisorEmail,
      "Advisor in Co-op / internship",
    ],
    [
      /\b(co-?op|program(me)?)\b[^?]*\brank\w*\W{1,3}(and |& )?match/i.test(l),
      p.coop.rankMatch,
      "Rank and match in Co-op / internship",
    ],
    [
      /\breasons? (for|of) leaving\b/i.test(l),
      p.experience.map((e) => e.reasonForLeaving).join(""),
      "Reason for leaving in Experience",
    ],
  ];
  const unset = facts.find(([asked, said]) => asked && !said);
  if (!unset) return null;
  // Not in a co-op program: nothing is missing from the Profile, so YOLO doesn't block on it.
  const noCoop = p.coop.inCoopProgram === "no" && unset[2].endsWith("in Co-op / internship");
  return (noCoop ? flag : unsetFlag)(f.id, `Set ${unset[2]} in your Profile`);
}

/** "Reference 2", "Professional Reference #1", "Reference 1 of 2's"; an academic or character one may not be the Nth listed. */
const RE_NTH_REFERENCE =
  /(?<!\b(?:academic|character|personal|peer) )(?:\b(?:professional|work) )?\b(?:references?|referees?) ?#? ?([1-9])\b(?: of \d)?(?:['’]s)?/i;
/** What a reference's box asks, by its whole label: "Company phone" or "First name" is none of these. */
const REFERENCE_BOXES: [RegExp, keyof Profile["referral"]["references"][number], string][] = [
  [/^(full |contact )?name$/i, "name", "name"],
  [/^relation(ship)?( (to|with) (you|(the )?(applicant|candidate)))?$/i, "relationship", "relationship"],
  [/^((job|current) )?title$|^position( title)?$/i, "title", "job title"],
  [/^(company|organi[sz]ation|employer)( name)?$/i, "company", "company"],
  [/^e-?mail( address)?$/i, "email", "email"],
  [/^(tele|(cell|mobile|work) )?phone( number)?$/i, "phone", "phone"],
];
const RE_PHONE_FORMAT = /[x#_\d]{3}/i;

/** A numbered reference's box, from that entry of the Profile alone: never another's, nor one the model makes up. */
function referenceDecision(f: FieldDescriptor, references: Profile["referral"]["references"]): Decision | null {
  if (!asksReference(f)) return null;
  const nth = RE_NTH_REFERENCE.exec(f.label) ?? RE_NTH_REFERENCE.exec(f.section ?? "");
  if (!nth) return null;
  const reference = references[Number(nth[1]) - 1];
  if (!reference?.name.trim())
    return unsetFlag(f.id, `Add Reference ${nth[1]} in Referral and references in your Profile`);
  const asked = f.label
    .replace(RE_NTH_REFERENCE, "")
    .replace(/\((optional|required|[^()]*[x#_\d]{3}[^()]*)\)/gi, "")
    .replace(/^[^a-z]+|[^a-z]+$/gi, "");
  const box = REFERENCE_BOXES.find(([re]) => re.test(asked));
  if (!box) return null;
  const text = reference[box[1]].trim();
  if (!text) return unsetFlag(f.id, `Add the ${box[2]} of Reference ${nth[1]} in your Profile`);
  // A stated format ("XXX-XXX-XXXX"): the AI writes the number that way.
  if (box[1] === "phone" && RE_PHONE_FORMAT.test(`${f.label} ${f.hint ?? ""} ${f.placeholder ?? ""}`)) return null;
  return { fieldId: f.id, action: "fill", text, confidence: "high", sources: ["referral.references"] };
}

/**
 * A take-home exercise's submission: only the candidate has it. Blue Meadow Co's required "Exercise Submission (Shared
 * URL)" got a résumé project's link, and the audit passed it.
 */
const exerciseDecision = (f: FieldDescriptor): Decision | null =>
  !f.options &&
  /\b(exercise|take[- ]home|assignment|coding challenge)\b/i.test(f.label) &&
  /\b(submission|submit|url|link)\b/i.test(f.label)
    ? flag(f.id, "Complete the exercise and add your submission")
    : null;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SEASONS: [RegExp, number[]][] = [
  [/\bspring\b/i, [3, 4, 5]],
  [/\bsummer\b/i, [6, 7, 8]],
  [/\b(fall|autumn)\b/i, [9, 10, 11]],
  [/\bwinter\b/i, [12, 1, 2]],
];

/** The months a range in an option covers: "Spring (January-June)" → 1 to 6. */
function monthSpan(option: string): number[] | null {
  const m = /\b([a-z]{3,9})\.?(?:\s+\d{4})?\s*(?:-|–|\bto\b)\s*([a-z]{3,9})\b/i.exec(option);
  const [a, b] = m ? [m[1], m[2]].map((n) => MONTHS.indexOf(n.slice(0, 3).toLowerCase()) + 1) : [0, 0];
  return a && b ? Array.from({ length: ((b - a + 12) % 12) + 1 }, (_, i) => ((a - 1 + i) % 12) + 1) : null;
}

/**
 * A year or month option picked for the profile date the model cites ("education.0.endDate" → "2028-04"), checked
 * against it: the model miscounts numeric lists, and Green Anchor Co's end year got "2025". Corrected to the right option, or
 * flagged when the list lacks it (Green Anchor Co's years stop at 2027).
 */
export function citedDateCheck(f: FieldDescriptor, d: Decision, profile: Profile): Decision {
  const i = d.optionIndexes?.[0];
  if (d.action !== "fill" || !f.options || i === undefined || d.optionIndexes!.length !== 1) return d;
  const dates = (d.sources ?? []).flatMap((s) => {
    let v: unknown = profile;
    for (const k of s
      .replace(/^profile\./, "")
      .split(/[.[\]]+/)
      .filter(Boolean))
      v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
    return typeof v === "string" && /^\d{4}-\d\d/.test(v) ? [v] : [];
  });
  if (new Set(dates).size !== 1) return d;
  const [year, month] = dates[0].split("-").map(Number);
  const picked = f.options[i].trim();
  const isYear = /^(19|20)\d\d$/.test(picked);
  const monthOf = (o: string) => MONTHS.findIndex((m) => new RegExp(`^${m}[a-z]*\\.?$`, "i").test(o.trim())) + 1;
  if (isYear ? Number(picked) === year : !monthOf(picked) || monthOf(picked) === month) return d;
  const want = isYear ? String(year) : MONTHS[month - 1].replace(/^./, (c) => c.toUpperCase());
  let right = f.options.findIndex((o) => (isYear ? o.trim() === want : monthOf(o) === month));
  // Available from a start date on: the first month offered after it (xAI's April–June for a January start).
  if (right < 0 && !isYear && d.sources?.some((s) => /earliestStartDate$/.test(s)))
    right = f.options.reduce((best, o, j) => {
      const m = monthOf(o);
      return m > month && (best < 0 || m < monthOf(f.options![best])) ? j : best;
    }, -1);
  if (right < 0) return flag(f.id, `No option for ${want}`, want);
  return { ...d, optionIndexes: [right], intendedAnswer: f.options[right] };
}

/**
 * A date, month or year in a résumé section ("Employment": "Start date month"), from that entry: asked about the
 * month lists read apart from the section's company and title, the model skipped Munson's required ones. A full date
 * ("Work Experience 1": "End Date") was left blank for want of a day the profile doesn't hold.
 */
function entryDateDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const sec = RE_ENTRY_SECTION.exec(f.section ?? "");
  const part = /^(start|end|from|to)(?: date)?(?: (month|year))?$/i.exec(f.label.trim());
  if (!sec || !part || isMulti(f)) return null;
  const edu = /education/i.test(sec[1]);
  const i = (Number(sec[2]) || 1) - 1;
  const job = edu ? undefined : profile.experience[i];
  const school = edu ? profile.education[i] : undefined;
  const end = /^(end|to)$/i.test(part[1]);
  const date = end
    ? job?.current
      ? ""
      : (job?.endDate ?? school?.endDate) || school?.expectedGraduation
    : (job ?? school)?.startDate;
  if (!date || !/^\d{4}-\d\d/.test(date)) return null;
  const [year, month] = date.split("-").map(Number);
  const isMonth = /month/i.test(part[2] ?? "");
  const base = {
    fieldId: f.id,
    action: "fill" as const,
    confidence: "high" as const,
    sources: [edu ? "education" : "experience"],
  };
  if (!part[2]) {
    if (f.options || !["date", "month", "text"].includes(f.kind)) return null;
    return { ...base, text: /^\d{4}-\d\d-\d\d$/.test(date) ? date : monthYear(year, month) };
  }
  // Text month formats vary ("01", "Jan", "1"): only a typed year is safe.
  if (!f.options) return isMonth ? null : { ...base, text: String(year) };
  const monthOf = (o: string) => MONTHS.findIndex((m) => new RegExp(`^${m}[a-z]*\\.?$`, "i").test(o.trim())) + 1;
  const hits = f.options.flatMap((o, k) =>
    (isMonth ? monthOf(o) === month || Number(o.trim()) === month : o.trim() === String(year)) ? [k] : [],
  );
  return hits.length === 1 ? { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] } : null;
}

/** A job's "Location" in its résumé section ("Work Experience 2"), from that entry: not the candidate's home. */
function entryLocationDecision(f: FieldDescriptor, experience: Profile["experience"]): Decision | null {
  const sec = RE_ENTRY_SECTION.exec(f.section ?? "");
  if (!sec || /education/i.test(sec[1]) || !/^location$/i.test(f.label.trim())) return null;
  const where = experience[(Number(sec[2]) || 1) - 1]?.location;
  if (!where || (f.kind !== "text" && f.kind !== "textarea")) return null;
  return { fieldId: f.id, action: "fill", text: where, confidence: "high", sources: ["experience"] };
}

/**
 * What a job's or school's section asks that the profile never holds: its street, postal code and pay. The model gave
 * the candidate's own street and postal code for an employer's, and made up streets and "20.00" (Paylocity).
 */
function entryUnknownDecision(f: FieldDescriptor): Decision | null {
  if (!RE_ENTRY_SECTION.test(f.section ?? "") || !["text", "textarea", "typeahead", "number"].includes(f.kind))
    return null;
  const label = f.label.trim();
  const zip = /^(zip|postal)( ?(\/|or) ?(zip|postal))?( code)?$/i.test(label);
  if (!zip && !/^(street( address)?|(street )?address line ?1)$/i.test(label) && !pastPay(f)) return null;
  if (!f.required) return { fieldId: f.id, action: "skip", confidence: "high" };
  if (zip || f.kind !== "text") return flag(f.id, `${NOT_IN_PROFILE}: "${f.section}"`);
  return { fieldId: f.id, action: "fill", text: NOT_APPLICABLE, confidence: "high", sources: ["experience"] };
}

// "When do you expect to complete your degree program?" asks for the graduation date too.
const RE_GRADUATION = /graduat|\b(complet|finish)\w*\b[^?]{0,25}\bdegree\b|\bdegree (completion|end)\b/i;

/**
 * A graduation date among options, matched by year and month or season ("2028-04" → "Spring/Summer 2028"). The
 * model picked "Other" for Munson's "anticipated graduation month and year?" with the note "Graduation is April 2028".
 * High school by its year alone (Cyberdyne's 2023 got "Earlier than the above options" beside "Spring/Summer 2023"); a
 * master's or PhD the profile doesn't plan stays with the model (Cyberdyne's got the bachelor's date).
 */
function graduationDecision(f: FieldDescriptor, profile: Profile): Decision | null {
  const school = /high school|secondary/i.test(f.label);
  const when = profile.education.find((e) => e.expectedGraduation || e.endDate);
  const date = school ? profile.highSchool.graduationYear : when?.expectedGraduation || when?.endDate;
  if (isMulti(f) || !RE_GRADUATION.test(f.label) || !date) return null;
  if (!school && /\b(master|ph\.?\s?d|doctora|mba)/i.test(f.label)) return null;
  const [year, month] = date.split("-").map(Number);
  // "Did You Graduate?" in an education entry (iCIMS), from that entry: flash-lite answered Yes, then No, for a May
  // 2028 graduate.
  const entry = /^education(?: \(?(\d+)\)?)?$/i.exec(f.section ?? "");
  if (entry && /^did you graduate\??$/i.test(f.label.trim())) {
    const e = profile.education[(Number(entry[1]) || 1) - 1];
    const end = (e?.endDate || e?.expectedGraduation || "").split("-").map(Number);
    const [ty, tm] = todayIso().split("-").map(Number);
    return end[0] ? yesNoAnswer(f, end[0] * 12 + (end[1] || 12) <= ty * 12 + tm) : null;
  }
  if (!f.options) {
    // A yes/no question in a box ("Are you graduating in the next 12 months?"), not the date.
    const soon =
      !school && (f.kind === "checkbox" || RE_YES_NO_Q.test(f.label)) ? graduatingSoonDecision(f, year, month) : null;
    if (soon) return soon;
    const d = school || !month ? null : graduationText(f, year, month);
    // Asked with the major (Consolidated Messenger: "please indicate your major AND your anticipated graduation date"), which
    // was left out ("April 2028").
    if (d?.text && when?.major && /\bmajor\b|\bfield of study\b/i.test(f.label)) d.text = `${when.major}, ${d.text}`;
    return d;
  }
  if (f.options.some((o) => /^yes\W*$/i.test(o.trim()))) return school ? null : graduatingSoonDecision(f, year, month);
  // A semester asked for apart from its year ("Graduation Semester:"): options with no year at all.
  const undated =
    !!month &&
    !f.options.some((o) => /\b(19|20)\d\d\b/.test(o)) &&
    f.options.filter((o) => monthSpan(o) || SEASONS.some(([re]) => re.test(o))).length > 1;
  const hits = f.options.flatMap((o, i) => {
    if (!undated && !new RegExp(`\\b${year}\\b`).test(o)) return [];
    const span = monthSpan(o);
    if (month && span) return span.includes(month) ? [i] : [];
    const names = MONTHS.filter((m) => new RegExp(`\\b${m}`, "i").test(o));
    const seasons = SEASONS.filter(([re]) => re.test(o));
    if (undated && !seasons.length) return [];
    if (!month || (!names.length && !seasons.length)) return [i];
    return names.includes(MONTHS[month - 1]) || seasons.some(([, ms]) => ms.includes(month)) ? [i] : [];
  });
  // No dated option: "Yes, I graduate within 12 months" / "No".
  if (!hits.length && !school && f.options.some((o) => /^yes\b/i.test(o.trim())))
    return graduatingSoonDecision(f, year, month);
  if (hits.length !== 1) return null;
  const i = hits[0];
  return {
    fieldId: f.id,
    action: "fill",
    optionIndexes: [i],
    intendedAnswer: f.options[i],
    confidence: "high",
    sources: [school ? "highSchool" : "education"],
  };
}

/**
 * "Are you graduating in the next 6-12 months or recently graduated?" (Yes/No), against the graduation month: Wingtip's
 * got "Yes" for an April 2028 graduate in October 2026. Also "graduating in 2027?" and "graduated by June 2027?".
 */
function graduatingSoonDecision(f: FieldDescriptor, year: number, month = 12): Decision | null {
  const [ty, tm] = todayIso().split("-").map(Number);
  const away = (year - ty) * 12 + month - tm;
  const win = /\b(?:next|within(?: the next)?)\s+(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\s*(month|year)s?\b/i.exec(f.label);
  const by = /\bby (?:([a-z]{3,9})\.? )?(\d{4})\b/i.exec(f.label);
  const inYear = /\bin (\d{4})\b/.exec(f.label);
  let yes: boolean;
  if (win) yes = away >= 0 && away <= Number(win[2] ?? win[1]) * (/year/i.test(win[3]) ? 12 : 1);
  else if (/\b(next|this) year\b/i.test(f.label)) yes = away >= 0 && year <= ty + (/next/i.test(f.label) ? 1 : 0);
  else if (by) {
    const m = by[1] ? MONTHS.indexOf(by[1].slice(0, 3).toLowerCase()) + 1 : 12;
    if (!m) return null;
    yes = year * 12 + month <= Number(by[2]) * 12 + m;
  } else if (inYear) yes = Number(inYear[1]) === year;
  else return null;
  return yesNoAnswer(f, yes);
}

// A yes/no question, maybe after a lead-in: "Do you require sponsorship?" (Violet Sys's text box).
const RE_YES_NO_Q = /(^|[.!?:]\s+)(are|do|does|did|will|would|have|has|had|is|was|were|can|could)\b/i;

/**
 * A rule's fixed Yes or No, in whatever form the field asks it: the one option starting so ("No, I was not referred";
 * with `bare`, a bare "Yes"/"No" first, beside "Yes, but …"), a lone box ticked for Yes, a yes/no question's text box
 * or unread list. Each rule answered only some of these, and the model the rest: it could pick the other.
 */
function yesNoDecision(f: FieldDescriptor, yes: boolean, sources: string[], bare = false): Decision | null {
  const base = { fieldId: f.id, action: "fill" as const, confidence: "high" as const, sources };
  const word = yes ? "Yes" : "No";
  // A negated box ("I am not a U.S. citizen") says the opposite of the question the rule answers.
  if (f.kind === "checkbox") return /\bnot\b|n['’]t\b|\bnever\b/i.test(f.label) ? null : { ...base, checked: yes };
  if (!f.options) {
    if (!RE_YES_NO_Q.test(f.label.trim())) return null;
    if (f.kind === "dropdown" || f.kind === "typeahead") return { ...base, intendedAnswer: word };
    if (f.kind !== "text" && f.kind !== "textarea") return null;
    // A Yes the box asks more about ("If so, where?"): the model writes it.
    const more =
      /\bif (yes|so)\b|\bplease (explain|describe|specify|list|provide|share|elaborate)\b|\b(which|where|what|who|when|how)\b/i;
    if (yes && more.test(f.label)) return null;
    // Hyperion Arms's "Were you referred …? If yes, please provide their name below. Leave blank if not applicable" got "No".
    if (!yes && /\b(leave|keep) (it |this( field)? )?(blank|empty)\b/i.test(f.label))
      return { ...base, action: "skip" };
    return { ...base, text: word };
  }
  const only = (re: RegExp) => {
    const hits = f.options!.flatMap((o, i) => (re.test(o.trim()) ? [i] : []));
    return hits.length === 1 ? hits : null;
  };
  const hits = (bare ? only(yes ? /^yes\W*$/i : /^no\W*$/i) : null) ?? only(yes ? /^yes\b/i : /^no\b/i);
  return hits ? { ...base, optionIndexes: hits, intendedAnswer: f.options[hits[0]] } : null;
}

const yesNoAnswer = (f: FieldDescriptor, yes: boolean) => yesNoDecision(f, yes, ["education"], true);

/**
 * A profile month as text ("April 2028"): asked for a full date, the fill writes it in the input's format on the 1st
 * ("04/01/2028", "2028-04-01").
 */
const monthYear = (year: number, month: number) =>
  new Date(Date.UTC(year, month - 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** A typed graduation date. Asked for a full date, the model left it blank: the profile holds only the month. */
function graduationText(f: FieldDescriptor, year: number, month: number): Decision | null {
  const typed = f.kind === "date" || f.kind === "month";
  if (!typed && (f.kind !== "text" || !/\b(date|when|month|year|term)\b/i.test(f.label))) return null;
  // Also a date's own year box (iCIMS's "Graduation Date Year"): "April 2028" cut to its 4 characters was "Apri".
  const yearOnly =
    !typed &&
    /\byear\b/i.test(f.label) &&
    (!/\b(date|month|term)\b/i.test(f.label) || (/\byear$/i.test(f.label.trim()) && !/\bmonth\b/i.test(f.label)));
  const text = yearOnly ? String(year) : monthYear(year, month);
  return { fieldId: f.id, action: "fill", text, confidence: "high", sources: ["education"] };
}

/**
 * The label, with the hint when the label points at it: Tricell's "export license under the circumstances described
 * below?" was rejected without them. Other hints stay out, since any change to the payload reshuffles verdicts.
 */
function auditQuestion(f: FieldDescriptor): string {
  return f.hint && /\b(described|listed|stated|outlined) (below|above)\b/i.test(f.label)
    ? `${f.label} ${f.hint}`
    : f.label;
}

/**
 * One office or term picked from a list the profile accepts every place or every fitting term of: the audit rejected
 * Encom's "San Francisco, CA" and Daggett's "Summer 2027" as unstated preferences for a candidate open to anywhere
 * and to any term.
 */
function openChoice(f: FieldDescriptor, answer: string, profile: Profile): boolean {
  if (!f.options || isMulti(f) || !f.options.includes(answer)) return false;
  const p = profile.preferences;
  const anywhere = /^(any(where)?)?$/i.test(p.relocationNotes.trim()) && p.preferredLocations.includes("Any");
  if (p.willingToRelocate === "yes" && anywhere && f.options.every((o) => jobCountry(o))) return true;
  return termFits(answer, profile) === true && f.options.every((o) => termFits(o, profile) !== null);
}

/**
 * A second look at the AI's fills, judged against the candidate's data alone: it also catches guesses citing an
 * unrelated profile section ("active funding?" → "No", cited to education). Fails open: the fills stand.
 */
async function auditFills(
  ctx: ServiceCtx,
  fields: FieldDescriptor[],
  base: ReturnType<typeof mappingPayloadBase>,
  decisions: Decision[],
  profile: Profile,
): Promise<Decision[]> {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const items = decisions.flatMap((d) => {
    const f = byId.get(d.fieldId);
    const answer = f && suggestionOf(d, f);
    return d.action === "fill" &&
      f &&
      !needsNoSource(f) &&
      !workAuthAnswer(f, answer ?? "") &&
      !heardOther(f, answer ?? "") &&
      !openChoice(f, answer ?? "", profile) &&
      // The audit called a listed length an unstated preference ("8 months" for "Which co-op term …?").
      !d.sources?.includes(LENGTH_SOURCE) &&
      d.text !== NOT_APPLICABLE &&
      // An unticked box claims nothing (Soylent's "I decline to answer the following questions.").
      !(f.kind === "checkbox" && d.checked === false)
      ? [{ fieldId: f.id, question: auditQuestion(f), answer: answer ?? "" }]
      : [];
  });
  if (!items.length) return decisions;
  try {
    const { profile, resume, learnedAnswers, job, today, desiredCompensationForThisJob } = base;
    const r = await ctx.ai.call(
      {
        system: AUDIT_PROMPT + (job?.postingRequests ? AUDIT_REQUESTS_RULE : ""),
        context: { profile, resume },
        payload: { learnedAnswers, job, today, desiredCompensationForThisJob, items },
        schema: AUDIT_SCHEMA,
        validate: (d) => AuditZ.parse(d),
        timeoutMs: ctx.settings.requestTimeoutMs,
        signal: ctx.signal,
      },
      { model: ctx.model, fallback: ctx.fallback },
    );
    const unsupported = new Set(r.data.verdicts.filter((v) => !v.supported).map((v) => v.fieldId));
    return decisions.map((d) =>
      d.action === "fill" && unsupported.has(d.fieldId) ? flag(d.fieldId, NOT_IN_PROFILE) : d,
    );
  } catch (e) {
    if (ctx.signal?.aborted || e instanceof AllKeysExhaustedError) throw e;
    return decisions;
  }
}

/**
 * Validates AI decisions against what was sent (§10.8.1, §18.3). `told`: the user's instruction is the answer's
 * source (Fill this field), so a fill that cites no profile fact, or that the model was unsure of, still stands.
 */
export function validateDecisions(fields: FieldDescriptor[], raw: RawDecision[], told = false): Decision[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out = new Map<string, Decision>();
  for (const r of raw) {
    const f = byId.get(r.fieldId);
    if (!f || out.has(r.fieldId)) continue;
    let d: Decision = { ...r };
    // A search alone names the answer (Grey Harbour Co's school list: searchQuery "Massachusetts Institute of Technology").
    if (d.action === "fill" && !d.text && !d.intendedAnswer && !d.optionIndexes?.length && d.searchQuery)
      d.intendedAnswer = d.searchQuery;
    if (d.action === "fill" && CHOICE_KINDS.has(f.kind) && f.optionsKnown && f.options?.length) {
      // The option the model names beats its index, which it gets wrong in numeric lists (meant 2028, sent "2: 2024").
      const said = d.intendedAnswer && !isMulti(f) ? normalize(d.intendedAnswer) : "";
      const named = said ? f.options.findIndex((o) => normalize(o) === said) : -1;
      if (named >= 0) d.optionIndexes = [named];
      const idx = d.optionIndexes;
      // A year no option offers: Green Anchor Co's graduation years stop at 2027; the model meant 2028, sent "0: 2027".
      const year = named < 0 && /^(19|20)\d\d$/.test(said) && idx?.length === 1;
      if (year && !(f.options[idx[0]] ?? "").includes(said)) {
        d = flag(f.id, `No option for ${said}`, said);
      } else if (!idx?.length) {
        if (!(f.kind === "dropdown" && d.intendedAnswer)) d = flag(f.id, "No option chosen", suggestionOf(r, f));
      } else if (idx.some((i) => !Number.isInteger(i) || i < 0 || i >= f.options!.length)) {
        d = flag(f.id, "AI chose an invalid option", d.intendedAnswer);
      } else if (!isMulti(f) && idx.length > 1) {
        d.optionIndexes = [idx[0]];
      }
    }
    // A required follow-up that doesn't apply takes "N/A" (Bluth: "If less than 40 hours/week, please state how
    // many…" for a full-time candidate). Any other required field left blank blocks the application: the user must see it.
    if (
      d.action === "skip" &&
      f.required &&
      (f.kind === "text" || f.kind === "textarea") &&
      /^if\b/i.test(f.label.trim())
    )
      d = { ...d, action: "fill", text: NOT_APPLICABLE };
    else if (d.action === "skip" && f.required) d = flag(f.id, r.note || "Required field", suggestionOf(r, f));
    if (d.action === "fill" && d.confidence === "low" && !told)
      d = flag(f.id, r.note || "Low confidence", suggestionOf(r, f));
    if (d.action === "flag" && !d.suggestion && r.action !== "flag") d.suggestion = suggestionOf(r, f);
    // Not the user's own instruction, which may ask for such words. YOLO guesses the field again.
    if (!told && d.action === "fill" && RE_AI_TELL.test(d.text ?? "")) d = flag(f.id, "The answer read as AI-written");
    // No suggestion either: it would only be the guess.
    if (!told && guessed(d, f)) d = flag(f.id, NOT_IN_PROFILE);
    out.set(f.id, d);
  }
  return fields.map((f) => out.get(f.id) ?? flag(f.id, "No AI decision"));
}

const RE_PHONE_BOX = /\b(phone|telephone|mobile|cell|fax)\b/i;
/** Never guessed: told not to invent addresses, the model still gave Nova Scotia's form the university's. */
const RE_STREET_OR_ZIP = /^[^?]*\b(postal|zip|street)\b[^?]*$/i;

/**
 * YOLO: every field still flagged gets the answer most likely to win an interview, in one call that sees why each
 * was flagged and any earlier guess. Profile-derived guards still run on the result (mapFields). Uploads stay as
 * they are: the content script resolves those. Fails open: the flags stand.
 */
async function guessFlagged(
  ctx: ServiceCtx,
  fields: FieldDescriptor[],
  decisions: Decision[],
  base: ReturnType<typeof mappingPayloadBase>,
  sent: (f: FieldDescriptor) => object,
  consentPrefs: Profile["background"],
  /** What the AI is told of the Profile's blank fields, and the flag for a required question one is for. */
  blanks: Record<string, string>,
  blankFlag: (f: FieldDescriptor, path: string | undefined) => Decision | null,
): Promise<Decision[]> {
  const anyBlank = Object.keys(blanks).length > 0;
  // What blocks submitting, and optional questions whose answer can make the application stronger ("Where did you
  // first hear about this position?", "Which teams interest you?"): see guessesOptional. Uploads, consents and
  // policies never. A choice whose options read blank can't be guessed, only gambled: "1" for "a citizen of Iran or Cuba?".
  const flagged = fields.filter(
    (f, i) =>
      decisions[i].action === "flag" &&
      !matchesProfileConsent(f, consentPrefs) &&
      !trapWords(f.label) &&
      !decisions[i].sources?.includes(SCREENING_SOURCE) &&
      decisions[i].note !== NOT_LISTED &&
      !RE_STREET_OR_ZIP.test(f.label) &&
      !entryUnknownDecision(f) &&
      (f.required || (guessesOptional(f) && !needsNoSource(f))) &&
      f.kind !== "file" &&
      !(f.options?.length && f.options.every((o) => !o.trim())),
  );
  if (!flagged.length) return decisions;
  const why = new Map(decisions.map((d) => [d.fieldId, d]));
  const { profile, resume, ...rest } = base;
  try {
    const r = await ctx.ai.call(
      {
        system: BEST_GUESS_PROMPT + (anyBlank ? UNSET_RULE : ""),
        context: { profile, resume },
        payload: {
          ...rest,
          ...(anyBlank && { unsetProfileFields: blanks }),
          fields: flagged.map((f) => ({
            ...sent(f),
            whyUnanswered: why.get(f.id)?.note,
            earlierGuess: why.get(f.id)?.suggestion,
          })),
        },
        schema: anyBlank ? UNSET_DECISIONS_SCHEMA : DECISIONS_SCHEMA,
        validate: (d) => MappingZ.parse(d),
        timeoutMs: ctx.settings.requestTimeoutMs,
        signal: ctx.signal,
      },
      { model: ctx.model, fallback: ctx.fallback },
    );
    // A made-up answer that reads as an AI's ("As an AI, I…") stays unanswered; its em dashes are typed as a person does.
    // Nor is a phone number made up, though told not to: a reference's got one that isn't in the data.
    const known = digitsOnly(JSON.stringify([profile, resume]));
    const phones = new Set(flagged.filter((f) => f.kind === "tel" || RE_PHONE_BOX.test(f.label)).map((f) => f.id));
    const invented = (d: RawDecision) =>
      phones.has(d.fieldId) && digitsOnly(d.text ?? "").length > 6 && !known.includes(digitsOnly(d.text!).slice(-7));
    const raw = r.data.decisions
      .filter((d) => !(d.text && RE_AI_TELL.test(d.text)))
      .map((d) => ({
        ...d,
        ...(d.text ? { text: invented(d) ? NOT_APPLICABLE : plainDashes(d.text) } : {}),
        confidence: "medium" as const,
        sources: [GUESS],
      }));
    const guesses = new Map(validateDecisions(flagged, raw).map((d) => [d.fieldId, d]));
    // A second look: the first pass may have flagged a question without naming the blank field it is for.
    const blankFor = new Map(r.data.decisions.map((d) => [d.fieldId, d.blankField]));
    const left = new Map(flagged.map((f) => [f.id, blankFlag(f, blankFor.get(f.id))]));
    return decisions.map((d) => {
      const blank = left.get(d.fieldId);
      if (blank) return blank;
      const g = guesses.get(d.fieldId);
      return g && g.action !== "flag" ? g : d;
    });
  } catch (e) {
    if (ctx.signal?.aborted || e instanceof AllKeysExhaustedError) throw e;
    return decisions;
  }
}

const AI_PART = "application.aiInvolvement";
const AI_PART_FIELD = {
  name: "AI involvement",
  help: "Whether AI or automation helped with this application, or a promise that none did. Not the candidate's experience with AI, nor whether they are human.",
  group: "",
};

/**
 * YOLO: the blank Profile field an answer decided here rests on: no work authorization entry at all read as "not
 * authorized", no dates as always available. Not when a saved answer holds the question's own.
 */
function restsOnUnset(f: FieldDescriptor, d: Decision, profile: Profile, unset: UnsetFields): string | undefined {
  if (d.action !== "fill") return undefined;
  const asked = normalize(f.label);
  if (profile.learnedAnswers.some((l) => l.normalizedQuestion === asked)) return undefined;
  // With no lengths or dates to go by, screening answers with what the job asks.
  const length = d.sources?.includes(SCREENING_SOURCE) && asksAvailability(f.label);
  const cited = [...(d.sources ?? []), ...(length ? ["coop.acceptableTermLengths"] : [])];
  return cited.flatMap((s) => [s, `${s}.entries`]).find((s) => unset.has(s));
}

export interface MapInput {
  fields: FieldDescriptor[];
  profile: Profile;
  documents: DocumentMeta[];
  job: JobContext | null;
  /** Pay ranges of the posting the application is for, which may be on an earlier page. */
  pays?: Pay[];
  /** YOLO mode: nothing is left for the user, so unanswered fields get a best guess (guessFlagged). */
  yolo?: boolean;
  /** What the posting asks every applicant to put in their application (background/postingRequests.ts). */
  requests?: string[];
  /** YOLO: whether AI helped with the application is the user's to answer, not guessed (shared/aiPledge.ts). */
  leavePledges?: boolean;
  /** The page's AI review checks the answers: they come back `unchecked`, not audited. */
  reviewed?: boolean;
  /** Labels of the page's upload boxes, so no answer claims a document went in that had nowhere to go. */
  uploads?: string[];
  /**
   * What the user typed for the one field they asked to fill (Fill this field). Their words win over their data, so
   * no local policy, audit or profile check overrides the answer.
   */
  instruction?: string;
}

// The model miscounts positions in long lists (picked "Cape Verde +238", the option after "Canada +1"),
// so each option carries its index for the model to read back.
export const numbered = (options: string[]) => options.map((o, i) => `${i}: ${o}`);

/** The profile without what only essays use: tone, emphasis, things to avoid and the (often long) cover letter template. */
export const withoutEssayStyle = <
  P extends Pick<Profile, "essayGuidance" | "skills"> & Parameters<typeof coopForAi>[0],
>(
  p: P,
) => ({
  ...p,
  coop: coopForAi(p),
  skills: skillsForAi(p),
  essayGuidance: { aboutMe: p.essayGuidance.aboutMe, careerGoals: p.essayGuidance.careerGoals },
});

export function mappingPayloadBase(input: Omit<MapInput, "fields">, pay: PayTarget | null = null) {
  const { resumeText, learnedAnswers, ...rest } = input.profile;
  // The model gets the pay to answer for this job, not the rule for choosing it.
  const { strategy: _, ...comp } = rest.preferences.desiredCompensation;
  const asked = (p: PayTarget) => ({
    ...comp,
    amount: String(rounded(p.amount, p.period)),
    period: p.period,
    currency: p.currency,
  });
  // The profile is the prompt part cached across jobs (CallSpec.context), so it holds the lowest pay; a posting's own
  // target goes with the request, or every job with a listed range would re-send the whole profile uncached.
  const floor = payTarget(rest.preferences.desiredCompensation, []);
  const desiredCompensation = floor ? asked(floor) : comp;
  const forJob = pay && asked(pay);
  return {
    profile:
      compactProfile(withoutEssayStyle({ ...rest, preferences: { ...rest.preferences, desiredCompensation } })) ?? {},
    resume: resumeText.slice(0, 12000),
    learnedAnswers: [...learnedAnswers]
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .slice(0, 100)
      // Recency picks which 100; createdAt orders them so the prompt doesn't reshuffle after every fill.
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((l) => ({ q: l.question, a: l.answer })),
    documents: input.documents.map(({ id, label, kind }) => ({ id, label, kind })),
    job: compactProfile({
      company: input.job?.company,
      title: input.job?.jobTitle,
      url: input.job?.url,
      location: input.job?.location,
      descriptionExcerpt: input.job?.text.slice(0, 3000) || input.job?.header,
      postingRequests: input.requests,
    }),
    today: todayIso(),
    ...(forJob && JSON.stringify(forJob) !== JSON.stringify(desiredCompensation)
      ? { desiredCompensationForThisJob: forJob }
      : {}),
  };
}

/** The first pass's local policies, shared with review corrections without making another AI request. */
export function localDecisions(input: MapInput): Map<string, Decision> {
  const home = input.profile.personal.address.country;
  const job = input.job?.location ? jobCountry(input.job.location) : undefined;
  const pay = payTarget(input.profile.preferences.desiredCompensation, input.pays ?? [], job);
  const countries = new Map(input.fields.map((f) => [f.id, workCountry(f.label, home, job, input.job)]));
  const months = experienceMonths(input.profile.experience);
  const jobExperienceMinimum = hasExperienceMinimum(input.job?.text || input.job?.header || "");
  // "Years of experience (excluding internships)": Red Harbour Co's got "Between 1 and 2 Years" for internships alone.
  const fullTime = experienceMonths(
    input.profile.experience.filter((e) => !/\b(intern(ship)?|co-?op)\b/i.test(`${e.employmentType} ${e.title}`)),
  );
  const rows = rowLanguages(input.fields, input.profile.skills.languages);
  const local = new Map<string, Decision>();
  const heard = input.profile.referral.howDidYouHearDefault.trim();
  for (const [i, f] of input.fields.entries()) {
    const excluding = /\b(excluding|not including|other than|besides)\b[^?]*\b(internships?|co-?ops?)\b/i.test(f.label);
    const d =
      unsetFactDecision(f, input.profile) ??
      referenceDecision(f, input.profile.referral.references) ??
      profileConsentDecision(f, input.profile.background) ??
      schoolEmailDecision(f, input.profile.personal.schoolEmail) ??
      exerciseDecision(f) ??
      clearanceDecision(f, job, input.profile) ??
      sinDecision(f, input.profile.workAuthorization) ??
      fullTimeAfterDecision(f, input.profile, input.job) ??
      windowDecision(f, input.profile, input.job) ??
      // Not the candidate's own country for an unknown job's: the question it follows up may name one.
      currentStatusDecision(f, workCountry(f.label, home, job), input.profile.workAuthorization.entries) ??
      workAuthDecision(f, countries.get(f.id), input.profile.workAuthorization.entries) ??
      needsSponsorshipDecision(f, countries.get(f.id), input.profile.workAuthorization.entries) ??
      nationalityDecision(f, countries.get(f.id), input.profile.workAuthorization.entries) ??
      citizenshipPromptDecision(f, countries.get(f.id), input.profile.workAuthorization.entries) ??
      screeningDecision(f, input.profile, input.job) ??
      experienceDecision(f, excluding ? fullTime : months, jobExperienceMinimum) ??
      // Before the graduation date: "After graduation …, when could you start in a full-time role?" got that date.
      returnOfferDecision(f, input.profile) ??
      graduationDecision(f, input.profile) ??
      currentStudentDecision(f, input.profile.education) ??
      currentEmployerDecision(f, input.profile.experience) ??
      languageRowDecision(f, rows, input.profile.skills.languages) ??
      languageYearsDecision(f, rows) ??
      entryDateDecision(f, input.profile) ??
      entryLocationDecision(f, input.profile.experience) ??
      ifOtherDecision(f, input.fields[i - 1], local.get(input.fields[i - 1]?.id)?.intendedAnswer) ??
      heardDecision(f, heard, input.job?.company, input.fields[i + 1]) ??
      (explainsOther(f) && heard && heardOther(input.fields[i - 1], local.get(input.fields[i - 1]?.id)?.intendedAnswer)
        ? { fieldId: f.id, action: "fill" as const, text: heard, confidence: "high" as const, sources: ["referral"] }
        : null) ??
      localToDecision(f, input.profile.personal.address) ??
      officeDecision(f, input.profile.preferences) ??
      relocationDecision(f, input.profile.preferences, input.profile.personal.address) ??
      timezoneDecision(f, input.profile.personal.address) ??
      pursuedEducationDecision(f, input.profile) ??
      obtainedEducationDecision(f, input.profile) ??
      basicsDecision(f, input.profile) ??
      languagesDecision(f, input.profile) ??
      skillsDecision(f, input.profile) ??
      termsDoneDecision(f, input.profile.coop) ??
      pronunciationDecision(f, input.profile.personal) ??
      attachedDecision(f, input.uploads, input.documents) ??
      cohortDecision(f, input.profile) ??
      termsDecision(f, input.profile, input.job ?? null) ??
      termLengthsDecision(f, input.profile, input.job) ??
      relocateAllDecision(f, input.profile.preferences, input.job) ??
      gpaDecision(f, input.profile.education) ??
      startOnDecision(f, input.profile) ??
      entryUnknownDecision(f) ??
      startDecision(f, input.profile.preferences.earliestStartDate) ??
      durationDecision(f, input.profile) ??
      compensationDecision(f, pay) ??
      ageDecision(f, input.profile.personal.dateOfBirth) ??
      citizenDecision(f, countries.get(f.id), input.profile.workAuthorization) ??
      roleCountryDecision(f, job) ??
      appliedOfficeDecision(f, input.job?.location, input.profile.preferences) ??
      countryDecision(f, home) ??
      regionDecision(f, input.profile.personal.address) ??
      raceDecision(f, input.profile.demographics.raceEthnicity) ??
      genderDecision(f, input.profile.demographics.gender) ??
      currentCompanyDecision(f, input.profile.experience) ??
      otherSchoolDecision(f, input.profile.education) ??
      notWorkingDecision(f, input.profile.experience) ??
      contactEmployerDecision(f, input.profile) ??
      statusDecision(f, input.profile.workAuthorization.entries) ??
      otherStatusDecision(f, input.fields, local, countries, input.profile.workAuthorization.entries) ??
      degreeStatusDecision(f, input.profile.education) ??
      // Last: only fields no other rule answers (an optional "from an employee?" heardDecision leaves blank stays so).
      referredDecision(f, input.profile.referral.referrerName);
    if (d) local.set(f.id, d);
  }
  return local;
}

export async function mapFields(
  ctx: ServiceCtx,
  input: MapInput,
): Promise<{ decisions: Decision[]; usedModel: string }> {
  const home = input.profile.personal.address.country;
  const job = input.job?.location ? jobCountry(input.job.location) : undefined;
  const pay = payTarget(input.profile.preferences.desiredCompensation, input.pays ?? [], job);
  const base = mappingPayloadBase(input, pay);
  const countries = new Map(input.fields.map((f) => [f.id, workCountry(f.label, home, job, input.job)]));
  const instruction = input.instruction;
  // An instruction overrides the profile's policies.
  const local = instruction ? new Map<string, Decision>() : localDecisions(input);
  // The user's rule: in YOLO a required question a blank Profile field is for blocks, whatever else could answer it.
  const unset: UnsetFields = input.yolo && !instruction ? unsetFields(input.profile) : new Map();
  // What its words alone didn't give away, the AI names as it does a blank field's question.
  if (input.yolo && !instruction && input.leavePledges) unset.set(AI_PART, AI_PART_FIELD);
  const blankFlag = (f: FieldDescriptor, path = "") =>
    f.required && unset.has(path)
      ? unsetFlag(f.id, path === AI_PART ? PLEDGE_NOTE : `Set ${unset.get(path)!.name} in your Profile`)
      : null;
  for (const f of input.fields) {
    const d = local.get(f.id);
    const blank = d && blankFlag(f, restsOnUnset(f, d, input.profile, unset));
    if (blank) local.set(f.id, blank);
  }
  // A follow-up to a question answered here: the model can't see that answer (Etched's "If you answered other:" was
  // skipped after work authorization got "Other (please explain below)").
  const answeredBefore = new Map<string, string>();
  input.fields.forEach((f, i) => {
    const prev = input.fields[i - 1];
    const d = prev && local.get(prev.id);
    const answer = d?.action === "fill" ? suggestionOf(d, prev) : undefined;
    if (answer && f.hint?.startsWith("Follow-up to the previous question"))
      answeredBefore.set(f.id, `${f.hint}. The candidate answered it: "${answer}".`);
  });
  const rows = rowLanguages(input.fields, input.profile.skills.languages);
  const sent = (f: FieldDescriptor) => {
    const country = countries.get(f.id);
    // Its rows skip the languages its list lacks: the Nth is no longer the profile's Nth.
    const language = rows.length < input.profile.skills.languages.length && rows[languageRow(f) - 1]?.language;
    const hint = answeredBefore.get(f.id) ?? (language ? `This entry is the candidate's ${language}` : undefined);
    return {
      ...f,
      ...(hint ? { hint } : {}),
      ...(f.options ? { options: numbered(f.options) } : {}),
      ...(country ? { workCountry: country } : {}),
    };
  };
  let usedModel = ctx.model;
  // Fields last: everything before them is the same in each of a fill's calls, which prompt caches reuse.
  const { profile, resume, ...rest } = base;
  const blanks = Object.fromEntries([...unset].map(([path, u]) => [path, `${u.name}. ${u.help}`.trim()]));

  async function runChunk(chunk: FieldDescriptor[], retried = false): Promise<Decision[]> {
    try {
      const r = await ctx.ai.call(
        {
          system:
            MAP_FIELDS_PROMPT +
            (instruction ? INSTRUCTION_RULE : unset.size ? UNSET_RULE : "") +
            (input.requests?.length ? MAP_REQUESTS_RULE : ""),
          context: { profile, resume },
          payload: {
            ...rest,
            ...(instruction && { candidateInstruction: instruction }),
            ...(unset.size && { unsetProfileFields: blanks }),
            fields: chunk.map(sent),
          },
          schema: unset.size ? UNSET_MAPPING_SCHEMA : MAPPING_SCHEMA,
          validate: (d) => MappingZ.parse(d),
          timeoutMs: ctx.settings.requestTimeoutMs,
          signal: ctx.signal,
        },
        { model: ctx.model, fallback: ctx.fallback },
      );
      if (r.usedModel !== ctx.model) usedModel = r.usedModel;
      const lengths = new Map(r.data.lengthQuestions?.map((q) => [q.fieldId, q]));
      const blankFor = new Map(r.data.decisions.map((d) => [d.fieldId, d.blankField]));
      const decisions = validateDecisions(chunk, r.data.decisions, !!instruction).map((d, i) => {
        const blank = blankFlag(chunk[i], blankFor.get(d.fieldId));
        if (blank) return blank;
        const q = !instruction && lengths.get(d.fieldId);
        return (q && lengthDecision(chunk[i], q, input.profile)) || d;
      });
      // The model sometimes drops fields from long batches; ask once more for just those.
      const answered = new Set(r.data.decisions.map((d) => d.fieldId));
      const missing = chunk.filter((f) => !answered.has(f.id));
      if (!missing.length || retried) return decisions;
      const again = new Map((await runChunk(missing, true)).map((d) => [d.fieldId, d]));
      return decisions.map((d) => again.get(d.fieldId) ?? d);
    } catch (e) {
      if (!(e instanceof BadOutputError || e instanceof BlockedError)) throw e;
      if (chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2);
        return (
          await Promise.all([runChunk(chunk.slice(0, mid), retried), runChunk(chunk.slice(mid), retried)])
        ).flat();
      }
      if (e instanceof BadOutputError && !retried) return runChunk(chunk, true);
      return [flag(chunk[0].id, e instanceof BlockedError ? "AI declined this field" : "AI response was invalid")];
    }
  }

  const asked = input.fields.filter((f) => !local.has(f.id));
  // Even chunks: the slowest one sets the wait, so no 6/6/6/2.
  const size = Math.ceil(asked.length / Math.ceil(asked.length / ctx.settings.maxFieldsPerRequest));
  const chunks: FieldDescriptor[][] = [];
  for (const f of asked) {
    const last = chunks.at(-1);
    // A follow-up stays with the question it follows: "If yes, what country?" needs that answer.
    if (last && (last.length < size || f.hint?.startsWith("Follow-up to the previous question"))) last.push(f);
    else chunks.push([f]);
  }
  // Each chunk is audited as soon as it is mapped, not after the slowest chunk.
  const audited = await Promise.all(
    chunks.map(async (c) => {
      const decisions = await runChunk(c);
      if (instruction) return decisions;
      if (input.reviewed) return decisions.map((d) => (d.action === "fill" ? { ...d, unchecked: true as const } : d));
      const withCountry = c.map((f) => ({ ...f, workCountry: countries.get(f.id) }));
      return auditFills(ctx, withCountry, base, decisions, input.profile);
    }),
  );
  const answered = new Map(audited.flat().map((d) => [d.fieldId, d]));
  const entries = input.profile.workAuthorization.entries;
  let all = input.fields.map((f) => local.get(f.id) ?? answered.get(f.id)!);
  // Nothing is guessed for a page that won't be sent: Continue YOLO maps it again.
  if (input.yolo && !all.some((d, i) => d.unset && input.fields[i].required))
    all = await guessFlagged(ctx, input.fields, all, base, sent, input.profile.background, blanks, blankFlag);
  return {
    decisions: input.fields.map((f, i) => {
      const d = all[i];
      if (instruction) return d;
      const answer = d.action === "fill" ? (suggestionOf(d, f) ?? "") : "";
      if (deniesNeededSponsorship(f, answer, countries.get(f.id), entries))
        return flag(f.id, "Sponsorship needed in this country", answer);
      if (wrongSiteLink(f.label, answer, d.sources)) return flag(f.id, NOT_IN_PROFILE, answer);
      return citedDateCheck(f, d, input.profile);
    }),
    usedModel,
  };
}

/** The audit mapFields leaves to a page's review, for when there was none: the fields whose answers it rejects. */
export async function auditAnswers(ctx: ServiceCtx, input: MapInput, decisions: Decision[]): Promise<string[]> {
  const home = input.profile.personal.address.country;
  const job = input.job?.location ? jobCountry(input.job.location) : undefined;
  const pay = payTarget(input.profile.preferences.desiredCompensation, input.pays ?? [], job);
  const fields = input.fields.map((f) => ({ ...f, workCountry: workCountry(f.label, home, job, input.job) }));
  const checked = await auditFills(ctx, fields, mappingPayloadBase(input, pay), decisions, input.profile);
  return checked.filter((d) => d.action === "flag").map((d) => d.fieldId);
}
