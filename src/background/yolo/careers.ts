// Employers' own job boards. Each ATS has a public JSON API listing every posting, so checking a company costs one
// small request instead of rendering its career site.
import { alnum, normalize } from "../../shared/normalize";
import { workdayTenant } from "../../shared/workday";
import type { Listing } from "../../shared/yolo";
import { altKey, samePlace, termsDiffer } from "./jobKey";
import type { Link } from "./sources";

type Ats = "greenhouse" | "lever" | "ashby" | "smartrecruiters";
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

interface Board {
  ats: Ats | "workday";
  slug: string;
  /** Workday only: the career site's path segment, its host, and that host's path to it (myworkdaysite.com). */
  site?: string;
  host?: string;
  base?: string;
}

/** `failed`: told when the site gave no answer, rather than answering that there is no such board. */
const json = async <T>(f: Fetcher, url: string, init?: RequestInit, failed?: () => void): Promise<T | null> => {
  const r = await f(url, init).catch(() => null);
  const data = r?.ok ? ((await r.json().catch(() => null)) as T | null) : null;
  if (!data && r?.status !== 404) failed?.();
  return data;
};

/**
 * Every page of a list, one after another, up to `max`; null when the first gives no answer. `failed`: told when a later
 * one doesn't, so what is missing is reported.
 */
async function allPages<T>(
  max: number,
  read: (page: number) => Promise<{ total?: number; jobs?: T[] } | null>,
  failed?: () => void,
): Promise<T[] | null> {
  const out: T[] = [];
  // Only the first page is sure to count them all.
  for (let page = 0, total = Infinity; page < max && out.length < total; page++) {
    const r = await read(page);
    if (!r && !page) return null;
    if (!r) failed?.();
    if (!r?.jobs?.length) break;
    total = r.total || total;
    out.push(...r.jobs);
  }
  return out;
}

/** Every place a posting is open in, as one location. */
const places = (first = "", more: (string | undefined)[] = []) =>
  [...new Set([first, ...more])].filter(Boolean).join("; ");

/** Every posting on a board; null when the board doesn't exist. */
async function boardJobs(
  f: Fetcher,
  b: Board,
  company: string,
  query = "",
  failed?: () => void,
): Promise<Listing[] | null> {
  const L = (url: string, title: string, location: string, posted?: string | number): Listing => ({
    url,
    title,
    company,
    location,
    postedAt: posted ? new Date(posted).getTime() || undefined : undefined,
    source: b.ats,
  });
  switch (b.ats) {
    case "greenhouse": {
      type R = {
        jobs: { absolute_url: string; title: string; location?: { name?: string }; first_published?: string }[];
      };
      const r = await json<R>(f, `https://boards-api.greenhouse.io/v1/boards/${b.slug}/jobs`, undefined, failed);
      return r && r.jobs.map((j) => L(j.absolute_url, j.title, j.location?.name ?? "", j.first_published));
    }
    case "lever": {
      type R = {
        text: string;
        hostedUrl: string;
        categories?: { location?: string; allLocations?: string[] };
        createdAt?: number;
      }[];
      const r = await json<R>(f, `https://api.lever.co/v0/postings/${b.slug}?mode=json`, undefined, failed);
      return (
        r &&
        r.map((j) => L(j.hostedUrl, j.text, places(j.categories?.location, j.categories?.allLocations), j.createdAt))
      );
    }
    case "ashby": {
      type J = { title: string; jobUrl: string; location?: string; publishedAt?: string; secondaryLocations?: { location?: string }[] }; // prettier-ignore
      type R = { jobs: J[] };
      const r = await json<R>(f, `https://api.ashbyhq.com/posting-api/job-board/${b.slug}`, undefined, failed);
      return (
        r &&
        r.jobs.map((j) =>
          L(
            j.jobUrl,
            j.title,
            places(
              j.location,
              j.secondaryLocations?.map((s) => s.location),
            ),
            j.publishedAt,
          ),
        )
      );
    }
    case "smartrecruiters": {
      type R = {
        totalFound?: number;
        content?: {
          id: string;
          name: string;
          location?: { fullLocation?: string; city?: string };
          releasedDate?: string;
        }[];
      };
      // Unsearched: its search gives 1,500 of a company's 3,900 jobs for "software intern", the closest not first.
      const jobs = await allPages(SMARTRECRUITERS_PAGES, async (page) => {
        const url = `https://api.smartrecruiters.com/v1/companies/${b.slug}/postings?limit=100&offset=${page * 100}`;
        const r = await json<R>(f, url);
        return r && { total: r.totalFound, jobs: r.content };
      }, failed); // prettier-ignore
      return (
        jobs &&
        jobs.map((j) =>
          L(
            `https://jobs.smartrecruiters.com/${b.slug}/${j.id}`,
            j.name,
            j.location?.fullLocation ?? j.location?.city ?? "",
            j.releasedDate,
          ),
        )
      );
    }
    case "workday": {
      type R = {
        total?: number;
        jobPostings?: { title: string; externalPath: string; locationsText?: string; postedOn?: string }[];
      };
      const jobs = await allPages(
        WORKDAY_PAGES,
        async (page) => {
          // 20 a page is the most it gives.
          const r = await json<R>(f, `https://${b.host}/wday/cxs/${b.slug}/${b.site}/jobs`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: page * 20, searchText: query }),
          });
          return r && { total: r.total, jobs: r.jobPostings };
        },
        failed,
      );
      return (
        jobs &&
        jobs.map((j) =>
          L(
            `https://${b.host}/${b.base ?? ""}${b.site}${j.externalPath}`,
            j.title,
            j.locationsText ?? "",
            workdayPosted(j.postedOn),
          ),
        )
      );
    }
  }
}

/** "Posted Today" / "Posted Yesterday" / "Posted 3 Days Ago" / "Posted 30+ Days Ago". */
export function workdayPosted(s = "", now = Date.now()): number | undefined {
  if (/today/i.test(s)) return now;
  if (/yesterday/i.test(s)) return now - 86400e3;
  const n = /(\d+)\+?\s*days?/i.exec(s)?.[1];
  return n ? now - Number(n) * 86400e3 : undefined;
}

/** The ATS board a career-site URL points at, if it is one with an API. */
export function boardOf(raw: string): Board | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split("/").filter(Boolean);
  if (/\.myworkday(jobs|site)\.com$/.test(host)) {
    const slug = workdayTenant(u);
    const path = seg.filter((s) => !/^[a-z]{2}-[A-Z]{2}$/.test(s));
    // "/recruiting/acme/Careers": the host serves many companies.
    const base = path[0] === "recruiting" ? `recruiting/${path[1]}/` : undefined;
    const site = path[base ? 2 : 0];
    return site ? { ats: "workday", slug, site, host, ...(base ? { base } : {}) } : null;
  }
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    // An embedded board (the iframe on a company's own careers page) names its board in ?for=.
    const slug = seg[0] === "embed" ? u.searchParams.get("for") : seg[0];
    return slug ? { ats: "greenhouse", slug } : null;
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(host) && seg[0]) return { ats: "lever", slug: seg[0] };
  if (host === "jobs.ashbyhq.com" && seg[0]) return { ats: "ashby", slug: seg[0] };
  if (/^(jobs|careers)\.smartrecruiters\.com$/.test(host) && seg[0]) return { ats: "smartrecruiters", slug: seg[0] };
  return null;
}

const companyOf = (host: string) => {
  const parts = host.replace(/^(www|jobs|careers?|apply)\./, "").split(".");
  return parts.length > 2 ? parts[parts.length - 3] : parts[0];
};

const ATS_NAMES: Record<Board["ats"], string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  smartrecruiters: "SmartRecruiters",
  workday: "Workday",
};

/**
 * A user's career-site URL: its board's API when it has one (one request for all postings), else the page rendered
 * in the hidden host with its job links read off it. "{q}" in the URL is replaced by each search query. `onProblem`
 * hears why the site gave no jobs, when that's a fault rather than no openings.
 */
export async function careerSite(
  f: Fetcher,
  scrape: (url: string) => Promise<Link[] | null>,
  raw: string,
  query: string,
  onProblem?: (problem: string) => void,
): Promise<Listing[]> {
  const url = raw.replace(/\{q\}/g, encodeURIComponent(query));
  const b = boardOf(url);
  if (b) {
    let cut = false;
    const jobs = await boardJobs(f, b, b.slug, query, () => (cut = true));
    if (jobs && cut) onProblem?.(`${ATS_NAMES[b.ats]} stopped answering partway, so some jobs weren't read`);
    if (!jobs) onProblem?.(`No ${ATS_NAMES[b.ats]} job board answered at this URL: check it`);
    return jobs ?? [];
  }
  const host = new URL(url).hostname;
  const read = await scrape(url);
  const links = read && read.filter((l) => !l.frame);
  const jobs = jobLinks(links ?? [], companyOf(host), url);
  // No job links, but an ATS board in an iframe (Greenhouse's embed): its API lists what the frame shows.
  const embed = jobs.length ? null : read?.map((l) => (l.frame ? boardOf(l.href) : null)).find(Boolean);
  const embedded = embed && (await boardJobs(f, embed, embed.slug, query));
  if (embedded) return embedded;
  if (!links) onProblem?.("A bot check stood in for the page");
  else if (!links.length) onProblem?.("The page didn't load in the hidden page, or had no links");
  else if (!jobs.length)
    onProblem?.(
      "No job links found on the page: no openings, or not the page that lists jobs (a search URL with {q} works)",
    );
  return jobs;
}

/** 600 of a site's jobs for one search. */
const WORKDAY_PAGES = 30;
/** 5,000 of a company's jobs. */
const SMARTRECRUITERS_PAGES = 50;

const RE_JOB_LINK =
  /\/(jobs?|positions?|openings?|requisitions?|vacanc\w*|careers?\/job)\/[^?#]*\d|jobdetail|[?&](job_?id|gh_jid|jobreq|req_?id)=|\/j\/[A-Z0-9]{6,}|\.recruitee\.com\/o\/[^/?#]/i;
const RE_NOT_TITLE = /^(apply( now)?|learn more|view( job| details)?|see (details|more)|read more|details|more)$/i;

/** Job-detail links on a rendered career page: title = link text, location = the card's next line. */
export function jobLinks(links: Link[], company: string, base: string): Listing[] {
  const seen = new Set<string>();
  return links.flatMap((l) => {
    let href: string;
    try {
      href = new URL(l.href, base).toString();
    } catch {
      return [];
    }
    const title = l.text.trim();
    if (!RE_JOB_LINK.test(href) || title.length < 4 || title.length > 140 || RE_NOT_TITLE.test(title) || seen.has(href))
      return [];
    seen.add(href);
    const lines = (l.card ?? "").split("\n").map((s) => s.trim());
    return [{ url: href, title, company, location: lines[lines.indexOf(title) + 1] ?? "", source: "careers" }];
  });
}

/** Same title, however a board words it, and not for another term. */
export const sameTitle = (a: string, b: string) => altKey("", a) === altKey("", b) && !termsDiffer(a, b);

/** "none:<day>": no board found that day, looked for again after this many. "" was saved without a day, once. */
const NO_BOARD_DAYS = 14;

/**
 * Where a board listing (LinkedIn hides its "Apply" link from logged-out visitors) is posted on the employer's own
 * ATS: their Greenhouse, Ashby or Lever board, found by trying slugs made from the company name. `known` caches the
 * company's boards ("greenhouse:acme,lever:acme") across calls, and that it has none only once every site said so: a
 * failed request says nothing.
 */
export async function findOnEmployerBoard(
  f: Fetcher,
  l: Listing,
  known: Record<string, string>,
  boards: Map<string, Listing[] | null>,
  now = Date.now(),
): Promise<string | null> {
  const name = normalize(l.company);
  if (!name) return null;
  const today = Math.floor(now / 86400e3);
  const none = /^none:(\d+)$/.exec(known[name] ?? "");
  if (none && today - Number(none[1]) < NO_BOARD_DAYS) return null;
  const tries: Board[] =
    known[name] && !none
      ? known[name].split(",").map((id) => ({ ats: id.split(":")[0] as Ats, slug: id.split(":")[1] }))
      : (["greenhouse", "ashby", "lever"] as const).flatMap((ats) =>
          [...new Set([alnum(name), name.replace(/ /g, "-"), name.split(" ")[0]])].map((slug) => ({ ats, slug })),
        );
  const theirs: string[] = [];
  let failed = false;
  for (const b of tries) {
    const id = `${b.ats}:${b.slug}`;
    if (!boards.has(id)) {
      let unanswered = false;
      const jobs = await boardJobs(f, b, l.company, "", () => (unanswered = true));
      if (unanswered) {
        failed = true;
        continue;
      }
      boards.set(id, jobs);
    }
    const jobs = boards.get(id);
    if (!jobs) continue;
    theirs.push(id);
    const same = jobs.filter((j) => sameTitle(j.title, l.title));
    // One of several openings with this title: the one in the listing's place.
    const own = same.find((j) => samePlace(j.location, l.location)) ?? same[0];
    if (!own) continue;
    known[name] = id;
    return own.url;
  }
  // A company named like another ("Acme Robotics", "Acme") can have both their boards: each is kept.
  if (!failed && (!known[name] || none)) known[name] = theirs.join(",") || `none:${today}`;
  return null;
}
