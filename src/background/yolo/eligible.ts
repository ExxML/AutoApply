// Whether an opened posting states a requirement the candidate doesn't meet, for YOLO to skip it. A wrong skip costs
// more than a wasted application: code picks the sentences, the AI says what each asks for, and code compares that with
// the Profile. Whatever is missing, unclear, or only preferred counts as met.
import { canonicalCountry } from "../../shared/constants";
import type { Profile } from "../../shared/profileSchema";
import type { Yolo } from "../../shared/yolo";
import { isInternship } from "./filter";

type Candidate = Pick<Profile, "workAuthorization" | "education">;

export type Kind = "citizenship" | "clearance" | "degree" | "graduation";

/** What a sentence asks of every applicant, as the AI reads it. */
export interface Need {
  /** The sentence's index. */
  i: number;
  kind: Kind;
  /** Required of every applicant to this job, not preferred, conditional or of some locations only. */
  firm: boolean;
  /** citizenship: the countries whose citizens qualify. */
  countries?: string[] | null;
  /** citizenship: people without it qualify too: permanent residents, or anyone authorized to work. */
  residents?: boolean | null;
  authorized?: boolean | null;
  /** clearance: one held now, not one to be obtained. */
  held?: boolean | null;
  /** degree: every level that qualifies, pursued or held. */
  levels?: string[] | null;
  /** graduation: the earliest and latest that qualify, "YYYY-MM"; "" for none given. */
  from?: string | null;
  to?: string | null;
}
/**
 * `role`: for a job whose title was unsure, whether the posting is for what the user searches, or for another "field" or
 * "level" (a permanent job).
 */
export interface Verdict {
  needs: Need[];
  role?: "same" | "unsure" | "field" | "level";
  /** The words of the posting that show another role. */
  quote?: string;
}
export interface Question {
  sentences: string[];
  /** Asks about the role too. */
  role: boolean;
  /** All of it, for the role: many open with the company and give the duties late. "" when the role isn't asked. */
  posting: string;
}

const RE_KIND: Record<Kind, RegExp> = {
  citizenship: /\bcitizen(s|ship)?\b|\b(u\.?s\.?|american|canadian) nationals?\b|\bpermanent residen|\bgreen card\b|\bu\.?s\.? persons?\b/i, // prettier-ignore
  clearance: /\bclearances?\b/i,
  degree: /\bph\.? ?d\b|\bdoctora\w*|\bmaster(['’]?s)?\b|\bmasters\b|\bm\.?b\.?a\b|\bm\.?sc?\b(?! (office|excel|word|teams|sql|project|suite))|\bgraduate[- ](level |degree|student|program|school)|\bpost-?graduate/i, // prettier-ignore
  graduation: /\bgraduat\w*[^.]*\b20\d\d\b|\b20\d\d\b[^.]*\bgraduat\w*|\bclass of\b/i,
};
/** Said to every applicant by law, of no requirement. */
const RE_EQUAL =
  /\bregardless of\b|\bwithout regard\b|\bequal[- ](employment )?opportunit|\bdiscriminat|\bprotected (class|status|characteristic|veteran)|\baccommodation|\bdiverse\b|\bdiversity\b/i;
/** Not a must, whatever the AI makes of it. */
const RE_SOFT =
  /\bprefer\w*|\bnice[- ]to[- ]have\b|\ba plus\b|\bdesir(ed|able)\b|\bideal(ly)?\b|\ban asset\b|\bbonus\b|\bor equivalent\b|[ée]quivalente?s?\b|\bequivalent experience\b|\bencouraged\b|\b(may|might) (not |also )?(be|need|have|requir\w*)\b|\bin some cases\b|\bdepending on\b|\bif applicable\b/i;
const RE_OBTAIN = /\b(obtain|obtaining|eligib\w*|get|acquire|apply for|able to (hold|receive)|sponsor\w*)\b/i;
/** Not enrolled yet: "enrolled in, or intending to enroll in, a Master's program" can be a bachelor's student. */
const RE_INTENDS = /\b(inten[dt]\w*|plan\w* (to|on)|admitted|accepted (in)?to)\b/i;
/** Export-controlled work the job may have, not has. */
const RE_MAY_NEED =
  /\b(may|might|could) (require|involve|include|need|have)\b[^.]{0,100}\b(access|export|ITAR|EAR|clearance|controlled)\b/i;
/** Export rules' other way in: "…or be eligible to obtain the required authorizations from the Department of State". */
const RE_LICENSE =
  /\b(eligible|able|qualif\w+)\s+(to (obtain|receive)|for)\b[^.]{0,60}\b(authori[sz]ations?|licen[sc]es?)\b/i;
/** A visa or permit is enough too: "are a US citizen, have your green card or long-term visa". */
const RE_PERMIT =
  /\b(visas?|work permits?|permit holders?|work authori[sz]ation|(authori[sz]ed|eligible|legally able) to work)\b/i;
/** The heads of a posting's lists: what follows one is wished for, or is required, until the next. */
const RE_HEAD =
  /(?<soft>\bnice[- ]to[- ]haves?\b|\bgood[- ]to[- ]haves?\b|\b(?:preferred|desired|desirable|additional|optional|bonus|ideal)(?: \w+)? (?:qualifications?|skills?|experiences?|requirements?|education|attributes|background|knowledge|points)\b|\bbonus\b|\beven better\b|\bpreferred\s*:|\bpluses\b|\bextra credit\b|\bwe(?:['’]d| would) (?:also )?love\b|\bstands? out\b|\bsets? you apart\b|\bdistinguish\w* you\b|\bideal candidate\b)|\b(?:requirements?|required|qualifications?|must[- ]haves?|responsibilities|eligibility|who you are|what you(?:['’]ll| will) (?:do|need|bring)|about (?:you|us|the)|education)\b/gi;
/** The employer takes people who need a visa. */
const RE_SPONSORS =
  /\bvisa sponsorship\b|\bsponsor\w* (a |your |work )?visas?\b|\b(sponsorship|visas?)\b[^.]{0,40}\b(available|provided|offered|supported)\b|\bwe (do |can |will )?(offer |provide )?(visa )?sponsor/i;
const RE_NOT = /\b(no|not|unable|cannot|can['’]t|won['’]t|without|never)\b|n['’]t\b/i;

/** Students the employer takes from abroad. */
const RE_ABROAD = /\b(CPT|OPT|TN visa|work permits?|[Ii]nternational (students|candidates|applicants))\b/;
/** A bachelor's student or graduate is taken too, wherever the posting says so. */
const RE_BACHELOR_TOO = /\b([Bb]achelor\w*|[Uu]ndergrad\w*|BSc?|B\.Sc?\.?|BA|BASc|BEng|B\.?Tech)\b/;

const LEVELS = ["diploma", "associate", "bachelor", "master", "doctorate"];
const RE_BACHELOR = /\b(bachelor\w*|undergrad\w*|b\.?sc?\b|b\.?a\b|b\.?eng|college students?|associate)\b/i;

/** A posting's sentences, one for each item of a list; "U.S. Government" isn't two. */
const sentences = (text: string) => [
  ...new Set(
    text
      .split(/\n+|(?<=[.!?])(?<!\b[A-Za-z]\.)\s+(?=[A-Z•])|\s*[•·▪]\s*/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
/** Whether a sentence stands in a list of what is only wished for. */
function wished(text: string, s: string): boolean {
  const at = text.indexOf(s);
  const last = [...text.slice(0, Math.max(0, at)).matchAll(RE_HEAD)].at(-1);
  return !!last?.groups?.soft;
}
/** Longer is a page's text run together: only what is around the words counts, and more after than before. */
const BEFORE = 200;
const AFTER = 700;
const cut = (s: string, re: RegExp) => {
  const at = s.search(re);
  return s.length <= BEFORE + AFTER ? s : s.slice(Math.max(0, at - BEFORE), at + AFTER);
};
/** More than this isn't one job's requirements. */
const MAX_SENTENCES = 15;

const country = (s: string) => canonicalCountry(s) ?? s.trim().toLowerCase();
/** The candidate's level of education, pursued or held; -1 when the Profile doesn't say. */
const level = (p: Candidate) => Math.max(-1, ...p.education.map((e) => LEVELS.indexOf(e.degreeLevel)));
const graduations = (p: Candidate) =>
  p.education.map((e) => e.expectedGraduation || e.endDate).filter((d) => /^\d{4}-\d\d/.test(d));

/**
 * What an answer depends on: a job skipped for a requirement is checked again once this changes. `strict`: it was
 * skipped while only clear matches were applied to, so on that setting too.
 */
export const checkedFor = (
  p: Candidate,
  y: Pick<Yolo, "skipIneligible" | "queries" | "unclearTitles">,
  strict = false,
): string =>
  JSON.stringify([
    y.queries,
    y.skipIneligible && [
      p.workAuthorization.entries.map((e) => [e.country, e.status]),
      p.workAuthorization.securityClearance,
      p.workAuthorization.noOtherCitizenship,
      p.education.map((e) => [e.degreeLevel, e.expectedGraduation || e.endDate]),
    ],
    ...(strict ? [y.unclearTitles] : []),
  ]);
/** Both kinds, as things are now: a job skipped against anything else is checked again. */
export const checkedNow = (...of: Parameters<typeof checkedFor>): string[] => [
  checkedFor(of[0], of[1]),
  checkedFor(of[0], of[1], true),
];

/** Whether the Profile says the candidate isn't a citizen of any of these; false when it doesn't say. */
function notCitizen(p: Candidate, countries: string[], residents: boolean): boolean {
  const { entries, noOtherCitizenship } = p.workAuthorization;
  const wanted = countries.map(country);
  return (
    wanted.length > 0 &&
    wanted.every((c) => {
      const e = entries.find((x) => country(x.country) === c);
      // A country the Profile doesn't list may still be the candidate's, unless it says there is no other.
      if (!e?.status) return noOtherCitizenship === "yes" && entries.some((x) => /citizen/i.test(x.status));
      return !/citizen/i.test(e.status) && !(residents && /permanent|resident|green card/i.test(e.status));
    })
  );
}

/** What to ask about a posting; null when nothing in it could rule the candidate out. */
export function questions(text: string, p: Candidate, maybe: boolean): Question | null {
  const grads = graduations(p).map((d) => d.slice(0, 4));
  const could = (s: string): RegExp | null => {
    if (RE_EQUAL.test(s) || RE_SOFT.test(s) || RE_LICENSE.test(s)) return null;
    if (RE_KIND.citizenship.test(s) && p.workAuthorization.entries.length) return RE_KIND.citizenship;
    if (RE_KIND.clearance.test(s) && p.workAuthorization.securityClearance === "None" && !RE_OBTAIN.test(s))
      return RE_KIND.clearance;
    if (RE_KIND.degree.test(s) && level(p) >= 0 && level(p) < 3 && !RE_BACHELOR.test(s)) return RE_KIND.degree;
    if (RE_KIND.graduation.test(s) && grads.length && !grads.some((y) => s.includes(y))) return RE_KIND.graduation;
    return null;
  };
  const picked = sentences(text).flatMap((s) => {
    const re = could(s);
    return re && !wished(text, s) ? [cut(s, re)] : [];
  });
  if (picked.length > MAX_SENTENCES) picked.length = 0;
  if (!picked.length && !maybe) return null;
  return { sentences: picked, role: maybe, posting: maybe ? text : "" };
}

const months = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
const RE_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Whether the Profile fails what a sentence asks. */
function fails(n: Need, s: string, p: Candidate, text: string): boolean {
  if (!n.firm || !RE_KIND[n.kind].test(s) || RE_SOFT.test(s) || RE_EQUAL.test(s) || RE_LICENSE.test(s)) return false;
  const elsewhere = (re: RegExp) => sentences(text).some((x) => re.test(x) && !RE_NOT.test(x));
  switch (n.kind) {
    case "citizenship":
      if (
        n.authorized ||
        (RE_PERMIT.test(s) && !RE_NOT.test(s)) ||
        elsewhere(RE_SPONSORS) ||
        elsewhere(RE_ABROAD) ||
        elsewhere(RE_MAY_NEED)
      )
        return false;
      return notCitizen(p, n.countries ?? [], !!n.residents);
    case "clearance":
      return !!n.held && !RE_OBTAIN.test(s) && p.workAuthorization.securityClearance === "None";
    case "degree": {
      const wanted = (n.levels ?? []).map((l) => LEVELS.indexOf(l));
      // One unread, or a bachelor's named beside them, is doubt enough.
      if (!wanted.length || wanted.includes(-1) || level(p) < 0) return false;
      if (RE_BACHELOR.test(s) || RE_INTENDS.test(s)) return false;
      // "Pursuing a Master's" in one line, "we welcome Bachelor's to PhD level" in another.
      if (level(p) === 2 && RE_BACHELOR_TOO.test(text)) return false;
      return level(p) < Math.min(...wanted);
    }
    case "graduation": {
      const mine = graduations(p).map((d) => months(d));
      const [from, to] = [n.from ?? "", n.to ?? ""];
      if (!mine.length || (!from && !to) || [from, to].some((d) => d && !RE_MONTH.test(d))) return false;
      // Another line, for another start, may take the candidate's.
      if (sentences(text).some((x) => RE_KIND.graduation.test(x) && graduations(p).some((d) => x.includes(d.slice(0, 4))))) return false; // prettier-ignore
      // A term's grace: "graduating in 2027" is loosely meant.
      return mine.every((m) => (!!from && m < months(from) - 4) || (!!to && m > months(to) + 4));
    }
  }
}

const quoted = (s: string) => `“${s.length > 200 ? `${s.slice(0, 199)}…` : s}”`;
const WHY: Record<Kind, string> = {
  citizenship: "Needs a citizenship you don't have",
  clearance: "Needs a security clearance you don't have",
  degree: "Needs a higher degree than yours",
  graduation: "Your graduation date is outside what it asks",
};
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); // prettier-ignore

export const NOT_CLEARLY = "Its title is unclear, and its posting doesn't clearly match your searches";
/** Less isn't a posting: a page still loading, or a title alone. */
const READABLE = 200;
/** Whether a posting that could be read isn't surely for what the user searches; false when the AI didn't say. */
export const doubtful = (q: Question, v: Verdict, text: string): boolean =>
  q.role && !!v.role && v.role !== "same" && text.length >= READABLE;

/** A quote of another field that isn't one: software is in it. */
const RE_SOFTWARE = /\b(software|programming|coding|developers?|web|apps?|applications?)\b/i;

/**
 * Why the job is skipped, quoting the posting; "" when nothing in it surely rules the candidate out. `title`: the job's,
 * which may say it is an internship.
 */
export function ineligible(q: Question, v: Verdict, text: string, p: Candidate, title = ""): string {
  for (const n of v.needs) {
    const s = q.sentences[n.i];
    if (s && fails(n, s, p, text)) return `${WHY[n.kind]}: ${quoted(s)}`;
  }
  if (!q.role || (v.role !== "field" && v.role !== "level")) return "";
  // Words that aren't the posting's prove nothing.
  const said = plain(v.quote ?? "");
  if (said.length < 12 || !plain(text).includes(said)) return "";
  if (v.role === "field" ? RE_SOFTWARE.test(said) : isInternship(title)) return "";
  return `Another ${v.role === "field" ? "kind" : "level"} of job than you search for: ${quoted(v.quote!)}`;
}
