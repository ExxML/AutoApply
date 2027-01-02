// Service worker: message router, commands, onInstalled.
import { ensureContentScript, type MadeDoc, type MadeDocKind, type Message, type Responses } from "../shared/messages";
import { noteMet, type Place, requestsHere, unmetRequests } from "./postingRequests";
import { createStorage, migrate, session } from "../shared/storage";
import { normalize } from "../shared/normalize";
import { needsNoCanadianPermit } from "../shared/constants";
import { formatTime } from "../shared/time";
import type {
  ApiError,
  DocumentMeta,
  EntryCounts,
  ModelCaps,
  Profile,
  Settings,
  FieldDescriptor,
} from "../shared/types";
import { defaultSettings, type AiTask, type ClaudeTask } from "../shared/settings";
import { createClaude } from "./claude/client";
import { createGemini, listModels, type CallSpec } from "./gemini/client";
import { defangDeep } from "../shared/injection";
import {
  AllKeysExhaustedError,
  BadRequestError,
  BlockedError,
  ClaudeSetupError,
  classify,
  ModelGoneError,
  NoKeysError,
} from "./gemini/errors";
import { KeyPool } from "./gemini/keyPool";
import { defaultModel, updateCatalog, visibleModels } from "./gemini/models";
import { VALIDATION_PROMPT } from "./gemini/prompts";
import { VALIDATION_SCHEMA, ValidationZ } from "./gemini/schemas";
import { adoptPosting, getJobContext, getJobPay, setJobContext, setJobPay } from "./jobContext";
import { auditAnswers, currentJob, jobCountry, mapFields, type MapInput, type ServiceCtx } from "./services/mapFields";
import { unsetFields } from "./services/unsetFields";
import { findTerm } from "./services/findTerm";
import { readNeeds } from "./services/readNeeds";
import { navigate } from "./services/navigate";
import { reviewForm } from "./services/reviewForm";
import { chooseOptions } from "./services/chooseOptions";
import { draftEssays } from "./services/draftEssays";
import { parseResume } from "./services/parseResume";
import { pickResume } from "./services/pickResume";
import { giveBack, takeOver, TakeoverError } from "./takeover";
import { tailoredDoc, tailoredResume } from "./services/tailorResume";
import { isTailoredDoc, TAILOR_PLACEHOLDER } from "../shared/resumeMode";
import {
  coverLetterPdf,
  initYolo,
  isYoloDoc,
  recoverLost,
  runTab,
  yoloApplied,
  yoloDoc,
  yoloHandlers,
  yoloJob,
  yoloAlive,
  yoloNote,
  yoloRunInfo,
  yoloOverrides,
  yoloTerm,
  yoloUpload,
} from "./yolo";

const store = createStorage("background");

function throttle(fn: () => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (!t)
      t = setTimeout(() => {
        t = null;
        fn();
      }, ms);
  };
}

// ---------- state (rebuilt whenever the service worker starts) ----------
let settings: Settings = defaultSettings();
let caps: Record<string, ModelCaps> = {};
const pool = new KeyPool([], {}, () => persistKeys());
const persistKeys = throttle(() => void store.set({ keyState: pool.state }), 500);
const persistCaps = throttle(() => void store.set({ modelCapabilities: caps }), 200);

const gemini = createGemini({
  pool,
  getCaps: (m) => caps[m],
  setCaps: (m, c) => {
    caps[m] = c;
    persistCaps();
  },
  concurrency: () => settings.maxConcurrentRequests,
});

const claude = createClaude({
  concurrency: () => settings.maxConcurrentRequests,
  onSetupError: () => void store.set({ claudeReady: false }),
});
const claudeLabel = (t: ClaudeTask) => `Claude (${t.model || "default"})`;
/** A Gemini model id (or Claude's fill model) as the AI page's Model list names it, for the popup and overlay. */
async function modelName(id: string | null): Promise<string | null> {
  const catalog = await store.get("modelCatalog");
  // A Gemini id with Claude as the provider: the fill went to Gemini (settings.geminiFill).
  if (settings.aiProvider === "claude" && !(id && catalog[id])) {
    const { model } = settings.claude.fill;
    const listed = (await store.get("claudeModels")).find((m) => m.value === model)?.displayName;
    // Capitalized alias until Claude Code has listed its models.
    return `Claude (${listed ?? (model ? model[0].toUpperCase() + model.slice(1) : "Default")})`;
  }
  return id && (catalog[id]?.displayName || id);
}
const CLAUDE_MAP_FIELDS = 6;

const started = (async () => {
  // Listen before reading, and let anything that changes meanwhile win over the initial read.
  const changed = new Set<string>();
  store.onChange(["settings", "apiKeys", "modelCapabilities"], (c) => {
    Object.keys(c).forEach((k) => changed.add(k));
    if (c.settings) settings = c.settings;
    if (c.apiKeys) pool.setKeys(c.apiKeys);
    if (c.modelCapabilities) caps = Object.keys(c.modelCapabilities).length ? { ...caps, ...c.modelCapabilities } : {};
  });
  await migrate();
  const s = await store.getMany(["settings", "apiKeys", "keyState", "modelCapabilities", "claudeRestart"]);
  // nativeRestart reloaded the extension to restart this worker: reopen the options page that closed.
  if (s.claudeRestart) {
    void store.set({ claudeRestart: "" });
    void chrome.tabs.create({ url: s.claudeRestart });
  }
  if (!changed.has("settings")) settings = s.settings;
  pool.setKeys(changed.has("apiKeys") ? pool.keys : s.apiKeys, s.keyState);
  caps = { ...s.modelCapabilities, ...caps };
})();
// In the worker's first turn: the storage change or alarm that woke it reaches only listeners added by then.
const ready = initYolo({
  started,
  serviceCtx: (task) => serviceCtx(undefined, task),
});

// ---------- helpers ----------
/** What the AI is offered in AI tailor mode, for a file field it decides wants the résumé. */
/** A popup Generate still "pending" after this was cut off with its worker (MADE_DOCS). */
const MADE_DOC_STALE_MS = 10 * 60_000;
/** The popup's documents being made (MAKE_DOC), by madeKey, for CANCEL_DOC. */
const making = new Map<string, AbortController>();
const madeKey = (tabId: number, kind: MadeDocKind) => `${kind === "resume" ? "madeResume" : "madeLetter"}:${tabId}`;

const TAILORED_PLACEHOLDER_META = {
  id: TAILOR_PLACEHOLDER,
  label: "Résumé (tailored for this job)",
  kind: "resume" as const,
  fileName: "resume.pdf",
  mimeType: "application/pdf",
  size: 0,
  isPrimaryResume: true,
  uploadedAt: 0,
};

const groups = new Map<string, AbortController>();
function groupSignal(sender: chrome.runtime.MessageSender, groupId: string): AbortSignal {
  const k = `${sender.tab?.id}:${sender.frameId}:${groupId}`;
  let c = groups.get(k);
  if (!c) groups.set(k, (c = new AbortController()));
  return c.signal;
}

function toApiError(e: unknown): ApiError {
  if (e instanceof AllKeysExhaustedError)
    return {
      kind: "allKeysExhausted",
      message: `${e.message}${e.earliestRetryAt ? ` Next retry possible at ${formatTime(e.earliestRetryAt)}.` : ""}`,
      earliestRetryAt: e.earliestRetryAt,
    };
  if (e instanceof NoKeysError) return { kind: "noKey", message: "No API key" };
  if (e instanceof ClaudeSetupError) return { kind: "noKey", message: e.message };
  if (e instanceof ModelGoneError) return { kind: "modelGone", message: e.message };
  if (e instanceof BlockedError) return { kind: "blocked", message: "AI declined this request" };
  if (e instanceof DOMException && e.name === "AbortError") return { kind: "other", message: "Stopped" };
  return { kind: "other", message: (e as Error)?.message ?? String(e) };
}

const hostOf = (url?: string) => {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
};

/**
 * Every AI request, with the page's part (`payload`; the candidate's own data is `context`) cleared of traps for AI:
 * instructions planted for an AI or bot to catch automated applicants (shared/injection.ts).
 */
const untrapped = <T>(spec: CallSpec<T>): CallSpec<T> => ({ ...spec, payload: defangDeep(spec.payload) });

/** What a service calls the AI with; `task` picks Claude's model and effort. */
async function serviceCtx(signal?: AbortSignal, task: AiTask = "fill"): Promise<ServiceCtx | { error: ApiError }> {
  if (settings.aiProvider !== "claude") return geminiCtx(signal, task);
  const c = await claudeCtx(signal, task);
  if ("error" in c || task !== "fill" || !settings.geminiFill) return c;
  // Autofill's own calls on the Gemini keys, so Claude's limits go to writing and review; Claude answers when
  // Gemini can't (no keys or model, every key out of quota).
  const g = await geminiCtx(signal, task);
  if ("error" in g) return c;
  return {
    ...g,
    ai: {
      call: (spec, o) =>
        g.ai.call(spec, o).catch((e) => {
          if (e instanceof AllKeysExhaustedError || e instanceof NoKeysError) return c.ai.call(spec, o);
          throw e;
        }),
    },
  };
}

async function claudeCtx(signal: AbortSignal | undefined, task: AiTask): Promise<ServiceCtx | { error: ApiError }> {
  if (!(await store.get("claudeReady")))
    return { error: { kind: "noKey", message: "Claude isn't connected: set it up in AutoApply → AI." } };
  const t = settings.claude[task];
  // Claude always thinks, and thinking is serial: small parallel MAP calls finish sooner (15 fields: ~11 s → ~8.5 s).
  const capped = { ...settings, maxFieldsPerRequest: Math.min(settings.maxFieldsPerRequest, CLAUDE_MAP_FIELDS) };
  return {
    ai: { call: (spec) => claude.call(untrapped(spec), t) },
    settings: capped,
    model: claudeLabel(t),
    fallback: null,
    signal,
  };
}

async function geminiCtx(signal: AbortSignal | undefined, task: AiTask): Promise<ServiceCtx | { error: ApiError }> {
  const { selectedModel, fallbackModel, reviewModel } = await store.getMany([
    "selectedModel",
    "fallbackModel",
    "reviewModel",
  ]);
  if (!pool.keys.length) return { error: { kind: "noKey", message: "No API key" } };
  if (!selectedModel) return { error: { kind: "noModel", message: "No model selected" } };
  return {
    ai: { call: (spec, o) => gemini.call(untrapped(spec), o) },
    settings,
    // The review's own model when one is set; the selected one is its fallback.
    model: (task === "review" && reviewModel) || selectedModel,
    fallback: task === "review" && reviewModel && reviewModel !== selectedModel ? selectedModel : fallbackModel,
    signal,
  };
}

async function refreshModels(force: boolean, onlyKey?: string): Promise<Responses["REFRESH_MODELS"]> {
  const { modelListFetchedAt, modelCatalog, selectedModel } = await store.getMany([
    "modelListFetchedAt",
    "modelCatalog",
    "selectedModel",
  ]);
  if (!force && !onlyKey && Date.now() - modelListFetchedAt < 24 * 3600 * 1000) return { ok: true };
  const keys = onlyKey
    ? [{ id: "", label: "new", key: onlyKey, addedAt: 0 }]
    : [...pool.keys].sort((a, b) => Number(!!pool.state[a.id]?.invalid) - Number(!!pool.state[b.id]?.invalid));
  let lastMsg = "No API key";
  for (const k of keys) {
    const r = await listModels(k.key);
    if ("models" in r) {
      const now = Date.now();
      const catalog = updateCatalog(modelCatalog, r.models, now);
      const sorted = visibleModels(catalog, now, now).map(([id]) => id);
      await store.set({
        modelCatalog: catalog,
        modelListFetchedAt: now,
        ...(selectedModel ? {} : { selectedModel: defaultModel(sorted) }),
      });
      if (k.id) pool.record(k.id, "", { kind: "success" }, 200);
      return { ok: true };
    }
    const c = classify(r.status, r.body);
    lastMsg = "message" in c ? c.message : `HTTP ${r.status}`;
    if (k.id) pool.record(k.id, "", c, r.status);
  }
  return { error: { kind: "other", message: lastMsg } };
}

const isExcluded = (host: string) => settings.excludedHosts.some((h) => h && (host === h || host.endsWith("." + h)));

/**
 * Chromium builds chrome.runtime once per worker, leaving out methods it can't use yet, so a worker started before the
 * nativeMessaging grant never gets connectNative. Only a reload restarts it; that closes the options page, so the new
 * worker reopens it (see ready), with `search` in its address, to test again. Never returns then.
 */
async function nativeRestart(sender: chrome.runtime.MessageSender, search: string) {
  if (
    typeof chrome.runtime.connectNative === "function" ||
    !(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))
  )
    return;
  const url = new URL(sender.url ?? chrome.runtime.getURL("src/options/index.html#/ai"));
  url.search = search;
  await store.set({ claudeRestart: url.href });
  chrome.runtime.reload();
  await new Promise<never>(() => {});
}

/** Drops closed tabs' session data on a fill, instead of a tabs.onRemoved listener waking the worker on every close. */
const pruneClosedTabs = () => chrome.tabs.query({}).then((tabs) => session.pruneTabs(new Set(tabs.map((t) => t.id))));

const sendToTab = (tabId: number, msg: Message, frameId?: number) =>
  chrome.tabs.sendMessage(tabId, msg, frameId === undefined ? {} : { frameId }).catch(() => undefined);

/** Keeps the posting of the tab that opened `tab`, if it has none yet. Never reads a site the user excluded. */
async function borrowPosting(tab: chrome.tabs.Tab) {
  if (tab.id === undefined || tab.openerTabId === undefined || isExcluded(hostOf(tab.url))) return;
  const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
  if (!opener?.url || isExcluded(hostOf(opener.url))) return;
  await adoptPosting(tab.id, (await sendToTab(tab.openerTabId, { type: "READ_POSTING" }, 0)) ?? null);
}

function entryCounts(p: Profile): EntryCounts {
  const { links } = p.personal;
  return {
    experience: p.experience.filter((e) => e.title || e.company).length,
    education: p.education.filter((e) => e.school).length,
    certifications: p.skills.certifications.filter((c) => c.name).length,
    languages: p.skills.languages.filter((l) => l.language).length,
    projects: p.projects.filter((x) => x.name).length,
    // LinkedIn has its own field on the forms that have a Websites section. Each address once: a website that is the
    // GitHub link made Workday add a second entry, filled with the same URL ("You can't add duplicate website URLs").
    websites: new Set(
      [links.github, links.portfolio, links.website, ...links.other.map((o) => o.url)]
        .map((u) => u.trim().toLowerCase().replace(/\/+$/, ""))
        .filter(Boolean),
    ).size,
  };
}

/** What an uploaded document is: one made for the job (tailored, written) isn't in Documents. */
function kindOfUpload(id: string, docs: DocumentMeta[]): DocumentMeta["kind"] | undefined {
  if (isTailoredDoc(id)) return "resume";
  if (isYoloDoc(id)) return "cover_letter";
  return docs.find((d) => d.id === id)?.kind;
}

/** Where a fill is, for what its posting asks applicants for; null with that turned off. */
async function placeOf(sender: chrome.runtime.MessageSender): Promise<Place | null> {
  const [tab, run, y] = await Promise.all([runTab(sender), yoloRunInfo(sender), yoloOverrides(sender)]);
  if (tab?.id === undefined || !(y?.settings ?? settings).postingRequests) return null;
  const url = (sender.url ?? "").split("#")[0];
  return { tabId: tab.id, url, ...(run && { run: { id: run.id, adopted: run.adopted, resumed: run.resumed } }) };
}
const requestsCtx = async () => {
  const ctx = await serviceCtx(undefined);
  return "error" in ctx ? null : ctx;
};

// ---------- router ----------
type Handler<T extends Message["type"]> = (
  msg: Extract<Message, { type: T }>,
  sender: chrome.runtime.MessageSender,
) => Promise<Responses[T]>;
type Handlers = { [T in Message["type"]]?: Handler<T> };

/** What a page's fields are answered from: the candidate's data as this fill uses it, and the job. */
async function mapInput(
  fields: FieldDescriptor[],
  yolo: boolean,
  requests: boolean,
  sender: chrome.runtime.MessageSender,
): Promise<MapInput> {
  const s = await store.getMany(["profile", "documentsIndex"]);
  const tab = await runTab(sender);
  const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
  const pays = tab ? await getJobPay(tab) : [];
  const y = yolo ? await yoloOverrides(sender) : null;
  const profile = y ? { ...s.profile, personal: { ...s.profile.personal, email: y.email } } : s.profile;
  // Résumé variants are offered only in Best-fitting résumé mode; AI tailor offers its tailored résumé in their place.
  const mode = y?.settings.resumeUpload ?? settings.resumeUpload;
  const documents =
    mode === "variants"
      ? s.documentsIndex
      : [
          ...s.documentsIndex.filter((d) => d.kind !== "resume"),
          ...(mode === "tailor" ? [{ ...TAILORED_PLACEHOLDER_META }] : []),
        ];
  const place = requests ? await placeOf(sender) : null;
  const asks = place ? await requestsHere(place, job, requestsCtx) : [];
  return {
    fields,
    profile,
    documents,
    job,
    pays,
    yolo: !!y,
    leavePledges: y?.leavePledges,
    ...(asks.length && { requests: asks.map((a) => a.text) }),
  };
}

const handlers: Handlers = {
  async GET_RUNTIME_CONFIG({ yolo }, sender) {
    const s = await store.getMany(["profile", "documentsIndex", "selectedModel", "tailorResume"]);
    const host = hostOf(sender.tab?.url ?? sender.url);
    const y = yolo ? await yoloOverrides(sender) : null;
    const excluded = !y && isExcluded(host);
    return {
      settings: y ? { ...settings, ...y.settings } : settings,
      profileSnapshotForDeterministic: {
        personal: y ? { ...s.profile.personal, email: y.email } : s.profile.personal,
        consents: {
          consentToInterviewRecording: s.profile.background.consentToInterviewRecording,
          consentToAiReview: s.profile.background.consentToAiReview,
          consentToJobOpportunities: s.profile.background.consentToJobOpportunities,
          consentToMarketing: s.profile.background.consentToMarketing,
        },
        learnedAnswers: s.profile.learnedAnswers.map(({ id, question, normalizedQuestion, kind, options, answer }) => ({
          id,
          question,
          normalizedQuestion,
          kind,
          options,
          answer,
        })),
        hasSin: s.profile.workAuthorization.hasSin,
        noCanadianPermitNeeded: needsNoCanadianPermit(s.profile.workAuthorization.entries),
        currentCompany: currentJob(s.profile.experience)?.company ?? "",
      },
      ...(y && {
        unset: [...unsetFields({ ...s.profile, personal: { ...s.profile.personal, email: y.email } }).keys()],
        leavePledges: y.leavePledges,
        sentKinds: y.uploads.flatMap((id) => kindOfUpload(id, s.documentsIndex) ?? []),
      }),
      entryCounts: entryCounts(s.profile),
      documentsIndex: s.documentsIndex,
      tailorReady: !!s.tailorResume,
      excluded,
      // The model the fill will use, shown until MAP_FIELDS names it: Claude's unless Gemini fills (serviceCtx).
      selectedModel: await modelName(
        settings.aiProvider === "claude" && !(settings.geminiFill && pool.keys.length) ? null : s.selectedModel,
      ),
      hasKeys: pool.keys.length > 0,
      appliedBefore: y ? undefined : await yoloApplied(sender.tab?.url ?? ""),
    };
  },

  async GET_DOCUMENT({ id }, sender) {
    await yoloUpload(sender, id);
    if (isYoloDoc(id)) return yoloDoc(id);
    if (isTailoredDoc(id)) return tailoredDoc(store, id);
    const meta = (await store.get("documentsIndex")).find((d) => d.id === id);
    const base64 = meta ? await store.getDoc(id) : null;
    return meta && base64 ? { meta, base64 } : null;
  },

  /** The job details an AI-made document (tailored résumé, generated cover letter) was written from. */
  GET_DOC_JOB: ({ id }) => session.get(`docjob:${id}`),

  async SET_JOB_CONTEXT({ ctx, passive }, sender) {
    if (passive && isExcluded(hostOf(sender.tab?.url ?? sender.url))) return { ok: true };
    const tab = await runTab(sender);
    const job = await yoloJob(sender);
    // The page's own title stays in `title`: the list's leaves out what Prestige Worldwide's names ("… (Co-op/Internship) - 4 Months").
    if (job)
      ctx = {
        ...ctx,
        company: job.company || ctx.company,
        jobTitle: job.title || ctx.jobTitle,
        title: ctx.jobTitle || ctx.title,
      };
    // The listing and the page naming different countries: one is wrong, so work authorization isn't decided from
    // either alone. Sirius Cybernetics's Greenhouse page showed its San Jose HQ for a Vancouver role ("Vancouver, BC" listed),
    // and the US entry's "needs sponsorship" went in.
    const listed = job?.location ? jobCountry(job.location) : undefined;
    if (listed && ctx.location && jobCountry(ctx.location) && jobCountry(ctx.location) !== listed)
      ctx = { ...ctx, location: `${ctx.location}; ${job!.location}` };
    // A run's pages are all one job: Strickland's career site ("portalcareer") names no location, the posting did
    // ("Kirkland, WA, US"), and "authorized to work in the country where position is based?" got the home country's Yes.
    if (!ctx.location && tab?.id !== undefined && (await yoloOverrides(sender))) {
      const prev = await getJobContext(tab.id, job);
      if (prev?.location) ctx = { ...ctx, location: prev.location };
    }
    // A page of the user's own without a description, whose address didn't say "job" when it opened.
    if (tab && !job && !ctx.text && !sender.frameId) await borrowPosting(tab);
    // A YOLO frame's driver is the page's top frame; it has no tab.
    if (tab?.id !== undefined)
      await setJobContext(tab.id, ctx, sender.frameId && sender.tab ? (tab.url ?? "") : undefined, job);
    void pruneClosedTabs().catch(() => undefined);
    return { ok: true };
  },

  async BORROW_POSTING(_, sender) {
    if (sender.tab && !(await yoloJob(sender))) await borrowPosting(sender.tab);
    return { ok: true };
  },

  async PICK_RESUME(_, sender) {
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    const s = await store.getMany(["documentsIndex", "resumeTexts"]);
    return { id: pickResume(s.documentsIndex, job, s.resumeTexts) };
  },

  async SET_JOB_PAY({ pays, passive }, sender) {
    // Content scripts no longer ask on load whether a site is excluded; a read there on its own is dropped here.
    const excluded =
      isExcluded(hostOf(sender.tab?.url ?? sender.url)) || settings.excludedHosts.includes(hostOf(sender.url));
    const tab = await runTab(sender);
    if (tab && !(passive && excluded)) await setJobPay(tab, pays);
    return { ok: true };
  },

  async MAP_FIELDS({ fields, groupId, yolo, uploads, instruction, requests, reviewed }, sender) {
    const ctx = await serviceCtx(groupSignal(sender, groupId));
    if ("error" in ctx) return ctx;
    const input = await mapInput(fields, !!yolo, !!requests, sender);
    const r = await mapFields(ctx, { ...input, uploads, instruction, reviewed });
    return { ...r, usedModel: (await modelName(r.usedModel)) ?? r.usedModel };
  },

  async AUDIT_ANSWERS({ fields, decisions, groupId, yolo }, sender) {
    const ctx = await serviceCtx(groupSignal(sender, groupId));
    if ("error" in ctx) return ctx;
    return { unsupported: await auditAnswers(ctx, await mapInput(fields, !!yolo, true, sender), decisions) };
  },

  async TAILOR_RESUME({ groupId, fresh }, sender) {
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    const signal = groupSignal(sender, groupId);
    const r = await tailoredResume(store, job, () => serviceCtx(signal, "write"), fresh);
    if ("error" in r) return { error: { kind: "other", message: r.error } };
    if (!r.tailored) await yoloNote(sender, `Untailored résumé uploaded: ${r.note}`);
    return { meta: r.meta, tailored: r.tailored, note: r.note };
  },

  /**
   * The popup's Generate: the résumé tailoring and cover letter a fill would upload, for the user to attach themselves
   * on pages AutoApply can't fill. Kept per tab, so a popup closed meanwhile shows it when reopened.
   */
  async MAKE_DOC({ tabId, kind, fresh }) {
    const key = madeKey(tabId, kind);
    making.get(key)?.abort();
    const ctrl = new AbortController();
    making.set(key, ctrl);
    // Nothing kept once cancelled (CANCEL_DOC cleared it), nor over a newer press's.
    const save = async (r: MadeDoc) => (ctrl.signal.aborted ? null : (await session.set(key, r), r));
    await save({ pending: Date.now() });
    // A fetch doesn't keep the worker alive, and the popup may close long before the AI answers.
    const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
    try {
      // The page's job read now, merged with its earlier pages' as a fill's is: the résumé a fill tailors is this one.
      await sendToTab(tabId, { type: "SHARE_JOB_CONTEXT" }, 0);
      const job = await getJobContext(tabId);
      if (!job?.text && !job?.header)
        return await save({ error: { kind: "other", message: "No job description found on this page" } });
      if (kind === "cover_letter") {
        const place = settings.postingRequests ? { tabId, url: job.url } : null;
        const asks = place ? await requestsHere(place, job, requestsCtx) : [];
        const r = await coverLetterPdf("Cover letter", job, ctrl.signal, asks);
        return await save("error" in r ? r : { meta: r.meta, note: "Written for this job" });
      }
      const r = await tailoredResume(store, job, () => serviceCtx(ctrl.signal, "write"), fresh);
      return await save(
        "error" in r
          ? { error: { kind: "other", message: r.error } }
          : { meta: r.meta, note: r.tailored ? `Tailored: ${r.note}` : `Untailored résumé: ${r.note}` },
      );
    } catch (e) {
      return await save({ error: toApiError(e) });
    } finally {
      clearInterval(keepAlive);
      if (making.get(key) === ctrl) making.delete(key);
    }
  },

  /** The popup's press on a document being made: its AI calls stop, and it's as though never asked for. */
  async CANCEL_DOC({ tabId, kind }) {
    const key = madeKey(tabId, kind);
    making.get(key)?.abort();
    making.delete(key);
    // Also a worker's leftover "pending", with no run behind it to stop.
    await session.remove(key);
    return { ok: true };
  },

  async MADE_DOCS({ tabId }) {
    const [tailor, resume, letter] = await Promise.all([
      store.get("tailorResume"),
      session.get<MadeDoc>(madeKey(tabId, "resume")),
      session.get<MadeDoc>(madeKey(tabId, "cover_letter")),
    ]);
    // A worker stopped mid-make leaves "pending" behind: past any tailoring's longest run, it isn't coming.
    const live = (d: MadeDoc | null) =>
      d && !("pending" in d && Date.now() - d.pending > MADE_DOC_STALE_MS) ? d : undefined;
    return { tailorReady: !!tailor, resume: live(resume), cover_letter: live(letter) };
  },

  async REVIEW_FORM({ page, fields, groupId, yolo }, sender) {
    const ctx = await serviceCtx(groupSignal(sender, groupId), "review");
    if ("error" in ctx) return ctx;
    const s = await store.getMany(["profile", "documentsIndex"]);
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    const pays = tab ? await getJobPay(tab) : [];
    const y = yolo ? await yoloOverrides(sender) : null;
    const profile = y ? { ...s.profile, personal: { ...s.profile.personal, email: y.email } } : s.profile;
    // A long review keeps a YOLO run's step alive: it is progress, not a stuck page.
    const alive = y ? setInterval(() => void yoloAlive(sender), 60_000) : undefined;
    if (y) await yoloAlive(sender);
    const merged = { ...settings, ...(y?.settings ?? {}) };
    const r = await reviewForm(ctx, {
      page,
      fields,
      profile,
      documents: s.documentsIndex.map(({ id, label, kind }) => ({ id, label, kind })),
      job,
      pays,
      yolo: !!y,
      consents: {
        required: merged.autoAcceptAcknowledgements ? "accept" : "ask",
        optional: merged.optionalConsents,
      },
    }).finally(() => clearInterval(alive));
    if (y) await yoloAlive(sender);
    return { ...r, usedModel: (await modelName(r.usedModel)) ?? r.usedModel };
  },

  async NAVIGATE({ page, facts, url, why }, sender) {
    const run = await yoloRunInfo(sender);
    if (!run) return { error: { kind: "other", message: "Not a YOLO run" } };
    const ctx = await serviceCtx(undefined, "review");
    if ("error" in ctx) return ctx;
    const alive = setInterval(() => void yoloAlive(sender), 60_000);
    await yoloAlive(sender);
    const r = await navigate(ctx, {
      page,
      facts,
      url,
      why,
      goal: { company: run.company, title: run.title },
      history: run.steps,
    }).finally(() => clearInterval(alive));
    await yoloAlive(sender);
    return r;
  },

  async YOLO_TERM(_, sender) {
    const [tab, run] = await Promise.all([runTab(sender), yoloJob(sender)]);
    const job = tab?.id !== undefined ? await getJobContext(tab.id, run) : null;
    // Nothing that fails here stops an application.
    // Out of usage, the job goes back to the queue to be checked then; any other failure isn't asked about again.
    const orElse =
      <T>(v: T) =>
      (e: unknown) => {
        if (e instanceof AllKeysExhaustedError) throw e;
        return v;
      };
    const skip = await yoloTerm(
      sender,
      job,
      async (title, parts) => {
        const none = { term: [], open: true };
        const ctx = await serviceCtx();
        return "error" in ctx ? none : findTerm(ctx, title, parts).catch(orElse(none));
      },
      async (title, searches, q) => {
        const ctx = await serviceCtx();
        return "error" in ctx ? null : readNeeds(ctx, title, searches, q).catch(orElse(null));
      },
    ).catch(() => "");
    return { skip };
  },

  async CHOOSE_OPTIONS({ items, groupId }, sender) {
    const ctx = await serviceCtx(groupSignal(sender, groupId));
    if ("error" in ctx) return ctx;
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    return { choices: await chooseOptions(ctx, items, await store.get("profile"), job) };
  },

  async DRAFT_ESSAYS({ items, groupId, requests }, sender) {
    const ctx = await serviceCtx(groupSignal(sender, groupId), "write");
    if ("error" in ctx) return ctx;
    const profile = await store.get("profile");
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    const place = requests ? await placeOf(sender) : null;
    const asks = place ? await requestsHere(place, job, requestsCtx) : [];
    const essays = await draftEssays(ctx, items, profile, job, asks);
    if (place) await noteMet(place, asks, essays.flatMap((e) => e.met ?? [])); // prettier-ignore
    return { essays };
  },

  async COVER_LETTER_PDF({ question }, sender) {
    const tab = await runTab(sender);
    const job = tab?.id !== undefined ? await getJobContext(tab.id) : null;
    const place = await placeOf(sender);
    const asks = place ? await requestsHere(place, job, requestsCtx) : [];
    const r = await coverLetterPdf(question, job, undefined, asks);
    if ("error" in r) return r;
    if (place) await noteMet(place, asks, r.met);
    return { meta: r.meta };
  },

  async UNMET_REQUESTS({ answers, last }, sender) {
    const place = await placeOf(sender);
    if (!place) return { unmet: [] };
    const job = await getJobContext(place.tabId);
    const { resumeText } = await store.get("profile");
    return { unmet: await unmetRequests(place, job, requestsCtx, { answers, resume: resumeText, last: !!last }) };
  },

  async SAVE_LEARNED_ANSWER({ answer }) {
    const profile = await store.get("profile");
    const nq = normalize(answer.question);
    const now = Date.now();
    const existing = profile.learnedAnswers.find((l) => l.normalizedQuestion === nq && l.kind === answer.kind);
    if (existing)
      Object.assign(existing, { answer: answer.answer, options: answer.options, host: answer.host, lastUsedAt: now });
    else
      profile.learnedAnswers.push({
        id: crypto.randomUUID(),
        question: answer.question,
        normalizedQuestion: nq,
        kind: answer.kind,
        options: answer.options,
        answer: answer.answer,
        host: answer.host,
        createdAt: now,
        lastUsedAt: now,
      });
    await store.set({ profile });
    return { ok: true };
  },

  async LEARNED_USED({ ids }) {
    const profile = await store.get("profile");
    const now = Date.now();
    for (const l of profile.learnedAnswers) if (ids.includes(l.id)) l.lastUsedAt = now;
    await store.set({ profile });
    return { ok: true };
  },

  // An iframe's counts, for the panel in the tab's top frame.
  async FRAME_STATUS({ status }, sender) {
    const { tab, frameId } = sender;
    if (tab?.id !== undefined && frameId)
      await sendToTab(tab.id, { type: "FRAME_STATUS", status: { ...status, frameId } }, 0);
    return { ok: true };
  },

  async ABORT({ groupId }, sender) {
    const k = `${sender.tab?.id}:${sender.frameId}:${groupId}`;
    groups.get(k)?.abort();
    groups.delete(k);
    return { ok: true };
  },

  // The content script's timer while its tab is hidden (see sleep in fill/events.ts).
  SLEEP: ({ ms }) => new Promise((r) => setTimeout(() => r({ ok: true }), ms)),

  async BROADCAST_FILL({ rerun }, sender) {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return { ok: true };
    await ensureContentScript(tabId);
    await sendToTab(tabId, { type: "TRIGGER_FILL", force: true, rerun });
    return { ok: true };
  },

  // Stop this tab's frames together, carrying a usage-limit warning when an AI step cannot continue.
  async BROADCAST_STOP({ error }, sender) {
    if (sender.tab?.id !== undefined) await sendToTab(sender.tab.id, { type: "STOP_FILL", ...(error && { error }) });
    return { ok: true };
  },

  async AM_I_HIDDEN({ path }, { tab }) {
    if (tab?.id === undefined) return false;
    return (await sendToTab(tab.id, { type: "HIDES_FRAME", path })) === true;
  },

  async OPEN_OPTIONS({ hash }) {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/index.html#${hash}`) });
    return { ok: true };
  },

  async FOCUS_FIELD(msg, sender) {
    if (sender.tab?.id !== undefined) await sendToTab(sender.tab.id, msg, msg.frameId);
    return { ok: true };
  },

  async REGEN_DOC(msg, sender) {
    if (sender.tab?.id !== undefined) await sendToTab(sender.tab.id, msg, msg.frameId);
    return { ok: true };
  },

  async AI_STATUS() {
    if (settings.aiProvider === "claude")
      return {
        provider: "claude",
        ready: await store.get("claudeReady"),
        model: await modelName(null),
        keysTotal: 0,
        keysHealthy: 0,
      };
    const selectedModel = await store.get("selectedModel");
    return {
      provider: "gemini",
      ready: pool.keys.length > 0 && !!selectedModel,
      model: await modelName(selectedModel),
      keysTotal: pool.keys.length,
      keysHealthy: pool.healthyCount(selectedModel),
    };
  },

  async ADD_KEY({ label, key }) {
    const k = key.trim();
    if (!k) return { error: { kind: "other", message: "Enter a key" } };
    const keys = await store.get("apiKeys");
    if (keys.some((e) => e.key === k)) return { error: { kind: "other", message: "This key is already added" } };
    const r = await refreshModels(true, k);
    if ("error" in r) return r;
    const entry = {
      id: crypto.randomUUID(),
      label: label.trim() || `Key ${keys.length + 1}`,
      key: k,
      addedAt: Date.now(),
    };
    await store.set({ apiKeys: [...keys, entry] });
    pool.setKeys([...keys, entry]);
    return { ok: true };
  },

  async TEST_KEY({ id }) {
    const entry = pool.keys.find((k) => k.id === id);
    if (!entry) return { error: { kind: "other", message: "Unknown key" } };
    const r = await listModels(entry.key);
    if ("models" in r) {
      pool.record(id, "", { kind: "success" }, 200);
      return { ok: true };
    }
    const c = classify(r.status, r.body);
    pool.record(id, "", c, r.status);
    return { error: { kind: "other", message: "message" in c ? c.message : `HTTP ${r.status}` } };
  },

  async REFRESH_MODELS({ force }) {
    return refreshModels(force);
  },

  async VALIDATE_MODEL({ model }) {
    try {
      await gemini.validateModel(model);
      return { ok: true };
    } catch (e) {
      return { error: toApiError(e) };
    }
  },

  async PARSE_RESUME({ text }) {
    const ctx = await serviceCtx(undefined, "resume");
    if ("error" in ctx) return ctx;
    return { proposed: await parseResume(ctx, text) };
  },

  /** Takes the user to the CAPTCHA in the sender's frame. Not shown: the setting is off, or the helper can't. */
  async CAPTCHA_TAKEOVER({ last }, sender) {
    const tabId = sender.tab?.id;
    if (!settings.captchaTakeover || tabId === undefined) return { shown: false, pointed: false };
    try {
      const { pointed } = await takeOver(tabId, sender.frameId, sender.url, last);
      return { shown: true, pointed };
    } catch (e) {
      console.warn("[AutoApply] CAPTCHA takeover:", (e as Error)?.message);
      return { shown: false, pointed: false };
    }
  },

  async CAPTCHA_DONE(_, sender) {
    await giveBack(sender.tab?.id);
    return { ok: true };
  },

  async CAPTCHA_LOOK(_, sender) {
    const tabId = sender.tab?.id;
    // No frame answering (undefined, or a rejection) is a check that shows something.
    const blank =
      tabId !== undefined && (await chrome.tabs.sendMessage(tabId, { type: "CAPTCHA_BLANK" }).catch(() => false));
    return { blank: !!blank };
  },

  async TAKEOVER_TEST({ restarted }, sender) {
    const tabId = sender.tab?.id;
    if (tabId === undefined) throw new BadRequestError("Open AutoApply's settings in a tab first.");
    if (!restarted) await nativeRestart(sender, "?takeover-restarted");
    try {
      const { pointed, why, ms, wayland } = await takeOver(tabId);
      if (!pointed) throw new TakeoverError("The page was too busy to say where its target is. Test again.");
      if (why) throw new TakeoverError(why);
      return { ms, wayland };
    } catch (e) {
      if (!(e instanceof TakeoverError)) throw e;
      return { error: { kind: "other", message: e.message } };
    } finally {
      await giveBack(tabId);
    }
  },

  /** Asks Claude Code for a tiny reply with the autofill model; success marks Claude set up. */
  async CLAUDE_TEST({ restarted }, sender) {
    if (!restarted) await nativeRestart(sender, "?claude-restarted");
    const t0 = Date.now();
    try {
      const r = await claude.call(
        {
          system: VALIDATION_PROMPT,
          payload: '{"ping":true}',
          schema: VALIDATION_SCHEMA,
          validate: (d) => ValidationZ.parse(d),
          timeoutMs: 30000,
        },
        settings.claude.fill,
      );
      await store.set({ claudeReady: true });
      return { model: r.usedModel, ms: Date.now() - t0 };
    } catch (e) {
      return { error: toApiError(e) };
    }
  },

  /** Claude's REFRESH_MODELS: the models Claude Code offers, so new ones show up without an extension update. */
  async CLAUDE_MODELS({ force }) {
    if (!force && Date.now() - (await store.get("claudeModelsFetchedAt")) < 24 * 3600 * 1000) return { ok: true };
    try {
      await store.set({ claudeModels: await claude.listModels(), claudeModelsFetchedAt: Date.now() });
      return { ok: true };
    } catch (e) {
      return { error: toApiError(e) };
    }
  },

  async IMPORTED({ keyState, recoverInFlight }) {
    // Applied here, not through storage: this worker's next save of its own key states would overwrite them.
    if (keyState) {
      pool.setKeys(await store.get("apiKeys"), keyState);
      persistKeys();
    }
    // Requeued (or recorded) as after a browser restart: no run here is applying to it.
    if (recoverInFlight !== false) await recoverLost();
    return { ok: true };
  },

  ...yoloHandlers,
};

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  const h = handlers[msg?.type] as Handler<Message["type"]> | undefined;
  if (!h) return false;
  ready
    .then(() => h(msg as never, sender))
    .then(sendResponse, (e) => {
      if (!(e instanceof BadRequestError)) console.warn("[AutoApply]", msg.type, (e as Error)?.message);
      sendResponse({ error: toApiError(e) });
    });
  return true;
});

// ---------- browser events ----------
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await ready;
  if (reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("src/options/index.html#/setup") });
  // Menus outlive the worker; made again on each install or update.
  chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({
      id: FILL_FIELD,
      title: "Fill with AutoApply…",
      contexts: ["all"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    }),
  );
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id !== undefined && /^https?:/.test(tab.url ?? "")) void ensureContentScript(tab.id);
  }
});

const FILL_FIELD = "fill-field";
// Fill this field: the frame that was right-clicked holds the field (content/ui/fieldPrompt.ts).
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== FILL_FIELD || tab?.id === undefined) return;
  await sendToTab(tab.id, { type: "PICK_FIELD", via: "menu" }, info.frameId ?? 0);
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  if (command === "fill-page") {
    await ensureContentScript(tab.id);
    await sendToTab(tab.id, { type: "TRIGGER_FILL", force: true });
  } else if (command === FILL_FIELD) {
    await ensureContentScript(tab.id);
    await sendToTab(tab.id, { type: "PICK_FIELD", via: "key" }); // every frame: the focused one answers
  } else if (command === "toggle-overlay") await sendToTab(tab.id, { type: "TOGGLE_OVERLAY" }, 0); // overlay lives in the top frame
});
