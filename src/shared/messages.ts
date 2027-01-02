import type { ReviewField, ReviewResult } from "./review";
import type { NavReply } from "../background/gemini/schemas";
import type { PostingRequest } from "./postingRequests";
import type {
  ApiError,
  Choice,
  ChooseItem,
  Decision,
  DocumentMeta,
  EssayItem,
  FieldDescriptor,
  FrameStatus,
  JobBrief,
  JobContext,
  KeyState,
  LearnedAnswerInput,
  Pay,
  Profile,
  RuntimeConfig,
  Settings,
} from "./types";
import type { AccountBackup, FORGETTABLE, Guess, REAL_INPUT, RESUMABLE, YoloStatus } from "./yolo";

/** What a YOLO driver reads off its page; the background decides what kind of step that is (yolo/classify.ts). */
export interface PageFacts {
  /** Visible text, its start. */
  text: string;
  title: string;
  path: string;
  headings: string;
  /** Visible error and alert messages. */
  alerts: string;
  /** What a dialog over the page says, when it asks for a box or two of its own or an emailed code. */
  dialog?: string;
  /** Fields the fill scan sees. */
  fields: number;
  passwords: number;
  codeInput: boolean;
  /** A visible CAPTCHA challenge. */
  captcha: boolean;
  /**
   * A bot check grades what the page submits: an invisible score check (reCAPTCHA, hCaptcha, Turnstile) is loaded, or a
   * bot-detection service (Akamai, HUMAN, DataDome, Imperva, Kasada) set its cookie.
   */
  scored: boolean;
  /** An ATS form in an iframe the run could load on its own. */
  embedded: boolean;
  apply: boolean;
  /** Whether the Apply candidate navigates, starts an application, or submits an existing form. */
  applyKind: "none" | "link" | "entry" | "submit";
  /** The Apply candidate belongs to a native form. */
  applyInForm: boolean;
  /** Required fields the scanner sees, distinct from job-page search/newsletter chrome. */
  requiredFields: number;
  /** A Next / Continue / Submit control. */
  onward: boolean;
  /** A button worded as sending the application ("Submit application"), not one an answered page may keep ("Apply"). */
  submits?: boolean;
}

/** A pointer moved to (or clicked at) a point, or text typed into the focused box. */
export type RealOp = { kind: "move" | "click"; x: number; y: number } | { kind: "type"; text: string };

export type StepKind =
  | "captcha"
  | "success"
  | "blocked"
  | "closed"
  /** The site's bot score turned the submission down and left no form: loading the page again retries it. */
  | "flagged"
  | "verify"
  | "reset"
  | "signup"
  | "signin"
  | "embedded"
  | "form"
  | "job"
  | "unknown";

/**
 * How a YOLO run ended in its frame. "blocked": left for the user to finish. "hostBlocked": the page refused to work
 * hidden, so the tab host may retry it.
 */
export type YoloResult =
  | { status: "submitted"; doneUrl: string; guesses?: Guess[] }
  /** `retryAt`: the AI's quota or usage limit ran out; the job goes back in the queue until then. */
  | { status: "blocked" | "failed" | "skipped" | "hostBlocked"; reason: string; guesses?: Guess[]; retryAt?: number }
  /** `walled`: the page was a bot check (Cloudflare's "Just a moment…"), not the one asked for. */
  | { status: "scraped"; links: { href: string; text: string }[]; walled?: boolean };

/** Typed message protocol (§17). `C` = content script, `B` = background, `O` = options page. */
export type Message =
  // C → B
  | { type: "GET_RUNTIME_CONFIG"; yolo?: boolean }
  | { type: "GET_DOCUMENT"; id: string }
  | { type: "GET_DOC_JOB"; id: string }
  /** `passive`: read outside a fill (the user pressing a posting's Apply), so dropped on a site the user excluded. */
  | { type: "SET_JOB_CONTEXT"; ctx: JobContext; passive?: boolean }
  /** A job page opened in a new tab: keep the posting of the tab that opened it, while that tab still shows it. */
  | { type: "BORROW_POSTING" }
  /** Which résumé variant to upload for the tab's job. */
  | { type: "PICK_RESUME" }
  /** `passive`: read on page load, outside a fill. */
  | { type: "SET_JOB_PAY"; pays: Pay[]; passive?: boolean }
  /** `uploads`: labels of the page's upload boxes, for questions about attached documents. */
  /** `instruction`: what the user typed for the one field they asked to fill (Fill this field). */
  | {
      type: "MAP_FIELDS";
      fields: FieldDescriptor[];
      host: string;
      groupId: string;
      yolo?: boolean;
      uploads?: string[];
      instruction?: string;
      /** A fill of the page: what the posting asks applicants for counts too. */
      requests?: boolean;
      /** The AI review reads the page after this fill, and checks the answers: they aren't audited as well. */
      reviewed?: boolean;
    }
  /** The audit of `unchecked` answers after all, their review having failed: the ids the candidate's data doesn't support. */
  | { type: "AUDIT_ANSWERS"; fields: FieldDescriptor[]; decisions: Decision[]; groupId: string; yolo?: boolean }
  /** The user submitted a form we filled; `doneUrl` once its confirmation shows. */
  | {
      type: "APPLY_ATTEMPT";
      job: { url: string; company: string; title: string };
      doneUrl?: string;
      /** The submitting frame's answers and uploaded document ids, kept with the application (savedStore.ts). */
      answers?: Record<string, Guess>;
      uploads?: string[];
    }
  /** After a manual fill: the frame's answers and uploaded document ids, until the user submits (APPLY_ATTEMPT). */
  | { type: "FILL_ANSWERS"; answers: Record<string, Guess>; uploads: string[] }
  // YOLO driver C → B
  | { type: "YOLO_HELLO"; url: string }
  /** `guesses`: this page's made-up answers so far; the run keeps every page's. */
  | { type: "YOLO_STEP"; facts: PageFacts; url: string; guesses: Guess[] }
  | { type: "YOLO_RESULT"; result: YoloResult; runId?: string }
  /**
   * After a fill, before the page moves on: its made-up answers, and each field on the page and its answer, keyed by
   * document and field.
   */
  | { type: "YOLO_ANSWERS"; answers: Record<string, Guess>; guesses: Guess[]; hasGuessedAnswers?: boolean }
  | { type: "YOLO_SENDING"; url: string }
  | { type: "YOLO_BEFORE_SUBMIT"; runId: string; ambiguous?: boolean; hasGuessedAnswers: boolean; guesses: Guess[] }
  | { type: "YOLO_REVIEW_CONTEXT"; key: string; ready: boolean }
  | { type: "YOLO_REVIEW_PING"; key: string }
  | { type: "YOLO_REVIEW_LIST" }
  | { type: "YOLO_REVIEW_OPEN"; key: string }
  | { type: "YOLO_REVIEW_REFILL"; key: string }
  | { type: "YOLO_REVIEW_DISMISS"; key: string }
  | { type: "YOLO_REVIEW_MARK_SUBMITTED"; key: string }
  | { type: "YOLO_CREDENTIAL"; site: string; create: boolean }
  /** Its site refused the password held ("refused"), turned a sign-up down for an address that has an account
   * ("taken"), or is about to be asked for a password reset ("reset"): `held` when it may not be. */
  | { type: "YOLO_ACCOUNT"; site: string; event: "refused" | "taken" | "reset" }
  | { type: "YOLO_WAIT_EMAIL"; since: number; want: "link" | "code" }
  /** A tab's run met a CAPTCHA that didn't pass by itself: its tab is parked for the user (parked.ts). */
  | { type: "YOLO_CAPTCHA" }
  /** Take the user to this frame's CAPTCHA (background/takeover.ts), and return them once it is solved or left. */
  /** `last`: a second try, which goes ahead even if its checkbox never shows as drawn. */
  | { type: "CAPTCHA_TAKEOVER"; last?: boolean }
  | { type: "CAPTCHA_DONE" }
  /** Whether the sender's tab holds a Cloudflare check that shows nothing (content/yolo/takeover.ts, reviveCheck). */
  | { type: "CAPTCHA_LOOK" }
  /** A page loaded in a tab a resumed run left waiting for the user (parked.ts): whether it still waits, and for what. */
  | { type: "YOLO_WAITING_CHECK" }
  /** The user pressed Continue YOLO in a waiting tab. */
  | { type: "YOLO_CONTINUE" }
  | { type: "COVER_LETTER_PDF"; question: string }
  /** The résumé to upload for the tab's job in AI tailor mode: tailored, else the untailored fallback. */
  /** fresh: the user asked again, so a failure kept for this job is retried. */
  | { type: "TAILOR_RESUME"; groupId: string; fresh?: boolean }
  /** Real (trusted) input through Chrome's debugger, in CSS pixels of the tab's viewport (background/yolo/realInput.ts). */
  | { type: "REAL_INPUT"; op: RealOp }
  /** Where the frame's CAPTCHA is, scrolled into view. `shown`: its tab is in front by now. */
  | { type: "CAPTCHA_POINT"; shown: boolean }
  /** To every frame: only a CAPTCHA's own, its checkbox drawn, answers. */
  | { type: "CAPTCHA_DRAWN" }
  /** To every frame: only Cloudflare's own, showing nothing, answers. */
  | { type: "CAPTCHA_BLANK" }
  /** To the top frame: where its frame at `url` starts in it. */
  | { type: "FRAME_ORIGIN"; url: string }
  /** To a page that may be a bot check: take the user to it if it doesn't pass by itself. */
  | { type: "CAPTCHA_ASK" }
  // B → C (a YOLO run in a tab), B → offscreen host
  | { type: "YOLO_ATTACH" }
  /** The resumed run got stuck here: the tab waits for the user to finish the step and press Continue YOLO. */
  | { type: "YOLO_WAITING"; text: string }
  | { type: "YOLO_HOST_NAVIGATE"; url: string }
  /** YOLO is done with its frame while a compile keeps the document open. */
  | { type: "YOLO_HOST_CLEAR" }
  | { type: "LATEX_COMPILE"; tex: string; timeoutMs: number }
  // popup / O → B
  | { type: "YOLO_STATUS" }
  | { type: "YOLO_SET"; enabled: boolean }
  | { type: "YOLO_CHECK_NOW" }
  | { type: "YOLO_FORCE_BATCH" }
  | { type: "YOLO_APPLY_QUEUED" }
  /** Applies to the jobs open in a window's tabs, each in its own tab (popup). */
  | { type: "YOLO_APPLY_TABS"; windowId: number }
  /** The job tabs not started yet are left alone; the one being filled finishes, or with `now` stops at once. */
  | { type: "YOLO_TABS_STOP"; now?: boolean }
  | { type: "YOLO_RESUME"; key: string }
  | { type: "YOLO_RESUME_PENDING"; status: (typeof RESUMABLE)[number] }
  /** Stops resume all: `now` also ends the application it is running. */
  | { type: "YOLO_RESUME_STOP"; now?: boolean }
  | { type: "YOLO_MARK_SUBMITTED"; key: string }
  | { type: "YOLO_MARK_SKIPPED"; key: string }
  | { type: "YOLO_TERM" }
  | { type: "YOLO_APPLY_ANYWAY"; key: string }
  /** A job the user applied to outside AutoApply, entered on the Applications page. */
  /** Queues a job the latest source check left out (`yoloLeftOut`), whatever its posting says. */
  | { type: "YOLO_QUEUE_LEFT"; key: string }
  | { type: "YOLO_ADD_APPLICATION"; job: { url: string; company: string; title: string } }
  /** Jobs the user queues by hand, from Applications > Queued jobs; `postedAt` as the posting's page gives it. */
  | { type: "YOLO_QUEUE_ADD"; jobs: { url: string; company: string; title: string; postedAt?: number }[] }
  | { type: "YOLO_FORGET"; key: string }
  /** Every application with this outcome, including those the page's filters hide. */
  | { type: "YOLO_FORGET_ALL"; status: (typeof FORGETTABLE)[number] }
  /**
   * Deletes these applications, whatever their status, with their saved answers and files. `clearJobs`: also the queue,
   * the latest source check and the jobs it left out.
   */
  | { type: "YOLO_DELETE_APPLICATIONS"; keys: string[]; clearJobs: boolean }
  /** Deletes these applications' saved answers and files (savedStore.ts); the applications stay. */
  | { type: "SAVED_DELETE"; keys: string[] }
  | { type: "YOLO_GMAIL_CONNECT" }
  | { type: "YOLO_GMAIL_CHECK" }
  | { type: "YOLO_ACCOUNTS" }
  | { type: "YOLO_REVEAL"; site: string }
  | { type: "YOLO_DELETE_ACCOUNT"; site: string }
  /** A site account the user created themselves, so YOLO signs in rather than signing up again. */
  | { type: "YOLO_ADD_ACCOUNT"; url: string; company: string; email: string; password: string }
  /** For an export: every site account and the Gmail refresh token, decrypted. Options page only. */
  | { type: "YOLO_SECRETS" }
  /** The same from an export, to encrypt with this browser's key. A site with a login here keeps it. */
  | { type: "YOLO_IMPORT_SECRETS"; accounts: Record<string, AccountBackup>; gmail?: string }
  /** An export was just imported: its API keys' states, and the job its browser was mid-application on. */
  | { type: "IMPORTED"; keyState?: Record<string, KeyState>; recoverInFlight?: boolean }
  | { type: "CHOOSE_OPTIONS"; items: ChooseItem[]; groupId: string }
  /** YOLO's navigator: the next step on a page its wording rules can't read (content/yolo/driver.ts). */
  | { type: "NAVIGATE"; page: string; facts: PageFacts; url: string; why: string }
  /** The AI review of a filled page (content/review): the page as text and the fields found on it. */
  | { type: "REVIEW_FORM"; page: string; fields: ReviewField[]; groupId: string; yolo?: boolean }
  | { type: "DRAFT_ESSAYS"; items: EssayItem[]; groupId: string; requests?: boolean }
  /** What the posting asks applicants for that `answers` and earlier pages lack. `last`: YOLO is about to submit. */
  | { type: "UNMET_REQUESTS"; answers: string; last?: boolean }
  | { type: "SAVE_LEARNED_ANSWER"; answer: LearnedAnswerInput }
  | { type: "LEARNED_USED"; ids: string[] }
  | { type: "FRAME_STATUS"; status: FrameStatus }
  | { type: "ABORT"; groupId: string }
  | { type: "SLEEP"; ms: number }
  | { type: "BROADCAST_FILL"; rerun: boolean }
  | { type: "BROADCAST_STOP"; error?: ApiError }
  /** Whether the page around this frame, another site's, hides it from people; the background asks that page. */
  | { type: "AM_I_HIDDEN"; path: number[] }
  | { type: "OPEN_OPTIONS"; hash: string }
  // B/popup → C
  | { type: "TRIGGER_FILL"; force: boolean; rerun?: boolean }
  | { type: "STOP_FILL"; error?: ApiError }
  /** Answered by the page holding the frame at that path (scan/frames.ts) alone. */
  | { type: "HIDES_FRAME"; path: number[] }
  | { type: "FOCUS_FIELD"; frameId: number; fieldId: string }
  /** Regenerate a field's failed tailored résumé or cover letter (overlay, routed to its frame like FOCUS_FIELD). */
  | { type: "REGEN_DOC"; frameId: number; fieldId: string }
  | { type: "TOGGLE_OVERLAY" }
  /** Fill this field: the right-clicked field (menu, its frame only) or the focused one (key, every frame). */
  | { type: "PICK_FIELD"; via: "menu" | "key" }
  | { type: "READ_POSTING" }
  | { type: "READ_JOB_TAB" }
  /** Send the background this page's job context now, as a fill does (popup's Generate résumé / cover letter). */
  | { type: "SHARE_JOB_CONTEXT" }
  // popup → B
  | { type: "AI_STATUS" }
  /** A résumé tailored, or a cover letter written, for the tab's job, for the user to attach themselves. */
  | { type: "MAKE_DOC"; tabId: number; kind: MadeDocKind; fresh?: boolean }
  /** Stop making the tab's document of `kind`, and forget it. */
  | { type: "CANCEL_DOC"; tabId: number; kind: MadeDocKind }
  /** The tab's documents made by MAKE_DOC (kept while the popup is closed). */
  | { type: "MADE_DOCS"; tabId: number }
  // O → B
  | { type: "ADD_KEY"; label: string; key: string }
  | { type: "TEST_KEY"; id: string }
  | { type: "REFRESH_MODELS"; force: boolean }
  | { type: "VALIDATE_MODEL"; model: string }
  | { type: "PARSE_RESUME"; text: string }
  | { type: "CLAUDE_TEST"; restarted?: boolean }
  | { type: "CLAUDE_MODELS"; force: boolean }
  /** Does a takeover onto the settings page's own target (options/components/Takeover.tsx). */
  | { type: "TAKEOVER_TEST"; restarted?: boolean };

/** A CAPTCHA's place in its page, in CSS pixels, with what puts it on screen. */
export interface CaptchaPoint {
  x: number;
  y: number;
  innerWidth: number;
  innerHeight: number;
  outerWidth: number;
  outerHeight: number;
  screenX: number;
  screenY: number;
  dpr: number;
  /** It is a checkbox, whose own frame says when it is drawn (CAPTCHA_DRAWN). */
  box: boolean;
}

export type Ok = { ok: true };
export type Err = { error: ApiError };

export type MadeDocKind = "resume" | "cover_letter";
/** `pending`: when it started being made, maybe for a popup since closed. */
export type MadeDoc = { meta: DocumentMeta; note: string } | Err | { pending: number };

export interface AiStatusResponse {
  provider: Settings["aiProvider"];
  /** The AI is set up: keys and a model, or Claude connected. */
  ready: boolean;
  model: string | null;
  keysTotal: number;
  keysHealthy: number;
}

export interface Responses {
  GET_RUNTIME_CONFIG: RuntimeConfig;
  GET_DOCUMENT: { meta: DocumentMeta; base64: string } | null;
  GET_DOC_JOB: JobBrief | null;
  SET_JOB_CONTEXT: Ok;
  BORROW_POSTING: Ok;
  READ_POSTING: JobContext | null;
  /** `companyGuessed`: from the page's address, which the page doesn't name; `context`: the posting, for the run. */
  READ_JOB_TAB: {
    company: string;
    title: string;
    postedAt?: number;
    companyGuessed?: boolean;
    context: JobContext;
  } | null;
  PICK_RESUME: { id: string | null };
  SET_JOB_PAY: Ok;
  MAP_FIELDS: { decisions: Decision[]; usedModel: string } | Err;
  AUDIT_ANSWERS: { unsupported: string[] } | Err;
  CHOOSE_OPTIONS: { choices: Choice[] } | Err;
  REVIEW_FORM: ReviewResult | Err;
  NAVIGATE: NavReply | Err;
  DRAFT_ESSAYS: { essays: { fieldId: string; text: string | null; note?: string; met?: string[] }[] } | Err;
  UNMET_REQUESTS: { unmet: PostingRequest[] } | Err;
  SAVE_LEARNED_ANSWER: Ok;
  LEARNED_USED: Ok;
  FRAME_STATUS: Ok;
  ABORT: Ok;
  SLEEP: Ok;
  BROADCAST_FILL: Ok;
  BROADCAST_STOP: Ok;
  AM_I_HIDDEN: boolean;
  OPEN_OPTIONS: Ok;
  TRIGGER_FILL: Ok;
  STOP_FILL: Ok;
  HIDES_FRAME: boolean;
  FOCUS_FIELD: Ok;
  REGEN_DOC: Ok;
  TOGGLE_OVERLAY: Ok;
  PICK_FIELD: Ok;
  AI_STATUS: AiStatusResponse;
  SHARE_JOB_CONTEXT: Ok;
  /** Null: cancelled, or replaced by a newer press. */
  MAKE_DOC: MadeDoc | null;
  CANCEL_DOC: Ok;
  /** `tailorReady`: a LaTeX résumé is uploaded to tailor. */
  MADE_DOCS: { tailorReady: boolean } & Partial<Record<MadeDocKind, MadeDoc>>;
  ADD_KEY: Ok | Err;
  TEST_KEY: Ok | Err;
  REFRESH_MODELS: Ok | Err;
  VALIDATE_MODEL: Ok | Err;
  PARSE_RESUME: { proposed: Partial<Profile> } | Err;
  CLAUDE_TEST: { model: string; ms: number } | Err;
  CLAUDE_MODELS: Ok | Err;
  /** `ms`: how long input was blocked. `wayland`: only the tab came forward. */
  TAKEOVER_TEST: { ms: number; wayland: boolean } | Err;
  APPLY_ATTEMPT: Ok;
  FILL_ANSWERS: Ok;
  SAVED_DELETE: Ok;
  YOLO_HELLO: {
    runId: string;
    submissionReview: boolean;
    mode: "apply" | "scrape";
    company: string;
    title: string;
    visible: boolean;
    /** Use AI navigation when the usual navigation gets stuck, independently of page review. */
    aiNavigation: boolean;
    /** The job's dates and requirements are still to be checked (YOLO_TERM). */
    checkTerm: boolean;
    /** Real input for pages a bot check grades: "off" in the hidden frame, or without chrome.debugger. */
    realInput: (typeof REAL_INPUT)[number];
    /** The posting the run went past straight to its form (Lever's /apply): read for its description and pay. */
    posting?: string;
  } | null;
  /** `refused`: the site turned down our sign-in or sign-up (an account we hold no password for). */
  /** `blocked`: a `stop` the user can finish (flagged as automated, or the application was already sent). */
  /** `goto`: the page has lost the application; load this instead. */
  /** `taken`: a sign-up refused for its address, which has an account. */
  /** `tab`: a `stop` of the hidden frame's own making; start over in a background tab. */
  /** `sent`: an unknown page where a final Submit was just pressed. */
  /** `wait`: back at a step too often; for this many ms, press nothing and see whether the page moves on. */
  YOLO_STEP: {
    kind: StepKind;
    stop?: string;
    refused?: boolean;
    taken?: boolean;
    blocked?: boolean;
    goto?: string;
    tab?: boolean;
    sent?: boolean;
    wait?: number;
  };
  YOLO_RESULT: Ok;
  /** `ok` false: not done (no debugger, the user cancelled the debugging bar): the caller uses script input. */
  REAL_INPUT: { ok: boolean };
  YOLO_ANSWERS: Ok;
  YOLO_SENDING: Ok;
  YOLO_BEFORE_SUBMIT: { action: "submit" | "held" | "stop" };
  YOLO_REVIEW_CONTEXT: Ok;
  YOLO_REVIEW_PING: { ready: boolean };
  /** resumeAll: whether resume all is running an application, has only queued ones left, or is done (""). */
  YOLO_REVIEW_LIST: { live: string[]; refilling: string[]; resumeAll: "" | "queued" | "running" };
  YOLO_REVIEW_OPEN: Ok | Err;
  YOLO_REVIEW_REFILL: Ok | Err;
  YOLO_REVIEW_DISMISS: Ok | Err;
  YOLO_REVIEW_MARK_SUBMITTED: Ok | Err;
  /** `held`: why the account is left alone for now; nothing is to be tried with it. */
  YOLO_CREDENTIAL:
    | { email: string; password: string; created: boolean; refused?: boolean; exists?: boolean }
    | { held: string }
    | null;
  YOLO_ACCOUNT: { held?: string };
  YOLO_WAIT_EMAIL: { link?: string; code?: string } | Err;
  YOLO_CAPTCHA: { parked: boolean };
  /** `pointed` false: no CAPTCHA drawn yet, so the mouse stayed. */
  CAPTCHA_TAKEOVER: { shown: boolean; pointed: boolean };
  CAPTCHA_DONE: Ok;
  CAPTCHA_LOOK: { blank: boolean };
  CAPTCHA_ASK: "cleared" | "left" | "off";
  CAPTCHA_POINT: CaptchaPoint | null;
  CAPTCHA_DRAWN: true;
  CAPTCHA_BLANK: true;
  FRAME_ORIGIN: CaptchaPoint | null;
  YOLO_WAITING_CHECK: { text: string } | null;
  /** `ok` false: nothing waits in this tab; `queued`: it carries on once YOLO is free. */
  YOLO_CONTINUE: { ok: boolean; queued?: boolean };
  YOLO_WAITING: Ok;
  COVER_LETTER_PDF: { meta: DocumentMeta } | Err;
  /** `note`: why the untailored résumé was used (or a short summary of the tailoring). */
  TAILOR_RESUME: { meta: DocumentMeta; tailored: boolean; note: string } | Err;
  YOLO_HOST_CLEAR: Ok;
  LATEX_COMPILE: { pdf: string; log: string; pages: number };
  YOLO_ATTACH: Ok;
  YOLO_HOST_NAVIGATE: Ok;
  YOLO_STATUS: YoloStatus;
  YOLO_SET: Ok | Err;
  YOLO_CHECK_NOW: Ok;
  YOLO_FORCE_BATCH: Ok | Err;
  YOLO_APPLY_QUEUED: Ok | Err;
  /** `skipped`: job tabs not applied to, each with why; `others`: tabs showing no job. */
  YOLO_APPLY_TABS: { ok: true; added: number; skipped: { url: string; reason: string }[]; others: number } | Err;
  YOLO_TABS_STOP: Ok;
  YOLO_RESUME: Ok | Err;
  YOLO_RESUME_PENDING: { ok: true; queued: number } | Err;
  YOLO_RESUME_STOP: Ok;
  YOLO_MARK_SUBMITTED: Ok | Err;
  YOLO_MARK_SKIPPED: Ok | Err;
  /** Why the run's job is outside the user's availability; "" to go on. */
  YOLO_TERM: { skip: string };
  YOLO_APPLY_ANYWAY: Ok | Err;
  YOLO_QUEUE_LEFT: Ok | Err;
  YOLO_ADD_APPLICATION: Ok | Err;
  /** `skipped`: the links not queued, each with why. */
  YOLO_QUEUE_ADD: { ok: true; added: number; skipped: { url: string; reason: string }[] } | Err;
  YOLO_FORGET: Ok;
  YOLO_FORGET_ALL: { ok: true; forgotten: number } | Err;
  YOLO_DELETE_APPLICATIONS: { ok: true; deleted: number } | Err;
  YOLO_GMAIL_CONNECT: Ok | Err;
  YOLO_GMAIL_CHECK: Ok;
  /** `company`: "" when unknown. */
  YOLO_ACCOUNTS: { site: string; company: string; email: string; createdAt: number; refused: boolean }[];
  YOLO_REVEAL: { password: string } | Err;
  YOLO_DELETE_ACCOUNT: Ok;
  YOLO_ADD_ACCOUNT: Ok | Err;
  /** `unreadable`: sites whose password this browser can't decrypt. `gmail`: "" when not connected. */
  YOLO_SECRETS: { accounts: Record<string, AccountBackup>; unreadable: string[]; gmail: string } | Err;
  YOLO_IMPORT_SECRETS: Ok | Err;
  IMPORTED: Ok;
}

/**
 * Sends to the background and resolves with the typed response. Never throws synchronously: in a content script
 * orphaned by an extension reload, sendMessage throws "Extension context invalidated" before returning a promise,
 * which would skip every caller's .catch/rejection fallback and surface as an uncaught error.
 */
export function send<M extends Message>(msg: M): Promise<Responses[M["type"]]> {
  try {
    return chrome.runtime.sendMessage(msg) as Promise<Responses[M["type"]]>;
  } catch (e) {
    return Promise.reject(e);
  }
}

/**
 * Injects the content script into the tab's frames that have no live instance, so a fill reaches them: a tab open
 * since before an install, or an injection that raced an extension reload and bailed (content/index.ts main).
 * Frames that have one cost a tiny probe. Resolves false when a frame's world itself has no extension bindings:
 * a fresh copy would bail there too, and only reloading the page helps.
 */
export async function ensureContentScript(tabId: number): Promise<boolean> {
  const probes = await chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      injectImmediately: true,
      // Frames main() skips on purpose (not http) count as served.
      func: () =>
        (globalThis as { __autoapply?: boolean }).__autoapply || !/^https?:$/.test(location.protocol)
          ? "ok"
          : chrome.runtime?.id
            ? "missing"
            : "dead",
    })
    .catch(() => []); // a browser page: nothing of ours runs there
  const frameIds = probes.filter((p) => p.result === "missing").map((p) => p.frameId);
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? [];
  if (frameIds.length)
    await chrome.scripting.executeScript({ target: { tabId, frameIds }, files }).catch(() => undefined);
  return !probes.some((p) => p.result === "dead");
}

/** The address of the site a tab shows, else of the one it's loading (its `url` stays the old page's until then). */
export const siteUrl = (t: chrome.tabs.Tab): string | undefined =>
  [t.url, t.pendingUrl].find((u) => /^https?:\/\//i.test(u ?? ""));

/**
 * Whether AutoApply can run in a tab, never whether it shows a job: every site counts. Any other page does only if one
 * of its frames is a site's: a blank window the site wrote its form into, or a saved page that embeds one.
 */
export async function canRunIn(t: chrome.tabs.Tab): Promise<boolean> {
  if (siteUrl(t)) return true;
  if (t.id === undefined) return false;
  const frames = await chrome.scripting
    .executeScript({
      target: { tabId: t.id, allFrames: true },
      injectImmediately: true,
      func: () => /^https?:$/.test(location.protocol),
    })
    .catch(() => []); // a browser page, or another extension's
  return frames.some((f) => f.result);
}

export function isErr(r: unknown): r is Err {
  return !!r && typeof r === "object" && "error" in r;
}
