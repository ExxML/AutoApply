// Which found postings YOLO applies to: the user's queries, places, age and exclusions, decided locally. A job left out
// by mistake costs more than a wasted application, so only clear proof leaves one out.
import { normalize } from "../../shared/normalize";
import type { Listing, Yolo } from "../../shared/yolo";
import { companyName } from "./jobKey";
import { resolvePlace, within, type Place } from "./places";

/** Words split at punctuation too: "Application/Software Developer Co-op/Intern", "MS+PhD"; "C++" and "C#" stay whole. */
const words = (s: string) =>
  normalize(s.replace(/[^\p{L}\p{M}\p{N}+#]+|(?<=[\p{L}\p{N}]{2})[+#]+|[+#]+(?=\p{L})/gu, " "));

// ---------- titles ----------

/** "maybe": applied to after the clear fits, once its full posting has been checked (eligible.ts). */
export type Fit = "yes" | "maybe" | "no";
const RANK: Record<Fit, number> = { no: 0, maybe: 1, yes: 2 };
const best = (fits: Fit[]) => fits.reduce<Fit>((a, b) => (RANK[b] > RANK[a] ? b : a), "no");
const worst = (fits: Fit[]) => fits.reduce<Fit>((a, b) => (RANK[b] < RANK[a] ? b : a), "yes");

const forms = (w: string) => [w, `${w}s`, `${w}es`, `${w}ing`, `${w}ship`, `${w}ships`, w.replace(/s$/, "")];
/** Whether a title (from `words`) holds one of the words or phrases, whole. */
const list = (...all: string[]) => new RegExp(`(?<= )(?:${all.join("|")})(?= )`);
const has = (t: string, re: RegExp) => re.test(` ${t} `);

const INTERN = list(
  "intern(?:s|ships?)?",
  "coops?",
  "co ops?",
  "work terms?",
  "placements?",
  "students?",
  "apprentic(?:es?|eships?)",
  "trainees?",
  "traineeships?",
  "fellow(?:s|ships?)?",
  "residen(?:ts?|cy|cies)",
  "summer analysts?",
  "stagiaires?",
);
/** Whether a title says it is an internship, by any of its names. */
export const isInternship = (title: string) => has(words(title), INTERN);
/** Another level named outright, with none of the words above. */
const OTHER_LEVEL = list("new grad(?:uate)?s?", "graduate program(?:me)?", "entry level", "early career", "permanent");
/** A season, term or year: what internship titles that don't say "intern" still name. */
const DATED = list("summer", "fall", "autumn", "winter", "spring", "20\\d\\d", "\\d+ months?");

const DEVELOPER = list("developers?", "programmers?", "coders?", "developpeu(?:rs?|ses?)");
/** Software work by name, with no "developer" or "engineer" needed. */
const SOFTWARE_ROLE = list(
  "swe",
  "sde",
  "sdet",
  "back ?end",
  "front ?end",
  "full ?stack",
  "devops",
  "devsecops",
  "sre",
  "site reliability",
  "ios",
  "android",
  "firmware",
  "programming",
  "coding",
  "test automation",
  "qa automation",
  "automation qa",
);
const SOFTWARE = list("software", "sw", "logiciels?");
const ENGINEER = list("engineer(?:s|ing)?", "engr", "eng", "development", "dev");
/** What makes an engineer beside it a software one… */
const SOFTWARE_TYPE = list("web", "mobile", "apps?", "applications?", "cloud", "platforms?", "embedded", "computer", "java", "python", "react", "net", "c\\+\\+", "c#", "aws"); // prettier-ignore
/** …and what does for "developer", where "software" is a wider step. */
const DATA_TYPE = list("data", "ai", "ml", "aiml", "machine learning", "artificial intelligence", "genai", "llms?");
/** May be software work: the posting says. */
const SOFTWARE_HINT = list("web", "mobile", "apps?", "computer science", "computing", "qa", "quality assurance", "comp sci"); // prettier-ignore
/** Another kind of engineering or "development" altogether. */
const OTHER_FIELD = list(
  "process", "civil", "mechanical", "electrical", "chemical", "manufacturing", "industrial(?! placement)", "structural",
  "environmental", "hardware", "hw", "electronics?", "microelectronics", "electromechanical", "fpga", "asics?", "vlsi", "pcb", "petroleum", "mining", "geotechnical", "geological", "materials?", "biomedical",
  "bioprocess", "nuclear", "aerospace", "aeronautical", "thermal", "hvac", "piping", "welding", "packaging", "sales",
  "marketing", "transportation", "traffic", "highway", "roadway", "bridge", "water", "wastewater", "construction",
  "facilit(?:y|ies)", "data cent(?:er|re)s?", "rf", "analog", "photonics?", "opti(?:cs|cal)", "propulsion", "maintenance",
  "(?:business|partner|customer|market|corporate|people|employee|career|professional|property|donor|real estate|land|learning and|talent|organi[sz]ational|leadership|workforce|drug|clinical|formulation|curriculum|community|youth|fund|economic) develop(?:ment|ers?)",
  "fundraising", "statistical", "cnc", "plc", "content", "seo",
); // prettier-ignore

/** How surely a title is software work. `wide`: searched as "developer", which engineers of software-like things are too. */
function softwareFit(t: string, wide: boolean): Fit {
  const other = has(t, OTHER_FIELD);
  if (has(t, SOFTWARE)) return "yes";
  // "Business Developer", "Statistical Programmer": the word is there, in another sense perhaps.
  if (has(t, DEVELOPER) || has(t, SOFTWARE_ROLE)) return other ? "maybe" : "yes";
  if (has(t, ENGINEER)) {
    const typed = has(t, SOFTWARE_TYPE) ? "yes" : has(t.replace(/\bdata cent(er|re)s?\b/g, ""), DATA_TYPE) ? (wide ? "yes" : "maybe") : null; // prettier-ignore
    if (typed) return other ? "maybe" : typed;
    // "Engineering Intern", "Systems Engineer Intern".
    return other || !wide ? "no" : "maybe";
  }
  return has(t, SOFTWARE_HINT) && !other ? "maybe" : "no";
}

const RE_DEV_WORD = /^(developers?|dev|development|programmers?|coders?)$/;
const RE_SOFTWARE_WORD = /^(software|swe|sde|sw)$/;
const RE_ENGINEER_WORD = /^engineer(s|ing)?$/;
/** Other searches' words that mean the same. */
const SYNONYMS = [
  ["data", "analytics"],
  ["analyst", "analytics", "analysis"],
  ["scientist", "science"],
  ["manager", "management"],
  ["designer", "design"],
  ["researcher", "research"],
  ["consultant", "consulting"],
  ["accountant", "accounting"],
  ["marketer", "marketing"],
  ["recruiter", "recruiting", "recruitment"],
  ["nurse", "nursing"],
  ["teacher", "teaching"],
  ["writer", "writing"],
];
/** Often the same work, not always: "Supply Chain Intern - AI" isn't machine learning. */
const NEAR = ["ml", "ai"];
/** Phrases and their short forms, as one word. */
const SHORT: [RegExp, string][] = [
  [/\bmachine learning\b/g, "ml"],
  [/\bartificial intelligence\b/g, "ai"],
  [/\bquality assurance\b/g, "qa"],
  [/\buser experience\b/g, "ux"],
  [/\bhuman resources\b/g, "hr"],
];
const short = (s: string) => SHORT.reduce((t, [re, to]) => t.replace(re, to), words(s));

/**
 * Whether a title has every word of a search, as itself, another form of it or a synonym. `internships`: its source
 * lists nothing else, so a title that doesn't say so may be one.
 */
export function titleFit(title: string, query: string, internships = false): Fit {
  // "Co-op" is one word of a search, as "coop" is.
  const wanted = short(query).replace(/\bco op\b/g, "coop").replace(/\bwork term\b/g, "intern").split(" "); // prettier-ignore
  const t = short(title);
  const own = (w: string) => forms(w).some((f) => ` ${t} `.includes(` ${f} `));
  return worst(
    wanted.filter(Boolean).map((w): Fit => {
      if (has(w, INTERN)) {
        if (has(t, INTERN)) return "yes";
        return !has(t, OTHER_LEVEL) && (internships || has(t, DATED)) ? "maybe" : "no";
      }
      // "business development intern" isn't about software; and a search's own word always counts for something.
      if (RE_DEV_WORD.test(w))
        return own(w) && has(words(query), OTHER_FIELD) ? "yes" : best([softwareFit(t, true), own(w) ? "maybe" : "no"]);
      if (RE_SOFTWARE_WORD.test(w)) return softwareFit(t, false);
      if (own(w)) return "yes";
      if (RE_ENGINEER_WORD.test(w))
        return has(t, DEVELOPER) || has(t, SOFTWARE_ROLE) || has(t, ENGINEER)
          ? "yes"
          : has(t, SOFTWARE)
            ? "maybe"
            : "no";
      if (SYNONYMS.some((g) => g.some((s) => forms(s).includes(w)) && g.some(own))) return "yes";
      return NEAR.includes(w) && NEAR.some(own) ? "maybe" : "no";
    }),
  );
}

// ---------- places ----------

const RE_REMOTE = /\b(remote|anywhere|work from home)\b/i;

/**
 * Places are ";"-separated. "in": one matches a wanted country, region or city it lies in ("Kelowna" is in British
 * Columbia and Canada), or names it word for word. Remote places match when remote work is allowed and their area, if
 * any, overlaps a wanted one ("Remote - Canada" for Ontario, not "Remote in USA"). "out": every place is known, and
 * nothing it may mean is wanted, or near it: Redmond, for a wanted Seattle, is in its state. Anything else,
 * "2 Locations" or no place at all, is "unknown".
 */
export function placeFit(location: string, wanted: string[], remoteOk: boolean): "in" | "out" | "unknown" {
  if (!wanted.length) {
    const only = location.split(/[;|]/).map((p) => p.trim());
    return !remoteOk && only.every((p) => /^\(?(fully )?(remote|anywhere|work from home)\)?$/i.test(p)) ? "out" : "in";
  }
  const areas = wanted.map(resolvePlace);
  // A wanted place that can't be read proves nothing to be outside it.
  const known = wanted.every((w, i) => areas[i].length || RE_REMOTE.test(w));
  const inside = (p: Place) => areas.flat().some((a) => within(p, a));
  const around = (p: Place) => areas.flat().some((a) => within(a, p));
  // By a wanted city's likeliest meaning only: "London" would bring in all of Kentucky.
  const near = (p: Place) => areas.some(([a]) => a?.city && within(p, { country: a.country, region: a.region }));
  const anyRemote = wanted.some((w, i) => !areas[i].length && RE_REMOTE.test(w));
  // "or" in small letters: "OR" is Oregon. "3 locations Paris, France; …" is a job list's summary of what follows.
  const places = location.replace(/^\s*\d+ locations?\b/i, "").split(/[;|•·\n]| \/ | or /);
  const fits = places.map((place): "in" | "out" | "unknown" => {
    const said = ` ${words(place)} `;
    const remote = RE_REMOTE.test(place);
    const rest = place.replace(/\b(remote|anywhere)\b( in| -|,)?/gi, "").trim();
    const may = rest ? resolvePlace(rest) : [];
    if (remote && remoteOk && (!may.length || may.some((p) => inside(p) || around(p)))) return "in";
    if ((remote && anyRemote) || may.some(inside) || wanted.some((w) => words(w) && said.includes(` ${words(w)} `)))
      return "in";
    if (remote && !remoteOk && !may.length) return "out";
    // "Canada" for a wanted Toronto: it may be there.
    return known && may.length && !may.some((p) => around(p) || near(p)) ? "out" : "unknown";
  });
  return fits.includes("in") ? "in" : fits.every((f) => f === "out") ? "out" : "unknown";
}

// ---------- the posting ----------

/** `reason`: why it is left out, or why it's unsure. `title`: it is left out for its title alone. */
export interface Judged {
  fit: Fit;
  reason: string;
  title?: boolean;
}
const out = (reason: string): Judged => ({ fit: "no", reason });

/** Whether a posting is for this user, its title last: one left out for its title fits in everything else. */
export function judge(l: Listing, y: Yolo, now = Date.now()): Judged {
  if (l.easyApply) return out("Easy Apply (not supported yet)");
  const company = companyName(l.company);
  if (company && y.skipCompanies.some((c) => companyName(c) === company)) return out("Company skipped");
  // Always, an internship's too: the user listed the word.
  const t = ` ${words(l.title)} `;
  const bad = y.excludeTitleWords.find((w) => words(w) && t.includes(` ${words(w)} `));
  if (bad) return out(`Title has "${bad}"`);
  if (placeFit(l.location, y.locations, y.remoteOk) === "out") return out("Location");
  // A day over: boards round a posting's age.
  if (l.postedAt && now - l.postedAt > (y.postedWithinDays + 1) * 86400e3) return out("Too old");
  // Jobright recommends by the roles in the user's Jobright preferences, not by these queries.
  const internships = /\b(intern|co-?op|student)/i.test(l.source);
  const fit = l.source === "jobright" ? "yes" : best(y.queries.map((q) => titleFit(l.title, q, internships)));
  if (fit === "no") return { ...out("Title doesn't match a search"), title: true };
  return { fit, reason: fit === "maybe" ? "Title may not match a search" : "" };
}
