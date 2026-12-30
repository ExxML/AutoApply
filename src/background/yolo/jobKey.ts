// One key per posting, whichever board or link it was found through, so a job is never applied to twice.
import { RE_SF_HOST } from "../../shared/constants";
import { normalize } from "../../shared/normalize";
import { workdayTenant } from "../../shared/workday";
import { resolvePlace, type Place } from "./places";

const parse = (raw: string) => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

/** Query parameters that name the posting; every other one (utm_*, ref, source…) is tracking. */
const ID_PARAMS = ["gh_jid", "jk", "jobid", "job", "id", "req", "requisitionid", "token", "for", "pid"];

/**
 * On a page whose path names no posting, the parameters that do under a name of the site's own: every job of an Avature
 * site applies at ".../ApplicationMethods?folderId=531804", and the first one's record had the next seven skipped as
 * applied to.
 */
const RE_ID_NAME =
  /(id|no|num(ber)?|code|key|job|req(uisition)?|posting|vacancy|opening|position|opportunity|folder)$/i;
const RE_NOT_JOB_ID =
  /utm|source|src|campaign|session|track|visit|click|ref|site|org|company|client|portal|lang|locale|board|section|tenant|user|candidate|step|page|form/i;
const RE_ACCOUNT_PATH = /(^|\/)(log-?in|sign-?(in|on|up)|sso)(\/|$)/i;
const RE_ID_VALUE = /^([a-z]{0,4}[-_]?\d{3,}([-_]\d+)?|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const RE_SHORTENER = /^(go|links?|l)\.|^(bit\.ly|grnh\.se|lnkd\.in|tinyurl\.com|rb\.gy|cutt\.ly|t\.co)$/;
const siteIds = (u: URL) =>
  [...u.searchParams]
    .filter(([k, v]) => RE_ID_NAME.test(k) && !RE_NOT_JOB_ID.test(k) && RE_ID_VALUE.test(v))
    .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
    .sort()
    .join("&");

export function jobKey(raw: string): string {
  const u = parse(raw);
  if (!u) return raw.trim().toLowerCase();
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const seg = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const q = (k: string) => [...u.searchParams].find(([p]) => p.toLowerCase() === k)?.[1];
  const after = (s: string) => (seg.includes(s) ? seg[seg.indexOf(s) + 1] : undefined);

  if (/\.myworkday(jobs|site)\.com$/.test(host)) {
    // …/job/<location>/<title>_<REQ>[-N]: "-N" numbers the same requisition's postings in other locations.
    // The REQ itself can hold a hyphen ("JR-0110807"): only a short number after a digit is a copy number.
    const slug = seg.slice(seg.indexOf("job") + 1).find((s) => s.includes("_"));
    const req = slug
      ?.split("_")
      .pop()
      ?.replace(/(?<=\d)-\d{1,2}$/, "");
    if (req) return `workday:${workdayTenant(u)}:${req.toLowerCase()}`;
  }
  // Greenhouse ids are global: a company page's gh_jid and the board's /jobs/<id> name the same posting.
  const gh = q("gh_jid") ?? (/greenhouse\.io$/.test(host) ? (q("token") ?? after("jobs")) : undefined);
  if (gh && /^\d+$/.test(gh)) return `greenhouse:${gh}`;
  if (host === "jobs.lever.co" || host === "jobs.eu.lever.co") return `lever:${seg[1] ?? ""}`;
  if (host === "jobs.ashbyhq.com") return `ashby:${seg[1] ?? ""}`;
  // The application form ("/oneclick-ui/company/<Co>/publication/<uuid>") names its posting by publication id only:
  // keyed on "company", every SmartRecruiters form read as one job, so one submission flagged them all as applied.
  if (host.endsWith("smartrecruiters.com") && seg[0] === "oneclick-ui" && after("publication"))
    return `sr:${after("publication")!.toLowerCase()}`;
  if (host.endsWith("smartrecruiters.com") && seg[1]) return `sr:${seg[1].split("-")[0]}`;
  if (host === "apply.workable.com" && seg[1] === "j") return `workable:${seg[2] ?? ""}`;
  if (host.endsWith("linkedin.com") && seg[0] === "jobs" && seg[1] === "view")
    return `linkedin:${/(\d+)$/.exec(seg[2] ?? "")?.[1] ?? seg[2]}`;
  if (host.endsWith("indeed.com") && q("jk")) return `indeed:${q("jk")}`;
  if (/(^|\.)glassdoor\.[a-z.]+$/.test(host) && (q("jl") ?? q("joblistingid")))
    return `glassdoor:${q("jl") ?? q("joblistingid")}`;
  if (host.endsWith("ziprecruiter.com") && q("jid")) return `ziprecruiter:${q("jid")}`;
  if (seg.includes("CandidateExperience") && after("job")) return `oracle:${host}:${after("job")}`;
  if (q("ats") === "successfactors" || RE_SF_HOST.test(host)) {
    const id = q("jobid") ?? q("career_job_req_id") ?? seg.find((s) => /^\d{6,}$/.test(s));
    if (id) return `sf:${host}:${id}`;
  }
  // Eightfold names a posting by path (/careers/job/<id>) or by ?pid=<id> on /careers.
  const ef = after("job") ?? q("pid");
  if (host.endsWith("eightfold.ai") && ef) return `eightfold:${host}:${ef}`;
  // One page for every posting, which only the query names: keyed without it, a company's second job on UKG, UKG Ready
  // or Taleo's small-business edition read as already applied to.
  const ukg = /\.(ultipro\.(com|ca)|ukg\.net)$/.test(host) && q("opportunityid");
  if (ukg) return `ukg:${ukg.toLowerCase()}`;
  const ready = /\.saashr\.com$/.test(host) && (q("showjob") ?? q("jobid"));
  if (ready) return `ukgready:${/^\d+/.exec(seg[1] ?? "")?.[0] ?? host}:${ready}`;
  if (host.endsWith(".tbe.taleo.net") && q("rid")) return `taleo:${(q("org") ?? "").toLowerCase()}:${q("rid")}`;
  // By its short link and its recruitment page alike.
  if (host === "workforcenow.adp.com" && q("cid") && q("jobid"))
    return `adp:${q("cid")!.toLowerCase()}:${q("jobid")!.toLowerCase()}`;
  if (host.endsWith("icims.com") && after("jobs")) return `icims:${host}:${after("jobs")}`;

  // A link shortener's codes tell jobs apart by case alone: go.example.com/2cq and /2cQ.
  if (RE_SHORTENER.test(host) && seg.length === 1) return `${host}/${seg[0]}`;
  const path = seg
    .join("/")
    .replace(/\/(apply(\/applymanually)?|application|thanks|confirmation)$/i, "")
    .toLowerCase();
  const ids =
    ID_PARAMS.flatMap((k) => (q(k) ? [`${k}=${q(k)}`] : [])).join("&") ||
    (/\d{3,}/.test(path) || RE_ACCOUNT_PATH.test(path) ? "" : siteIds(u));
  return `${host}/${path}${ids ? `?${ids}` : ""}`;
}

/** An Eightfold posting's id, on its own host or the employer's: careers.lospollos.com/careers/job/<id>, …?pid=<id>. */
const eightfoldId = (key: string) => /(?:^eightfold:[^:]+:|\/careers(?:\/job\/|\?pid=))(\d{9,})(?!\d)/.exec(key)?.[1];

/** An Avature posting's site, in any language, and id: …/JobDetail/<title>/<id>, …/JobDetail?jobId=<id>. */
const avatureId = (key: string) =>
  /^([^/]+)(?:\/[a-z]{2}_[a-z]{2})?(?:\/([^?]+))?\/jobdetail(?:\/(?:[^/?]+\/)?|\?jobid=)(\d+)$/
    .exec(key)
    ?.slice(1)
    .join(":");

/** One form for the keys that name one posting in two ways. */
const canonical = (key: string) => eightfoldId(key) ?? avatureId(key) ?? key;
/**
 * Whether two job keys name one posting: Los Pollos's was applied to again under its employer-domain address, IBM's by
 * its other link.
 */
export const sameKey = (a: string, b: string): boolean => canonical(a) === canonical(b);

/** A record's key; one written before its posting's id was part of the key is read from its address instead. */
export const recordKey = (a: { key: string; url: string }): string =>
  /\/(opportunity(detail|apply)|viewrequisition|\d+\.careers)$/.test(a.key) || /^[^:/]+\/[^\d?]*$/.test(a.key)
    ? jobKey(a.url)
    : a.key;

/**
 * Whether the address names one posting. SuccessFactors' shared application page ("career4.successfactors.com/careers
 * ?company=X") names none: as every Acuity job's key, the first one's record read as "already applied" for the next.
 * Nor does a site's root, a locale root ("careers.x.com/us/en") or a sign-in page ("passport.amazon.jobs/"): one
 * Amazon job that failed at sign-in skipped the next as applied.
 */
export function namesPosting(raw: string): boolean {
  const key = jobKey(raw);
  // SAP's is career5.successfactors.eu; Relecloud's, career-hcm20.ns2cloud.com: its first job's failure there skipped
  // its next two as applied.
  if (!key.split("/")[0].includes(":") && RE_SF_HOST.test(key.split("/")[0])) return false;
  // A Workday page without a requisition is the site's home, sign-in or candidate home ("…/Tyrell/userHome").
  if (/^[^/:]*\.myworkday(jobs|site)\.com\//.test(key)) return false;
  const generic = /^[^/:]+\/([^?]*)$/.exec(key); // no ATS id and no id parameter
  if (!generic) return true;
  // A sign-in host or page (iCIMS's "login.icims.com/u/login/password"): VanArsdel's wait for a code there was recorded
  // under it, and its next job skipped as applied.
  if (/^(login|signin|sso|auth|identity)\./.test(key)) return false;
  const segs = generic[1].split("/").filter((s) => s && !/^[a-z]{2}([-_][a-z]{2})?$/.test(s));
  // A sign-up page too: IBM's ("ibm.com/account/reg/us-en/signup") is the same for every job of its.
  if (segs.some((s) => /^(log-?in|sign-?(in|on|up)|sso)$/.test(s))) return false;
  return segs.length > 0 && !segs.every((s) => /log-?in|sign-?(in|on|up)|auth|sso|identity|account|register/.test(s));
}

/**
 * A posting link the site sent elsewhere on its own host, to a page naming no posting: Tediore's closed Greenhouse posting
 * (".../careers/jobs/?gh_jid=8289767") lands on its general job list, whose "Apply now" leads back to that list.
 */
export function leftPosting(start: string, now: string): boolean {
  const generic = (u: string) => /^[^/:]+\/[^?]*$/.test(jobKey(u));
  try {
    return !generic(start) && generic(now) && namesPosting(now) && new URL(start).host === new URL(now).host;
  } catch {
    return false;
  }
}

const JOB_BOARD_HOST = /(^|\.)(indeed\.com|linkedin\.com|glassdoor\.[a-z.]+|ziprecruiter\.com)$/i;

/**
 * A posting's number in its address: the last run of 4+ digits ("…/JobDetail/…/216226", "…_JR0287933"). With `want`,
 * that number if the address holds it anywhere (Red Harbour Co's application pages carry "?jobId=216226").
 */
export function postingNumber(raw: string, want?: string): string | undefined {
  // A board's listing key cannot identify the employer's requisition after sign-in or account creation.
  if (!want && JOB_BOARD_HOST.test(parse(raw)?.hostname ?? "")) return undefined;
  let u = raw;
  try {
    u = decodeURIComponent(raw);
  } catch {
    // a stray % in the address: read as it is
  }
  if (want) return u.includes(want) ? want : undefined;
  // Not the host's own digits.
  return /(\d{4,})(?!.*\d{4,})/.exec(u.replace(/^[a-z]+:\/\/[^/]+/i, ""))?.[1];
}

/**
 * A posting link the site answered with another page of its own: its number is gone from the address and the page, and
 * the page isn't headed by its title. Coho's closed "/global/en/job/JR11781" lands on its careers home, whose featured
 * job's Apply was pressed, and that job's form filled. `headings`: the page's title and headings; `text`: its words.
 */
export function strayed(item: { url: string; title: string }, now: string, headings: string, text: string): boolean {
  const id = postingNumber(item.url);
  if (!id || postingNumber(now, id) || text.includes(id) || headings.includes(id)) return false;
  if (parse(item.url)?.host !== parse(now)?.host) return false;
  const words = normalize(item.title)
    .split(" ")
    .filter((w) => w.length > 3 && !/^\d+$/.test(w));
  const shown = ` ${normalize(headings)} `;
  // Half its words: a posting's own heading words it a little differently, or in the site's other language.
  return words.length > 0 && words.filter((w) => shown.includes(` ${w}`)).length < words.length / 2;
}

const TITLE_FORMS: [RegExp, string][] = [
  [/\b(20\d\d|summer|fall|autumn|winter|spring|\d+ ?months?|full ?time|part ?time)\b/g, ""],
  [/\bengineering\b/g, "engineer"],
  [/\bdevelopment\b/g, "developer"],
  [/\b(internships?|interns|co ?op|coop)\b/g, "intern"],
];

/** A company's normalized name without its legal form: "Acme, Inc." is "acme". */
export const companyName = (company: string): string =>
  normalize(company)
    .replace(/\b(inc|llc|ltd|corp|corporation|co)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Company and title, as boards and the employer's own posting both word them: the same job reached through
 * another source ("Software Engineering Intern (Summer 2027)" on Glassdoor, "Software Engineer Intern" on the ATS)
 * or another requisition copy. Places are left out: boards shorten them ("Ottawa" for "Kanata, Ottawa, ON").
 */
export function altKey(company: string, title: string): string {
  let t = normalize(title);
  for (const [re, to] of TITLE_FORMS) t = t.replace(re, to);
  return `${companyName(company)}|${t.replace(/\s+/g, " ").trim()}`;
}

const TERMS = [/\b(summer|fall|autumn|winter|spring)\b/g, /\b(20\d\d)\b/g, /\b(\d+) ?months?\b/g];

/**
 * Whether two titles altKey makes one name different terms: Prestige Worldwide's "Software Developer, Summer 2027 (Co-op/Internship)
 * - 12 Months" read as applied to through its "Winter 2027 … - 4 Months". Only when both name that part: a board's
 * title often drops it.
 */
export function termsDiffer(a: string, b: string): boolean {
  const parts = (t: string, re: RegExp) =>
    new Set([...normalize(t).matchAll(re)].map((m) => m[1].replace("autumn", "fall")));
  return TERMS.some((re) => {
    const [x, y] = [parts(a, re), parts(b, re)];
    return x.size > 0 && y.size > 0 && ![...x].some((p) => y.has(p));
  });
}

/**
 * Where a resumed application starts over. A SuccessFactors run stopped mid sign-in keeps that page's session-bound
 * address (Primatech's "login_ns=forgot_pwd&requestParams=…"): Resume reopened the password reset instead of the job.
 * Its posting's own link starts the job again; other addresses stay as they are.
 */
export function restartUrl(raw: string): string {
  const u = parse(raw);
  if (!u || !RE_SF_HOST.test(u.hostname)) return raw;
  const q = (k: string) => [...u.searchParams].find(([p]) => p.toLowerCase() === k)?.[1];
  const [company, id] = [q("company"), q("career_job_req_id")];
  if (!company || !id) return raw;
  return `${u.origin}/career?career_ns=job_listing&company=${encodeURIComponent(company)}&career_job_req_id=${encodeURIComponent(id)}`;
}

/**
 * SuccessFactors' newer career sites keep a posting's languages side by side ("…/1616-fr_CA/"): the wording rules are
 * English, and Red Lantern Co's French application stuck at its sign-up. The posting's English address, if it is another's.
 */
export function englishPosting(raw: string): string | undefined {
  const u = parse(raw);
  const path = u?.pathname.replace(/\/+$/, "") ?? "";
  if (!u || !/\/job\/.*\/\d+-(?!en_)[a-z]{2}_[A-Z]{2}$/.test(path)) return undefined;
  u.pathname = path.replace(/[a-z]{2}_[A-Z]{2}$/, "en_US/");
  return u.toString();
}

/** Where an application starts: the ATS's own form page, skipping its description page where the URL allows. */
export function applyUrl(raw: string): string {
  const u = parse(raw);
  if (!u) return raw;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.replace(/\/+$/, "");
  for (const k of [...u.searchParams.keys()]) if (/^utm_|^(ref|source|src)$/i.test(k)) u.searchParams.delete(k);
  if ((host === "jobs.lever.co" || host === "jobs.eu.lever.co") && path.split("/").length === 3)
    u.pathname = `${path}/apply`;
  else if (host === "jobs.ashbyhq.com" && path.split("/").length === 3) u.pathname = `${path}/application`;
  else if (/\.myworkday(jobs|site)\.com$/.test(host) && path.includes("/job/") && !path.includes("/apply"))
    u.pathname = `${path}/apply/applyManually`;
  else if (englishPosting(u.toString())) return englishPosting(u.toString())!;
  // The short link job lists carry opens ADP's sign-in for employees; the posting is on its recruitment page.
  else if (host === "workforcenow.adp.com" && path === "/job" && u.searchParams.has("cid"))
    u.pathname = "/mascsr/default/mdf/recruitment/recruitment.html";
  else if (host === "apply.workable.com" && /\/j\/[^/]+$/.test(path)) u.pathname = `${path}/apply`;
  return u.toString();
}

/** What tells postings apart: a queued job, an application or a posting just found. */
export interface Posting {
  key: string;
  /** altKey, "" when its company or title isn't known. */
  alt: string;
  title: string;
  location: string;
  /** The key of the board listing it was found by. */
  listing?: string;
}

/** A board numbers its listings, not the employer's openings: two numbers can be one job. */
const RE_LISTING_KEY = /^(linkedin|indeed|glassdoor|ziprecruiter):/;
const RE_UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

/** Where a key keeps its posting's id, and the id; null when it has none ("example.com/careers/software-intern"). */
function idIn(key: string): { of: string; id: string } | null {
  // "workday:acme:r-12"; not "localhost:8080/jobs/12".
  const ats = /^([a-z]+:(?!\d+\/)(?:.*:)?)([^:]+)$/.exec(key);
  if (ats) return { of: ats[1], id: ats[2].toLowerCase() };
  const [path, params = ""] = key.split("?");
  const host = path.split("/")[0];
  const [name, value] = params.split("&")[0].split("=");
  if (value) return { of: `${host}?${name}`, id: value.toLowerCase() };
  const id = path
    .split("/")
    .slice(1)
    .findLast((s) => /\d{4,}|^\d+$|^[0-9a-f]{10,}$/.test(s) || RE_UUID.test(s));
  return id ? { of: host, id: RE_UUID.exec(id)?.[0] ?? /\d{4,}(?!.*\d{4,})/.exec(id)?.[0] ?? id } : null;
}
const number = (id: string) => RE_UUID.exec(id)?.[0] ?? /\d{4,}$/.exec(id)?.[0];
const hostIn = (key: string) => key.split(/[/?]/)[0];

/** Whether two locations share a place: the same words, or a city both name ("Ottawa", "Kanata, Ottawa, ON"). */
export function samePlace(a: string, b: string): boolean {
  const places = (s: string) => s.split(/[;|]/).filter((p) => normalize(p));
  const words = (s: string) => normalize(s).split(" ").filter((w) => w !== "in").sort().join(" "); // prettier-ignore
  const cities = (s: string) => s.split(/[,()/]| - /).filter((p) => resolvePlace(p).some((m) => m.city)).map(normalize); // prettier-ignore
  const near = (x: Place, y: Place) => x.country === y.country && (!x.region || !y.region || x.region === y.region);
  return places(a).some((p) =>
    places(b).some((q) => {
      if (words(p) === words(q)) return true;
      const theirs = cities(q);
      // London, ON isn't London, UK.
      return cities(p).some((c) => theirs.includes(c)) && resolvePlace(p).some((x) => resolvePlace(q).some((y) => near(x, y))); // prettier-ignore
    }),
  );
}

/**
 * Whether two postings are one job. Their keys decide where they can: different numbers on one site are different
 * openings, however alike their titles (a bank's 4-, 8- and 12-month co-ops). A board's listing, or a link that has no
 * number, is the same job only with the same company, title, term and place. Unsure is no: a run that lands on a posting
 * already applied to stops there, while a job taken for another is never applied to at all.
 */
export function samePosting(a: Posting, b: Posting): boolean {
  const keys = (p: Posting) => [p.key, p.listing].filter((k): k is string => !!k).map(canonical);
  const theirs = keys(b);
  if (keys(a).some((k) => theirs.includes(k))) return true;
  if (!a.alt || a.alt !== b.alt || termsDiffer(a.title, b.title)) return false;
  const [x, y] = [a.key, b.key].map((k) => (RE_LISTING_KEY.test(k) ? null : idIn(k)));
  if (x && y) {
    // One number on a site's posting page and its application page, or on the ATS and the employer's own site.
    const n = number(x.id);
    if (n && n === number(y.id)) return true;
    if (x.of === y.of) return false;
  }
  return !!a.location && !!b.location && samePlace(a.location, b.location);
}

/** Postings to look others up in. */
export class Postings {
  private keys = new Set<string>();
  private alts = new Map<string, Posting[]>();
  constructor(list: Posting[] = []) {
    list.forEach((p) => this.add(p));
  }
  add(p: Posting) {
    for (const k of [p.key, p.listing]) if (k) this.keys.add(canonical(k));
    if (p.alt) this.alts.set(p.alt, [...(this.alts.get(p.alt) ?? []), p]);
  }
  has(p: Posting): boolean {
    return (
      [p.key, p.listing].some((k) => k && this.keys.has(canonical(k))) ||
      !!this.alts.get(p.alt)?.some((q) => samePosting(p, q))
    );
  }
}

/** Two addresses of one site with no number to compare: an old record of a submission may be the job. */
export const maybeSame = (a: Posting, b: Posting): boolean =>
  !!a.alt &&
  a.alt === b.alt &&
  !termsDiffer(a.title, b.title) &&
  hostIn(a.key) === hostIn(b.key) &&
  (!idIn(a.key) || !idIn(b.key)) &&
  (!a.location || !b.location);
