// One discovery cycle: read every source, keep the new postings that fit the user, queue them for applying.
import { normalize } from "../../shared/normalize";
import { createStorage } from "../../shared/storage";
import {
  SOURCE_GROUPS,
  type Board,
  sourceGroup,
  type Application,
  type LeftOut,
  type Listing,
  type QueueItem,
  type QueueSort,
  type SourceGroup,
  type SourceRow,
  type Yolo,
} from "../../shared/yolo";
import { boardOf, careerSite, findOnEmployerBoard, type Fetcher } from "./careers";
import { checkedNow } from "./eligible";
import { judge, type Judged } from "./filter";
import { altKey, jobKey, maybeSame, Postings, recordKey, sameKey, samePosting, type Posting } from "./jobKey";
import { loadPlaces } from "./places";
import { updateQueue, userSkipped } from "./applicationStore";
import { getRun } from "./runner";
import { openSearches, searchLabel, shownAs, type Search } from "./searches";
import { plainError, startSourceCheck } from "./sourceCheck";
import { titleOutside, verdict, whenFree, type Free } from "./term";
import {
  glassdoorMore,
  glassdoorSearch,
  INDEED_ACCOUNT,
  indeedHost,
  indeedSearch,
  JOBRIGHT_PAGE,
  jobrightFeed,
  linkedinPage,
  linkedinSearch,
  feedFile,
  parseFeed,
  parseGlassdoor,
  parseIndeed,
  parseJobrightFeed,
  parseLinkedIn,
  parseZipRecruiter,
  indeedSignedOut,
  zipRecruiterSearch,
  type Link,
} from "./sources";

const store = createStorage("background");
/** Titles asked about per AI call: in a longer list more are overlooked. */
const TITLES = 100;
/** Titles remembered, the latest last. */
const MAX_TITLES = 20_000;
/** Board search pages read per search, to the end of its results, a second apart at most. */
const PAGES = 30;
const LINKEDIN_PAGE = 10;
/** To the 1,000 jobs LinkedIn shows at most: a search's results ran to page 40 (live, 2026-12-29). */
const LINKEDIN_PAGES = 100;
const PAGE_GAP_MS = 1000;
/**
 * Two boards refuse searches at random, and the same page asked again is usually answered: LinkedIn about 1 logged-out
 * search in 4 with a 429, at any pace (live, 2026-11-07), ZipRecruiter about half with a Cloudflare check. Asked again 2,
 * 4 then 6 s on.
 */
const RETRIES = 3;
const RETRY_MS = 2000;
async function persist(ask: () => Promise<Response>, refused: (r: Response) => boolean): Promise<Response> {
  let r = await ask();
  for (let i = 1; refused(r) && i <= RETRIES; i++) {
    await new Promise((ok) => setTimeout(ok, RETRY_MS * i));
    r = await ask();
  }
  return r;
}
/**
 * Some 429 bursts outlast those retries (live, 2026-11-08): such a search is put aside and read on from the page it
 * stopped at once the other sources are read, at least this long after, and again while each round reads further: a
 * check on 2026-12-29 lost most of three searches after 2, 5 and 23 pages. No page read in a round is a real limit.
 */
const LINKEDIN_COOLDOWN_MS = 30_000;
const LINKEDIN_ROUNDS = 8;
/** Jobright recommendation pages of 20 (~240 kB each) read per cycle; the feed held 160 jobs (live, 2026-11-03). */
const JOBRIGHT_PAGES = 15;
/** Why a maybe is left out when the user skips them. */
export const UNCLEAR = "Unclear title (you chose to skip these)";
const NO_OWN = "No posting on the employer's own site";

export interface DiscoverDeps {
  yolo: Yolo;
  fetch: Fetcher;
  /** Renders a page in the hidden host and reads its links; absent while an application is running there. */
  scrape?: (url: string) => Promise<Link[] | null>;
  /** Of titles that match no search, the indexes of those that mean one in other words; null = it couldn't say. Throws out of AI usage. */
  titles?: (titles: string[]) => Promise<Set<number> | null>;
  /** Told whether Jobright's feed answered as signed out, each time it's read. */
  jobrightSignedOut?: (out: boolean) => unknown;
  /**
   * For when Cloudflare checks an Indeed search's fetch: the search in a visible tab, read once the user has cleared the
   * check there: what `indeedCardsInPage` read, or null if the user didn't. Absent = the fetch only.
   */
  indeedTab?: (url: string) => Promise<string | null>;
  /** Told whether Indeed answered as signed out, each time discovery asks (Indeed is skipped while it is). */
  indeedSignedOut?: (out: boolean) => unknown;
  /** Told whether Indeed's search showed a bot check instead of results, each time it's read. */
  indeedBlocked?: (blocked: boolean) => unknown;
  /** A mid-batch top-up, as the source check reports it. */
  topUp?: boolean;
  /** Whether the user cleared the found jobs since it started: it then lists and queues nothing. */
  cancelled?: () => boolean;
  now?: number;
}

/**
 * Already applied: always for YOLO's own attempts and jobs the user added by hand, and for the user's submissions
 * after a fill unless re-applying is allowed. A job YOLO skipped stands only for its own link: another link to the same
 * job may work (Contoso's dead one hid the good one), and what the user marked skipped stays skipped.
 */
export function applied(apps: Application[], p: Posting, reapplyManual: boolean): boolean {
  return apps.some((a) => {
    if (a.mode !== "yolo" && a.mode !== "added" && (a.status !== "submitted" || reapplyManual)) return false;
    const was = { ...a, key: recordKey(a) };
    if (a.status === "skipped" && !userSkipped(a)) return [p.key, p.listing].some((k) => !!k && sameKey(was.key, k));
    return samePosting(was, p) || (a.status === "submitted" && maybeSame(was, p));
  });
}

/**
 * The applications but those skipped for dates the user is free for by now, or for a requirement checked against
 * another Profile, other searches or settings (`asked`: today's, from `checkedNow`): YOLO may apply to them after all.
 */
export const standing = (apps: Application[], free: Free | null, asked: string[]) =>
  apps.filter(
    (a) =>
      a.status !== "skipped" ||
      !((a.term && (!free || verdict(a.term, free) !== "out")) || (a.unfit && !asked.includes(a.unfit))),
  );

/** A requeued job's `postedAt`: it runs next, whatever the order. */
export const RETRY = Number.MAX_SAFE_INTEGER;

/**
 * Whether a queued job may run: one not applied to, or a requeued copy (put back on purpose) unless its application
 * was submitted since it was queued. Contoso's copy, requeued while its run waited at a CAPTCHA, refilled the
 * form hours after that run's resume had submitted it.
 */
export function runnable(apps: Application[], i: QueueItem, reapplyManual: boolean): boolean {
  if (i.postedAt !== RETRY) return !applied(apps, i, reapplyManual);
  return !apps.some(
    (a) => a.status === "submitted" && a.at >= i.addedAt && samePosting({ ...a, key: recordKey(a) }, i),
  );
}
const groupOf = sourceGroup;

type Ranked = Pick<Listing, "source" | "postedAt"> & { addedAt?: number; maybe?: string };

/** Jobs in the order the user wants them applied to. Undated jobs count as posted when found. */
export function inQueueOrder<T extends Ranked>(items: T[], y: Yolo, now = Date.now()): T[] {
  const posted = (i: Ranked) => i.postedAt ?? now;
  const found = (i: Ranked) => i.addedAt ?? now;
  const rank = (i: Ranked) => {
    const r = y.sourceOrder.indexOf(groupOf(i.source));
    return r < 0 ? SOURCE_GROUPS.length : r;
  };
  const within: Record<QueueSort, (a: Ranked, b: Ranked) => number> = {
    newest: (a, b) => posted(b) - posted(a),
    oldest: (a, b) => posted(a) - posted(b),
    foundFirst: (a, b) => found(a) - found(b),
    foundLast: (a, b) => found(b) - found(a),
    random: () => 0,
  };
  // Jobs the user queued go first or last, earliest queued first, unless they follow the order like the rest.
  const pin = (i: Ranked) =>
    i.source !== "added" || y.addedPlacement === "order" ? 0 : y.addedPlacement === "front" ? -1 : 1;
  const out = items.slice();
  // Shuffled first, then a stable sort keeps the shuffle within each source.
  if (y.queueSort === "random")
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
  return out.sort(
    (a, b) =>
      +(b.postedAt === RETRY) - +(a.postedAt === RETRY) ||
      pin(a) - pin(b) ||
      (pin(a) ? found(a) - found(b) : 0) ||
      +!!a.maybe - +!!b.maybe ||
      (y.queueBySource ? rank(a) - rank(b) : 0) ||
      within[y.queueSort](a, b),
  );
}

/** Whether Indeed answers the user as signed out (its account page sends them to sign in); null = it couldn't be asked. */
export async function indeedSignedOutNow(fetch: Fetcher): Promise<boolean | null> {
  const r = await fetch(INDEED_ACCOUNT, { method: "HEAD", credentials: "include" }).catch(() => null);
  return r ? indeedSignedOut(r.url) : null;
}

/**
 * One Indeed search page (from 0), read as the signed-in user: fetched with their cookies, and when Cloudflare checks
 * the fetch, read in a tab once the user has cleared the check there. null = a bot check stood in both ways.
 */
export async function readIndeed(
  d: Pick<DiscoverDeps, "fetch" | "indeedTab">,
  q: string,
  loc: string,
  days: number,
  page = 0,
): Promise<Listing[] | null> {
  const url = indeedSearch(q, loc, days, page);
  const host = indeedHost(loc);
  const r = await d.fetch(url, { credentials: "include" });
  const list = r.ok ? parseIndeed(await r.text(), host) : null;
  if (list || !d.indeedTab) return list;
  const html = await d.indeedTab(url);
  return html === null ? null : (parseIndeed(html, host) ?? []);
}

const sourceName = (url: string) => {
  const m = /github(?:usercontent)?\.com\/([^/]+)\/([^/]+)/.exec(url);
  return m ? `${m[1]}/${m[2]}` : new URL(url).hostname;
};
/** A URL as the source check names it: never throws. */
const labelOf = (url: string, name: (u: string) => string) => {
  try {
    return name(url);
  } catch {
    return url;
  }
};
const sitePath = (url: string) => {
  const u = new URL(url);
  return (u.host + u.pathname).replace(/\/$/, "");
};
const pages = (n: number) => (n ? ` after ${n} page${n === 1 ? "" : "s"}` : "");

export async function discover(d: DiscoverDeps): Promise<number> {
  const { yolo: y } = d;
  const now = d.now ?? Date.now();
  const [s, running] = await Promise.all([
    store.getMany(["applications", "yoloQueue", "employerBoards", "profile", "yoloTitles", "yoloLeftOut"]),
    getRun(),
  ]);
  const free = whenFree(s.profile, y);
  const apps = standing(s.applications, free, checkedNow(s.profile, y));
  const sift = (l: Listing): Judged => {
    const j = judge(l, y, now);
    if (j.fit === "no") return j;
    const outside = titleOutside(l.title, l.location, free);
    if (outside) return { fit: "no", reason: outside.reason };
    return j.fit === "maybe" && y.unclearTitles === "skip" ? { fit: "no", reason: UNCLEAR } : j;
  };
  const found: Listing[] = [];
  const saved = await openSearches(y, now);
  const t = await startSourceCheck(y, !!d.topUp, now, d.cancelled);
  const safely = async (row: SourceRow, fn: () => Promise<Listing[]>) => {
    try {
      const list = await fn();
      t.read(row, list);
      found.push(...list);
    } catch (e) {
      console.warn("[AutoApply] YOLO source failed:", (e as Error)?.message);
      t.problem(row, plainError(e), "error");
    }
  };

  /** The boards' searches made, each with its row. */
  const made = new Map<Search, SourceRow>();
  /** A board's search, with what it found before: read only for what was posted since. */
  const open = (board: Board, label: string, url: string) => {
    const search = saved.open(board, label);
    const row = t.row(board, label, url);
    made.set(search, row);
    if (search.saved) {
      row.added = 0;
      t.read(row, search.saved);
      found.push(...search.saved);
    }
    return { row, search };
  };
  /** One page of it: the postings not saved before. */
  const add = (row: SourceRow, search: Search, list: Listing[]) => {
    const fresh = search.add(list);
    if (list.length) t.answered(row);
    if (row.added !== undefined) row.added += fresh.length;
    return fresh;
  };

  const readFeed = (url: string, parse: (body: string) => Listing[]) => {
    const row = t.row("feeds", labelOf(url, sourceName), url);
    return safely(row, async () => {
      // Whole each time: jobs left out of it once may fit by now, the searches or Applications having changed.
      const r = await d.fetch(feedFile(url));
      if (!r.ok) {
        t.problem(row, `The list answered HTTP ${r.status}: check the URL`, "error");
        return [];
      }
      const list = parse(await r.text());
      if (!list.length) t.problem(row, "No jobs read from it (not a listings.json or a job table?)", "warn");
      return list;
    });
  };
  for (const url of y.feeds) await readFeed(url, (body) => parseFeed(body, sourceName(url)));
  await t.done("feeds");
  if (y.jobright.length) {
    const row = t.row("jobright", "Your recommendations", JOBRIGHT_PAGE);
    await safely(row, async () => {
      const out: Listing[] = [];
      let page = 0;
      for (; page < JOBRIGHT_PAGES; page++) {
        // The user's cookies: the feed is theirs, filtered by their Jobright preferences.
        const r = await d.fetch(jobrightFeed(page), { credentials: "include" });
        if (page === 0) await d.jobrightSignedOut?.(r.status === 401);
        if (r.status === 401) t.problem(row, "Signed out: sign in to jobright.ai in this browser", "error");
        else if (!r.ok) t.problem(row, `Jobright answered HTTP ${r.status}${pages(page)}`, page ? "warn" : "error");
        const list = r.ok ? ((await r.json()) as { result?: { jobList?: [] } }).result?.jobList : undefined;
        if (!list?.length) {
          if (r.ok && !page) t.problem(row, "Jobright recommended no jobs: check your Jobright preferences", "warn");
          break;
        }
        const jobs = parseJobrightFeed(list);
        // Counted as found: the ones linking back to LinkedIn or Jobright are dropped here, not by the filters.
        row.found += list.length - jobs.length;
        t.drop("jobright", "No link to the employer's own site", list.length - jobs.length);
        out.push(...jobs);
      }
      if (page === JOBRIGHT_PAGES)
        t.problem(row, `Read the first ${JOBRIGHT_PAGES * 20} recommendations (the most per check)`, "info");
      return out;
    });
    await t.done("jobright");
  }

  await loadPlaces();
  // Every job not yet in Applications can be queued, once: the queue's, and the one being applied to right now.
  const queued = new Postings([...s.yoloQueue, ...(running?.mode === "apply" ? [running.item] : [])]);
  const posting = (l: Listing) => ({
    key: jobKey(l.url),
    alt: altKey(l.company, l.title),
    title: l.title,
    location: l.location,
  });
  const done = (p: Posting) => applied(apps, p, y.reapplyManual);
  /** Worth looking up on the employer's own board. */
  const fits = (l: Listing, p = posting(l)) => !queued.has(p) && sift(l).fit !== "no" && !done(p);
  const boards = new Map<string, Listing[] | null>();
  // LinkedIn shows logged-out visitors no way to the employer, so each fitting card is looked up on the employer's own
  // board while paging: about 3 in 4 have none (live, 2026-11-03).
  const linkedin = new Map<string, string | null>();
  let linkedinAt = 0;
  /** Searches a lasting 429 stopped, each read on from its page once the other sources are read. */
  const parked: (() => Promise<void>)[] = [];
  let parkedAt = 0;
  let lastRound = false;
  /** Finds each LinkedIn card that fits on its employer's board: companies side by side, one's jobs in turn, as they share its boards. */
  const lookUp = async (jobs: Listing[]) => {
    const look = jobs.filter((l) => !linkedin.has(jobKey(l.url)) && fits(l));
    await Promise.all(
      [...new Set(look.map((l) => normalize(l.company)))].map(async (company) => {
        for (const l of look.filter((x) => normalize(x.company) === company))
          linkedin.set(
            jobKey(l.url),
            await findOnEmployerBoard(d.fetch, l, s.employerBoards, boards, now).catch(() => null),
          );
      }),
    );
  };
  /** One LinkedIn search from `page` on, to its last page; `stuck`: the page it was put aside at. */
  const searchLinkedIn = async (
    q: string,
    loc: string,
    { row, search }: ReturnType<typeof open>,
    page = 0,
    read = 0,
    stuck = -1,
  ) => {
    for (; page < LINKEDIN_PAGES; page++) {
      const at = page;
      let more = false;
      await safely(row, async () => {
        const wait = linkedinAt + PAGE_GAP_MS - Date.now();
        if (linkedinAt && wait > 0) await new Promise((r) => setTimeout(r, wait));
        const ask = () => (
          (linkedinAt = Date.now()),
          d.fetch(linkedinSearch(q, loc, search.days, at * LINKEDIN_PAGE), { credentials: "omit" })
        );
        const r = await persist(ask, (r) => r.status === 429);
        if (r.status === 429 && at !== stuck && !lastRound) {
          parkedAt = Date.now();
          parked.push(() => searchLinkedIn(q, loc, { row, search }, at, read, at));
          return [];
        }
        if (!r.ok)
          t.problem(
            row,
            r.status === 429
              ? `Rate limited by LinkedIn (HTTP 429)${pages(read)}`
              : `LinkedIn refused the search (HTTP ${r.status})${pages(read)}`,
            read ? "warn" : "error",
          );
        const jobs = r.ok ? parseLinkedIn(await r.text()) : [];
        if (r.ok && !jobs.length && !at && search.whole) t.problem(row, "No results for this search", "info");
        if (r.ok) read++;
        await lookUp(jobs);
        // An empty page is the end of the results; a failed one means stop asking.
        more = jobs.length > 0;
        return add(row, search, jobs);
      });
      if (!more) break;
    }
  };
  /**
   * One Glassdoor, ZipRecruiter or Indeed search, page by page from 0, a second apart, to its last page or PAGES: `read`
   * gives a page's postings, or undefined once there are no more (the end, or a failure it reported). `seen` holds the
   * URLs of the pages before; a posting shown on two pages is read once.
   */
  const paged = async (
    { row, search }: ReturnType<typeof open>,
    read: (page: number, seen: ReadonlySet<string>) => Promise<Listing[] | undefined>,
  ) => {
    const seen = new Set<string>();
    for (let page = 0; page < PAGES; page++) {
      if (page) await new Promise((r) => setTimeout(r, PAGE_GAP_MS));
      let more = false;
      await safely(row, async () => {
        const list = await read(page, seen);
        more = !!list;
        return add(row, search, (list ?? []).filter((l) => !seen.has(l.url) && !!seen.add(l.url))); // prettier-ignore
      });
      if (!more) break;
    }
  };
  // Indeed is searched only as the signed-in user: signed out, it's skipped and the user told.
  let indeed = false;
  /** Indeed's search showed a bot check this cycle: the searches after it are skipped. */
  let indeedWall = false;
  if (y.boards.includes("indeed")) {
    const out = await indeedSignedOutNow(d.fetch);
    if (out !== null) await d.indeedSignedOut?.(out);
    indeed = out === false;
    if (!indeed)
      t.problem(
        t.row("indeed", "Sign-in check"),
        out ? "Signed out: sign in to indeed.com in this browser" : "Couldn't reach Indeed to check the sign-in",
        "error",
      );
  }
  for (const q of y.queries)
    for (const loc of y.locations.length ? y.locations : [""]) {
      const label = searchLabel(q, loc);
      if (y.boards.includes("linkedin"))
        await searchLinkedIn(q, loc, open("linkedin", label, linkedinPage(q, loc, y.postedWithinDays)));
      if (y.boards.includes("glassdoor")) {
        const at = open("glassdoor", label, glassdoorSearch(q, loc, y.postedWithinDays));
        const { row, search } = at;
        let cursor: string | undefined;
        await paged(at, async (page) => {
          if (page && !cursor) return undefined;
          const { url, init } = page
            ? glassdoorMore(q, loc, search.days, page + 1, cursor!)
            : { url: glassdoorSearch(q, loc, search.days), init: { credentials: "omit" } as const };
          const r = await d.fetch(url, init);
          if (!r.ok)
            t.problem(row, `Glassdoor refused the search (HTTP ${r.status})${pages(page)}`, page ? "warn" : "error");
          const { jobs, next } = r.ok ? parseGlassdoor(await r.text(), page + 1, now) : { jobs: [] };
          if (r.ok && !jobs.length && !page && search.whole)
            t.problem(row, "No results read from the page (none, or a bot check)", "warn");
          cursor = next;
          return jobs.length ? jobs : undefined;
        });
      }
      if (y.boards.includes("ziprecruiter")) {
        const at = open("ziprecruiter", label, zipRecruiterSearch(q, loc, y.postedWithinDays));
        const { row, search } = at;
        const challenged = (r: Response) => r.headers.get("cf-mitigated") === "challenge";
        await paged(at, async (page) => {
          // The user's cookies: ZipRecruiter answers a cookieless search 403 "cookies_required" (live, 2026-11-27).
          const ask = () => d.fetch(zipRecruiterSearch(q, loc, search.days, page), { credentials: "include" });
          const r = await persist(ask, challenged);
          if (challenged(r)) {
            t.problem(
              row,
              `A bot check (Cloudflare) stood in for the search${page ? ` on page ${page + 1}` : ""}. YOLO searches again next check`,
              "warn",
            );
            return undefined;
          }
          if (!r.ok)
            t.problem(row, `ZipRecruiter refused the search (HTTP ${r.status})${pages(page)}`, page ? "warn" : "error");
          const list = r.ok ? parseZipRecruiter(await r.text()) : [];
          if (r.ok && !list.length && !page && search.whole) t.problem(row, "No results read from the page", "info");
          // An empty page is past the last. Not "nothing new": its pages shuffle between asks (live, 2026-11-08).
          return list.length ? list : undefined;
        });
      }
      if (indeed) {
        const at = open("indeed", label, indeedSearch(q, loc, y.postedWithinDays));
        const { row, search } = at;
        await paged(at, async (page, seen) => {
          // Cloudflare guards Indeed's search; a blocked fetch opens the search in a visible tab.
          const list = await readIndeed(d, q, loc, search.days, page);
          if (!page || !list) await d.indeedBlocked?.(!list);
          // Blocked both ways: the searches after it would be too, each one a tab.
          if (!list) {
            indeed = false;
            indeedWall = true;
            t.problem(
              row,
              "A bot check (Cloudflare) stood in for the search and wasn't ticked in the tab YOLO opened. Tick it on indeed.com in this browser and YOLO reads Indeed next check",
              "error",
            );
            return undefined;
          }
          if (!list.length && !page && search.whole) t.problem(row, "No results read from the search", "info");
          // Nothing new (or nothing) ends the search: a page past the last has no new postings to read.
          return list.some((l) => !seen.has(l.url)) ? list : undefined;
        });
      } else if (indeedWall)
        t.problem(
          t.row("indeed", label, indeedSearch(q, loc, y.postedWithinDays)),
          "Skipped after the bot check",
          "info",
        );
    }
  for (const g of ["glassdoor", "ziprecruiter", "indeed"] as const) await t.done(g);

  for (const url of y.careerSites) {
    const row = t.row("careers", labelOf(url, sitePath), url);
    // Workday searches server-side; the other boards' APIs list every posting.
    const ats = boardOf(url)?.ats;
    const perQuery = ats ? ats === "workday" : /\{q\}/.test(url);
    for (const q of perQuery ? y.queries : [""]) {
      // Before each page: an application started since the check began holds the hidden page, and a scrape would
      // take it over.
      if (!ats && (!d.scrape || (await getRun()))) {
        t.problem(row, "Skipped: an application was using the hidden page; it's read next batch", "info");
        break;
      }
      await safely(row, () =>
        careerSite(d.fetch, d.scrape ?? (async () => []), url, q, (p) => t.problem(row, p, "error")),
      );
    }
  }
  await t.done("careers");
  for (let round = 1; parked.length; round++) {
    lastRound = round === LINKEDIN_ROUNDS;
    const wait = parkedAt + LINKEDIN_COOLDOWN_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    for (const resume of parked.splice(0)) await resume();
  }
  for (const [search, row] of made) search.close(search.answered && !/warn|error/.test(row.level));
  if (!d.cancelled?.()) await saved.save();
  // Saved cards, a page's worth at a time as those just read were.
  const cards = found.filter((l) => l.source === "linkedin" && !linkedin.has(jobKey(l.url)) && fits(l));
  while (cards.length) await lookUp(cards.splice(0, LINKEDIN_PAGE));
  await t.done("linkedin");

  // Merge provenance only: the representative listing, filtering and order stay unchanged.
  const origins = new Map<string, Set<SourceGroup>>();
  for (const l of [...s.yoloQueue, ...found]) {
    for (const k of [jobKey(l.url), altKey(l.company, l.title)]) {
      if (!k) continue;
      const groups = origins.get(k) ?? new Set<SourceGroup>();
      for (const g of l.sourceGroups?.length ? l.sourceGroups : [sourceGroup(l.source)]) groups.add(g);
      origins.set(k, groups);
    }
  }
  const groupsFor = (l: Listing) => [
    ...new Set([...(origins.get(jobKey(l.url)) ?? []), ...(origins.get(altKey(l.company, l.title)) ?? [])]),
  ];
  const items: QueueItem[] = [];
  const left = new Map<string, LeftOut>();
  const kept = new Postings();
  const leave = (l: Listing, reason: string, open = false) => {
    t.drop(l, reason);
    const p = posting(l);
    const { url, company, title, location, source, postedAt } = l;
    left.set(p.key, {
      key: p.key,
      alt: p.alt,
      url,
      company,
      title,
      location,
      source,
      postedAt,
      reason,
      ...(open ? { open } : {}),
    });
  };
  const queue = (l: Listing, p: Posting, own: string | null | undefined, maybe: string) => {
    // LinkedIn shows logged-out visitors no way to the employer. The other boards' listings are looked up there when
    // their turn comes (index.ts): hundreds at once would hold up the check.
    const url = own ?? l.url;
    const item = { ...p, key: jobKey(url), listing: p.key };
    if (own && (queued.has(item) || kept.has(item) || done(item)))
      return t.drop(l, "Employer's posting already queued or applied to");
    // A copy only once queued: one left out ("Easy Apply" on Indeed) doesn't hide the same job elsewhere.
    kept.add(item);
    left.delete(p.key);
    t.count(l, "queued");
    items.push({
      ...item,
      url,
      company: l.company,
      source: l.source,
      sourceGroups: groupsFor(l),
      postedAt: l.postedAt ?? now,
      ...(l.postedAt ? { postedKnown: true } : {}),
      addedAt: now,
      ...(maybe ? { maybe } : {}),
    });
  };
  /** Left out for their titles alone: the AI is asked whether they mean a search in other words. */
  const untitled: { l: Listing; p: Posting }[] = [];
  const taken = (l: Listing, p: Posting) => {
    const why = kept.has(p)
      ? "Found twice (on another source, or a copy)"
      : queued.has(p)
        ? "Already queued"
        : done(p)
          ? "Already applied"
          : "";
    if (why) t.drop(l, why);
    return !!why;
  };
  const seen = new Set<string>();
  const consider = async (l: Listing, p: Posting, { fit, reason }: Judged) => {
    if (fit === "no") return leave(l, reason, l.easyApply);
    t.count(l, "matched");
    let own: string | null | undefined;
    if (l.source === "linkedin") {
      own = linkedin.has(p.key)
        ? linkedin.get(p.key)
        : await findOnEmployerBoard(d.fetch, l, s.employerBoards, boards, now).catch(() => null);
      if (!own) return leave(l, NO_OWN, true);
    }
    queue(l, p, own, fit === "maybe" ? reason : "");
  };
  for (const l of found) {
    const p = posting(l);
    const copy = shownAs(l);
    if (seen.has(copy)) {
      t.drop(l, "Found twice (on another source, or a copy)");
      continue;
    }
    seen.add(copy);
    if (taken(l, p)) continue;
    t.count(l, "fresh");
    const judged = sift(l);
    // The AI only finds more unclear titles.
    if (judged.title && d.titles && y.unclearTitles !== "skip") untitled.push({ l, p });
    else await consider(l, p, judged);
  }
  // Each title once, until the searches change: the AI's answer isn't always the same, so a new one isn't sought.
  const searches = JSON.stringify(y.queries.map(normalize).sort());
  const means = new Map(Object.entries(s.yoloTitles?.searches === searches ? s.yoloTitles.means : {}));
  // Asked as written: "Intern/Co-op" is one word once normalized.
  const ask = [...new Map(untitled.map(({ l }) => [normalize(l.title), l.title]))].filter(([k]) => !means.has(k));
  /** Out of AI usage: thrown once what needs no AI is queued. */
  let limit: unknown;
  for (let i = 0; i < ask.length; i += TITLES) {
    const part = ask.slice(i, i + TITLES);
    const same = await d.titles!(part.map(([, title]) => title)).catch((e: unknown) => {
      limit = e;
      return null;
    });
    if (limit) break;
    // No answer now: asked again next check, and left out until then.
    if (same) part.forEach(([key], k) => means.set(key, same.has(k)));
  }
  for (const { l, p } of untitled) {
    if (taken(l, p)) continue;
    const outside = titleOutside(l.title, l.location, free);
    await consider(
      l,
      p,
      !means.get(normalize(l.title))
        ? { fit: "no", reason: "Title doesn't match a search" }
        : outside
          ? { fit: "no", reason: outside.reason }
          : { fit: "maybe", reason: "Title says a search in other words" },
    );
  }

  // Left out by the user's change of `unclearTitles` during this check (index.ts), which found them still queued.
  const had = new Set(s.yoloLeftOut.map((l) => l.key));
  for (const l of await store.get("yoloLeftOut")) if (!had.has(l.key) && !left.has(l.key)) left.set(l.key, l);
  await store.set({
    employerBoards: s.employerBoards,
    yoloTitles: { searches, means: Object.fromEntries([...means].slice(-MAX_TITLES)) },
    // Not one queued through another source after all.
    ...(d.cancelled?.() ? {} : { yoloLeftOut: [...left.values()].filter((l) => !kept.has(l)) }),
  });
  // Into the queue as it is now, not as read above: the pump may have started jobs from it meanwhile (written back,
  // they'd be applied to twice), and jobs may have been requeued or removed.
  let added = 0;
  await updateQueue((q) => {
    if (d.cancelled?.()) return q;
    const have = new Postings(q);
    const adding = items.filter((i) => !have.has(i));
    added = adding.length;
    return [
      ...q.map((l) => ({ ...l, sourceGroups: [...new Set([...groupsFor(l), ...(l.sourceGroups ?? [])])] })),
      ...adding,
    ];
  });
  await t.finish();
  if (limit) throw limit;
  return added;
}
