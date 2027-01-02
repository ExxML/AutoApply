// YOLO mode: finds new postings on a timer and applies to them end to end (src/background/yolo).
import { z } from "zod";

const b = (d: boolean) => z.boolean().catch(d);
const n = (d: number, min: number, max: number) => z.number().int().min(min).max(max).catch(d);
const strs = (d: string[] = []) => z.array(z.string()).catch(d);

/** Job boards searched with the user's queries. They only find jobs: applying happens on the employer's own site. */
export const BOARDS = ["linkedin", "indeed", "glassdoor", "ziprecruiter"] as const;
export type Board = (typeof BOARDS)[number];

/** Where a queued job was found, as the queue order ranks it. */
/** "added": a job the user queued by hand (its `source` too). */
export const SOURCE_GROUPS = ["careers", "feeds", ...BOARDS, "jobright", "added"] as const;
export type SourceGroup = (typeof SOURCE_GROUPS)[number];
/** How queued jobs are ordered (within a source, when sources are ranked). */
export const QUEUE_SORTS = ["newest", "oldest", "foundFirst", "foundLast", "random"] as const;
export type QueueSort = (typeof QUEUE_SORTS)[number];
/** Where jobs the user queues by hand go: "order" ranks them like any other (yolo/discover.ts inQueueOrder). */
export const ADDED_PLACEMENTS = ["front", "order", "end"] as const;
export type AddedPlacement = (typeof ADDED_PLACEMENTS)[number];

/** The highest "Applications per batch" allowed: applications attempted, not counting skipped jobs. */
export const MAX_BATCH_APPLICATIONS = 500;

/** What YOLO does with a job whose dates only partly fit the user's availability (yolo/term.ts). */
export const PARTIAL_AVAILABILITY = ["apply", "start", "skip"] as const;

/** What YOLO does with a job whose title may not match a search (`QueueItem.maybe`); "only": applies if its posting does. */
export const UNCLEAR_TITLES = ["apply", "only", "skip"] as const;

export const REAL_INPUT = ["off", "clicks", "typing", "both"] as const;

const reviewBase = z.object({
  mode: z.enum(["off", "all", "matching"]).catch("off"),
  sources: z.array(z.enum(SOURCE_GROUPS)).catch([]),
  fortune: z.enum(["off", "500", "1000"]).catch("off"),
  companies: strs(),
  guessedAnswers: b(false),
  maxPending: n(10, 1, 50),
});
export const SubmissionReviewSchema = reviewBase.catch(() => reviewBase.parse({}));
export type SubmissionReview = z.infer<typeof SubmissionReviewSchema>;

/** Legacy source labels include the ATS used to read a company career site. */
export function sourceGroup(source: string): SourceGroup {
  if ((SOURCE_GROUPS as readonly string[]).includes(source)) return source as SourceGroup;
  return ["greenhouse", "lever", "ashby", "smartrecruiters", "workday"].includes(source) ? "careers" : "feeds";
}

export const SOURCE_NAMES: Record<SourceGroup, string> = {
  careers: "Company career sites",
  feeds: "GitHub job lists",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  glassdoor: "Glassdoor",
  ziprecruiter: "ZipRecruiter",
  jobright: "Jobright",
  added: "Queued by you",
};

/** A stored `source` as shown. A job read from a company's board carries its ATS; other labels are already names. */
export const sourceName = (source: string): string =>
  (
    ({
      ...SOURCE_NAMES,
      greenhouse: "Greenhouse",
      lever: "Lever",
      ashby: "Ashby",
      smartrecruiters: "SmartRecruiters",
      workday: "Workday",
      manual: "Filled by you",
    }) as Record<string, string>
  )[source] ?? source;

export function hasReviewRules(r: SubmissionReview): boolean {
  return r.sources.length > 0 || r.fortune !== "off" || r.companies.some((c) => c.trim()) || r.guessedAnswers;
}

export const AI_PLEDGES = ["accept", "ask"] as const;

const base = z.object({
  enabled: b(false),
  /** Minutes between batches: each finds new jobs, then attempts up to `batchSize` of the queue. */
  intervalMin: n(60, 5, 1440),
  /** Applications attempted per batch, submitted or not; skipped jobs don't count. 0 finds jobs without applying. */
  batchSize: n(5, 0, MAX_BATCH_APPLICATIONS),
  queries: strs(),
  locations: strs(),
  remoteOk: b(true),
  postedWithinDays: n(14, 1, 90),
  excludeTitleWords: strs(),
  skipCompanies: strs(),
  /** Skips jobs whose title or description gives dates outside the Profile's availability. */
  skipOutsideAvailability: b(true),
  partialAvailability: z.enum(PARTIAL_AVAILABILITY).catch("apply"),
  /** Asks the AI whether titles that match no search mean one in other words (yolo/discover.ts). It rejects none. */
  aiRelevanceCheck: b(true),
  unclearTitles: z.enum(UNCLEAR_TITLES).catch("only"),
  /** Skips an opened posting that states a requirement the Profile doesn't meet (yolo/eligible.ts). */
  skipIneligible: b(true),
  boards: z.array(z.enum(BOARDS)).catch(["linkedin", "indeed", "glassdoor", "ziprecruiter"]),
  feeds: strs(),
  /** Non-empty = read the signed-in user's Jobright recommendations. Its values are unused (once Jobright's GitHub lists). */
  jobright: strs(),
  careerSites: strs(),
  queueSort: z.enum(QUEUE_SORTS).catch("newest"),
  /** Ranks jobs by `sourceOrder` before `queueSort`. */
  queueBySource: b(false),
  addedPlacement: z.enum(ADDED_PLACEMENTS).catch("front"),
  // Groups added since the order was saved go last, so they can be moved.
  sourceOrder: z
    .array(z.enum(SOURCE_GROUPS))
    .catch([...SOURCE_GROUPS])
    .transform((o) => [...o, ...SOURCE_GROUPS.filter((g) => !o.includes(g))]),
  email: z.string().catch(""),
  gmailClientId: z.string().catch(""),
  /** The OAuth client's secret: Google's token endpoint asks a Web application client for it (yolo/gmail.ts). */
  gmailClientSecret: z.string().catch(""),
  /** Types one-time codes sites email to the YOLO address. */
  emailCodes: b(true),
  /** Opens a verification link a site emails, only when the application can't go on without it. */
  verifyLinks: b(true),
  reapplyManual: b(false),
  warnOnYoloApplied: b(true),
  tabFallback: b(true),
  /**
   * On pages a bot check grades, in a tab: which of the run's input goes through Chrome's debugger as a person's
   * (trusted) events; any failure falls back to script input.
   */
  realInput: z.enum(REAL_INPUT).catch("off"),
  /** Required cover-letter uploads always get one written; this extends it to optional ones. */
  optionalCoverLetters: b(false),
  /** Résumé upload fields: the best-fitting résumé variant, or the LaTeX résumé tailored by the AI. Never left blank. */
  resumeUpload: z.enum(["variants", "tailor"]).catch("variants"),
  /** Check filled pages against the profile and correct missed or wrong answers. */
  reviewFills: b(true),
  /** Use AI to find the next step when the usual navigation gets stuck. */
  aiNavigation: b(true),
  /**
   * "Follow instructions in the job posting": what it asks every applicant for goes in the answers; what can't blocks
   * the application.
   */
  postingRequests: b(true),
  /** Promises that no AI helped with the application, and questions whether any did (shared/aiPledge.ts). */
  aiPledges: z.enum(AI_PLEDGES).catch("accept"),
  /** Human review before the final application submission, independently of AI form review. */
  submissionReview: SubmissionReviewSchema,
});
export const YoloSchema = base.catch(() => base.parse({}));
export type Yolo = z.infer<typeof YoloSchema>;
export const defaultYolo = (): Yolo => YoloSchema.parse({});

/** Split legacy review preferences without changing which AI features are enabled. */
export const migrateYoloReview = (value: unknown, reviewFills: boolean): Yolo => {
  const previous = { reviewFills, ...(value && typeof value === "object" ? value : {}) };
  return YoloSchema.parse({ aiNavigation: previous.reviewFills, ...previous });
};

/** A posting found by a source. */
export interface Listing {
  url: string;
  company: string;
  title: string;
  location: string;
  postedAt?: number;
  source: string;
  sourceGroups?: SourceGroup[];
  /** Applied to on the board itself (LinkedIn Easy Apply, Indeed Apply): not supported yet, so never queued. */
  easyApply?: boolean;
}

/** What a job-board search found (yolo/searches.ts): its postings of `from` to `until`, and any seen by a check cut short. */
export const SavedSearchSchema = z.object({
  from: z.number(),
  /** When it was last read to its end: 0 for never. */
  until: z.number(),
  jobs: z.array(
    z.object({
      url: z.string(),
      company: z.string(),
      title: z.string(),
      location: z.string(),
      postedAt: z.number().optional(),
      foundAt: z.number(),
      source: z.string(),
      easyApply: z.boolean().optional(),
    }),
  ),
});

export const QueueItemSchema = z.object({
  key: z.string(),
  alt: z.string().catch(""),
  /** The posting's key as found: a board listing's, when `url` is the employer's own posting. */
  listing: z.string().catch(""),
  url: z.string(),
  company: z.string().catch(""),
  title: z.string().catch(""),
  location: z.string().catch(""),
  source: z.string().catch(""),
  sourceGroups: z.array(z.enum(SOURCE_GROUPS)).optional().catch(undefined),
  postedAt: z.number().catch(0),
  addedAt: z.number().catch(0),
  /** Times the job was restarted after the computer slept or the browser restarted mid-application. */
  retries: z.number().optional().catch(undefined),
  /** In-flight only: past Submit, so a browser restart records it rather than applying again. */
  submitted: z.boolean().optional().catch(undefined),
  /** The user's own tab it is applied in (popup "YOLO apply to job tabs"), never closed for it. */
  tabId: z.number().optional().catch(undefined),
  /** Its company is a guess from the job tab's address: the application's own pages decide it instead. */
  companyGuessed: z.boolean().optional().catch(undefined),
  /** The site account it was put back to wait for (background/yolo/accounts.ts). */
  account: z.string().optional().catch(undefined),
  /** `postedAt` is the posting's own date, not when it was found. */
  postedKnown: z.boolean().optional().catch(undefined),
  /** Applied to whatever its posting says: the user said so, or it was already checked. */
  anyTerm: z.boolean().optional().catch(undefined),
  /** Why its title may not fit: applied to after the clear fits, its posting checked for the role (yolo/eligible.ts). */
  maybe: z.string().optional().catch(undefined),
  /** The user added a job already queued as a maybe: `unclearTitles` doesn't skip it. */
  wanted: z.boolean().optional().catch(undefined),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

/** Notes no longer made, dropped from the applications and exports that still hold them. */
const RE_OLD_NOTE = /^(Résumé tailored|Review corrected|Review found fields the scan missed): /;

export const ApplicationSchema = QueueItemSchema.omit({
  listing: true,
  postedAt: true,
  addedAt: true,
  retries: true,
  submitted: true,
  tabId: true,
  companyGuessed: true,
  account: true,
  postedKnown: true,
  anyTerm: true,
  maybe: true,
  wanted: true,
}).extend({
  /** Skipped for its dates: the terms it offers (yolo/term.ts), to apply after all once the user is free for one. */
  term: z
    .array(z.array(z.object({ from: z.number(), to: z.number(), start: z.number(), end: z.number() })))
    .optional()
    .catch(undefined),
  /**
   * Skipped for what its posting asks of applicants, or for its role: the Profile, searches and settings it was checked
   * against (`checkedFor` in yolo/eligible.ts), to check it again once they change.
   */
  unfit: z.preprocess((v) => (v === true ? "?" : v), z.string().optional()).catch(undefined),
  /** The confirmation page a submission ended on. */
  doneUrl: z.string().catch(""),
  /** "manual": submitted by the user after an AutoApply fill. "added": entered by hand on the Applications page. */
  mode: z.enum(["yolo", "manual", "added"]).catch("yolo"),
  /** "needs": what "blocked" was saved as before its rename, in storage and old exports. */
  status: z.preprocess(
    (s) => (s === "needs" ? "blocked" : s),
    z.enum(["submitted", "blocked", "failed", "skipped", "review"]).catch("failed"),
  ),
  review: z
    .object({
      reasons: strs(),
      /** First successful preparation: remains unchanged after refill or manual submission. */
      preparedAt: z.number().catch(0),
    })
    .optional()
    .catch(undefined),
  submittedBy: z.enum(["user", "auto"]).optional().catch(undefined),
  reason: z.string().catch(""),
  /** Answers YOLO made up where the profile had none, for the user to review. */
  guesses: z.array(z.object({ q: z.string(), a: z.string() })).catch([]),
  /** Why the résumé was uploaded untailored. */
  notes: z
    .array(z.string())
    .catch([])
    .transform((notes) => notes.filter((x) => !RE_OLD_NOTE.test(x)))
    .optional(),
  at: z.number().catch(0),
});
export type Application = z.infer<typeof ApplicationSchema>;
export type Guess = Application["guesses"][number];

/** One finished YOLO run (background/yolo/attempts.ts): kept for debugging, never shown. */
export const AttemptSchema = z.object({
  key: z.string().catch(""),
  company: z.string().catch(""),
  title: z.string().catch(""),
  /** The host of the last page it read. */
  site: z.string().catch(""),
  at: z.number().catch(0),
  /** The first run of its job, as far as the log goes back. */
  first: b(false),
  status: ApplicationSchema.shape.status,
  reason: z.string().catch(""),
  /** The signature of every step (yolo/classify.ts). */
  steps: strs(),
  /** What the last page said, when it failed or was blocked. */
  page: z.string().catch(""),
});

/** The unfinished outcomes counted as pending on the Applications page. */
export const isPendingApplication = (a: Application) => a.status === "blocked" || a.status === "review";

/** The outcomes the Applications page can forget all of at once. */
export const FORGETTABLE = ["failed", "blocked", "skipped"] as const satisfies readonly Application["status"][];

/** The outcomes the Applications page can resume all of at once. */
export const RESUMABLE = ["blocked", "review", "failed"] as const satisfies readonly Application["status"][];
export const isResumable = (a: Application) => (RESUMABLE as readonly string[]).includes(a.status);
/** Filled and left for the user to check and submit. */
export const awaitsReview = (a: Application) => !!a.review && isResumable(a);

/** How a source fared in a check, worst last. */
export const SOURCE_LEVELS = ["ok", "info", "warn", "error"] as const;
export type SourceLevel = (typeof SOURCE_LEVELS)[number];
const level = z.enum(SOURCE_LEVELS).catch("ok");
const SourceRowSchema = z.object({
  /** One feed, career site, or "query · location" search. */
  label: z.string().catch(""),
  /** The page the user entered, for a career site, or the search or feed page, for a job board; the label links to it. */
  url: z.string().catch(""),
  found: z.number().catch(0),
  /** Of `found`, those new since the last check, for a job board's search read before (yolo/searches.ts). */
  added: z.number().optional().catch(undefined),
  problem: z.string().catch(""),
  level,
});
const SourceGroupCheckSchema = z.object({
  group: z.enum(SOURCE_GROUPS),
  /** Read; the counts past `found` are filled in when the check finishes. */
  done: b(false),
  found: z.number().catch(0),
  /** Passed the user's filters. */
  matched: z.number().catch(0),
  /** Of those, not already queued or judged not a fit by the AI. */
  fresh: z.number().catch(0),
  queued: z.number().catch(0),
  /** Why found postings weren't queued → how many. */
  drops: z.record(z.string(), z.number()).catch({}),
  rows: z.array(SourceRowSchema).catch([]),
  problem: z.string().catch(""),
  level,
});
/** The latest discovery's report, per enabled source: what each read and why it queued what it did. */
export const SourceCheckSchema = z.object({
  at: z.number().catch(0),
  /** A mid-batch top-up rather than a batch's start. */
  topUp: b(false),
  /** 0 while sources are being read. */
  doneAt: z.number().catch(0),
  /** Why discovery stopped early, if it did. */
  error: z.string().catch(""),
  groups: z.array(SourceGroupCheckSchema).catch([]),
});
export type SourceCheck = z.infer<typeof SourceCheckSchema>;
/** A posting the latest discovery found and didn't queue, for the user to queue anyway. */
export const LeftOutSchema = z.object({
  key: z.string(),
  alt: z.string().catch(""),
  url: z.string(),
  company: z.string().catch(""),
  title: z.string().catch(""),
  location: z.string().catch(""),
  source: z.string().catch(""),
  postedAt: z.number().optional().catch(undefined),
  reason: z.string().catch(""),
  /** YOLO has no way to apply to it: the user can only open it. */
  open: z.boolean().optional().catch(undefined),
});
export type LeftOut = z.infer<typeof LeftOutSchema>;
export type SourceGroupCheck = SourceCheck["groups"][number];
export type SourceRow = SourceGroupCheck["rows"][number];

export const VaultEntrySchema = z.object({
  email: z.string(),
  iv: z.string(),
  ct: z.string(),
  createdAt: z.number().catch(0),
  /** The company it was made for, as its job's source or the user named it: shown only. */
  company: z.string().optional().catch(undefined),
});

/** How a site account is listed: its company, and the site with what tells apart the companies on it. */
export function accountLabel(site: string, company = ""): { name: string; detail: string } {
  if (site === "dfid.dayforcehcm.com") return { name: "Dayforce (all employers)", detail: site };
  const [, where, slug] = /^(workday|sf:.+):(.+)$/.exec(site) ?? /^([^|]+)\|(.+)$/.exec(site) ?? [];
  // The site alone can stand for several companies.
  if (!slug) return { name: site.replace(/^sf:|:$/g, ""), detail: "" };
  const host = where === "workday" ? "Workday" : where.replace(/^sf:/, "");
  const name = company || slug;
  return { name, detail: name === slug || site.includes("|") ? host : `${host} · ${slug}` };
}

/** What is known against a site account (background/yolo/accounts.ts), by its vault key. */
export const AccountStateSchema = z.object({
  /** The site refused the password held. */
  refused: z.boolean().optional().catch(undefined),
  /** It said the address has an account, turning down a sign-up: a password reset, never another sign-up. */
  exists: z.boolean().optional().catch(undefined),
  /** When a password reset was last asked for, until its new password signs in. */
  resetAt: z.number().catch(0),
  /** The job that asked, which may ask again when it is started over (in a tab, after a sleep). */
  resetFor: z.string().catch(""),
  /** Left alone until then, and why. */
  until: z.number().catch(0),
  why: z.string().catch(""),
  locked: z.boolean().optional().catch(undefined),
});
export type AccountState = z.infer<typeof AccountStateSchema>;

/** A site account in an export: its password readable, as the key that encrypts the vault never leaves its browser. */
export const AccountBackupSchema = z.object({
  /** Absent for a site only something is known about (it said the address has an account). */
  login: z
    .object({
      email: z.string(),
      password: z.string(),
      createdAt: z.number().catch(0),
      company: z.string().optional().catch(undefined),
    })
    .optional(),
  state: AccountStateSchema.optional(),
});
export type AccountBackup = z.infer<typeof AccountBackupSchema>;

export const YoloStateSchema = z.object({
  reviewUpdatedAt: z.number().catch(0),
  lastCheckAt: z.number().catch(0),
  /** When the current batch started. */
  batchAt: z.number().catch(0),
  /** The applications it has attempted, by key ("" once the user forgets one): at most `batchSize`. */
  batchJobs: strs(),
  /** This batch uses the existing queue, without discovery or automatic top-ups. */
  queueOnlyBatch: b(false),
  /** Apply queued jobs turned YOLO on just for this batch: off again once it's done, and no other batch until then. */
  offAfterBatch: b(false),
  pausedUntil: z.number().catch(0),
  pauseReason: z.string().catch(""),
  gmailNeedsAuth: b(false),
  /** Gmail last answered as signed in (Connect, or the options page's silent check). */
  gmailConnected: b(false),
  /** Jobright's feed last answered 401: the user isn't signed in to jobright.ai in this browser. */
  jobrightSignedOut: b(false),
  /** Indeed's account page last sent the user to sign in: they aren't signed in to indeed.com in this browser. */
  indeedSignedOut: b(false),
  /** Indeed's search last showed a bot check (Cloudflare) instead of results. */
  indeedBlocked: b(false),
});
export type YoloState = z.infer<typeof YoloStateSchema>;

/** A job-tabs read, kept in the background so a popup closed mid-read shows it when reopened. */
export type TabsRead =
  { added: number; others: number; skipped: { label: string; reason: string }[] } | { error: string };

export interface YoloStatus {
  enabled: boolean;
  /** Search queries set: YOLO has something to look for. */
  searches: number;
  /** Of the current batch, or the last one while waiting: attempted, and of those submitted and ready to review. */
  attemptedBatch: number;
  submittedBatch: number;
  reviewBatch: number;
  batchSize: number;
  queued: number;
  /** Job tabs (popup "YOLO apply to job tabs") not started yet, and whether one is being applied to now. */
  tabJobs?: number;
  tabRun?: boolean;
  /** The application running is one the user resumed: outside the batch, as a job tab is. */
  resumedRun?: boolean;
  /** The popup's "YOLO apply to job tabs" is reading a window's tabs, and the latest read's outcome. */
  tabsReading?: boolean;
  tabsRead?: TabsRead | null;
  queueOnlyBatch?: boolean;
  blocked: number;
  pendingReviews?: number;
  nextCheckAt: number | null;
  running: string | null;
  /** What YOLO is doing: a batch in progress ("finding", "applying"), waiting for the next one, or held up. */
  phase: "finding" | "applying" | "paused" | "waiting";
  /** What to tell the user, which may be a notice that stops nothing (Gmail), over `pauseReason`. */
  paused: string;
  pauseReason: string;
  /** Sources YOLO is on for but can't read right now, for the user to tend to (empty while YOLO is off). */
  warnings: string[];
  /** Sources that had problems in the latest finished source check (0 while YOLO is off). */
  sourceProblems?: number;
}
