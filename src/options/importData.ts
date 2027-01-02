import { z } from "zod";
import { ProfileSchema } from "../shared/profileSchema";
import { SettingsSchema } from "../shared/settings";
import {
  ApiKeyEntrySchema,
  createStorage,
  DocumentMetaSchema,
  LOCAL_SCHEMAS,
  SavedApplicationSchema,
  type LocalKey,
  type LocalValues,
  type SavedApplication,
} from "../shared/storage";
import { AccountBackupSchema, migrateYoloReview, type AccountBackup } from "../shared/yolo";
import { PROFILE_GROUPS, type FieldSpec } from "./profileFields";

/** Browser-specific connections, logs and run state are deliberately excluded. */
export const CARRIED = [
  "modelCatalog",
  "modelListFetchedAt",
  "modelCapabilities",
  "yoloQueue",
  "yoloInFlight",
  "yoloSourceCheck",
  "yoloTabHosts",
  "employerBoards",
  "resumeTextSource",
] as const satisfies LocalKey[];

export const ExportSchema = z.object({
  app: z.literal("autoapply"),
  version: z.literal(1),
  profile: z.unknown(),
  settings: z.unknown(),
  documents: z.array(z.object({ meta: DocumentMetaSchema, base64: z.string() })).optional(),
  apiKeys: z.array(ApiKeyEntrySchema).optional(),
  selectedModel: z.string().nullable(),
  fallbackModel: z.string().nullable(),
  reviewModel: z.string().nullable().optional(),
  yolo: z.unknown().optional(),
  applications: z.unknown().optional(),
  local: z.record(z.string(), z.unknown()).optional(),
  tailorResume: z
    .object({
      info: LOCAL_SCHEMAS.tailorResume.unwrap(),
      tex: z.string(),
      pdf: z.string(),
      fallbackPdf: z.string().optional(),
    })
    .nullable()
    .optional(),
  /** Site accounts by vault key, decrypted. */
  accounts: z.record(z.string(), AccountBackupSchema).optional(),
  /** Gmail's refresh token, decrypted; it works with the client ID and secret in `yolo`. */
  gmail: z.string().optional(),
  /** Each application's answers and files, by application key. */
  saved: z.record(z.string(), SavedApplicationSchema).optional(),
});
export type Export = z.infer<typeof ExportSchema>;
type Storage = ReturnType<typeof createStorage>;
const IMPORT_KEYS = [
  "profile",
  "settings",
  "documentsIndex",
  "apiKeys",
  "selectedModel",
  "fallbackModel",
  "reviewModel",
  "yolo",
  "applications",
  "keyState",
  "yoloState",
  "tailorResume",
  "resumeTexts",
  "savedIndex",
  "vault",
  "accountState",
  "gmailRefresh",
  ...CARRIED,
] as const;
type Values = Pick<LocalValues, (typeof IMPORT_KEYS)[number]>;
type Document = NonNullable<Export["documents"]>[number];

export interface ImportSnapshot {
  values: Values;
  documents: Document[];
  tailorResume: Export["tailorResume"];
  /** What is kept here for the applications asked for. */
  saved: Record<string, SavedApplication | null>;
}

export interface ImportChange {
  id: string;
  key: LocalKey;
  path: string[];
  page: string;
  section: string;
  label: string;
  before: unknown;
  after: unknown;
  kind: "value" | "item" | "order" | "document" | "tailor" | "saved";
  collection?: string;
  oldIndex?: number;
  newIndex?: number;
}
interface Collection {
  id: string;
  key: LocalKey;
  path: string[];
  before: unknown[];
  after: unknown[];
  /** Incoming index → existing index; null is a new entry. */
  matches: (number | null)[];
}
export interface ImportPlan {
  changes: ImportChange[];
  collections: Collection[];
  snapshot: ImportSnapshot;
  /** Sites whose login in the file is skipped, as this browser has its own. */
  skippedLogins: string[];
}

/** `savedKeys`: the applications whose saved answers and files to read, as they can be large. */
export async function readImportSnapshot(store: Storage, savedKeys: string[] = []): Promise<ImportSnapshot> {
  const values = await store.getMany([...IMPORT_KEYS]);
  const documents = await Promise.all(
    values.documentsIndex.map(async (meta) => ({
      meta,
      base64: (await store.getDoc(meta.id)) ?? "",
    })),
  );
  const info = values.tailorResume;
  const tailorResume = info && {
    info,
    tex: (await store.getDoc("tailor-tex")) ?? "",
    pdf: (await store.getDoc("tailor-pdf")) ?? "",
    fallbackPdf: (await store.getDoc("tailor-fallback-pdf")) ?? undefined,
  };
  const saved = Object.fromEntries(
    await Promise.all(savedKeys.map(async (k) => [k, await store.getSaved(k)] as const)),
  );
  return { values, documents, tailorResume, saved };
}

export function equalImportValues(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.keys(a),
    right = Object.keys(b);
  return (
    left.length === right.length &&
    left.every(
      (k) =>
        Object.hasOwn(b, k) && equalImportValues((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const valueAt = (v: unknown, path: string[]): unknown =>
  path.reduce<unknown>((part, key) => (object(part) && Object.hasOwn(part, key) ? part[key] : undefined), v);
function put(target: Record<string, unknown>, path: string[], value: unknown) {
  let part = target;
  for (const k of path.slice(0, -1)) {
    if (!Object.hasOwn(part, k) || !object(part[k]))
      Object.defineProperty(part, k, { value: {}, writable: true, enumerable: true, configurable: true });
    part = part[k] as Record<string, unknown>;
  }
  const last = path.at(-1)!;
  if (value === undefined) delete part[last];
  else
    Object.defineProperty(part, last, {
      value: structuredClone(value),
      writable: true,
      enumerable: true,
      configurable: true,
    });
}

export const importLabel = (s: string): string =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
/** Profile fields by path, as the Profile page names them. */
export const profileFields = new Map<string, { section: string; label: string }>();
for (const group of PROFILE_GROUPS) {
  const add = (field: FieldSpec) => {
    profileFields.set(field.path, { section: group.title, label: field.label });
    if (field.extra) add(field.extra);
  };
  for (const item of group.items) {
    if ("card" in item) profileFields.set(item.path, { section: group.title, label: `${item.title} entries` });
    else add(item);
  }
}

/** Page and subsection names mirror the settings UI, including settings stored on a different storage key. */
export const SETTINGS_GROUPS: [string, string, string[]][] = [
  ["Profile", "Essay guidance", ["essayDefaultWords"]],
  ["Documents", "Cover letters", ["coverLetterDefaultWords", "coverLetterOnePage"]],
  ["Documents", "AI tailoring", ["tailorPrompt", "tailorOnePage"]],
  ["AI", "Provider", ["aiProvider", "geminiFill"]],
  ["AI", "Models", ["claude"]],
  ["Autofill", "Filling", ["overwritePrefilled", "reviewFills", "postingRequests", "showBadges", "learnPrompts"]],
  ["Autofill", "Documents and essays", ["resumeUpload", "coverLetterPdfs", "draftEssays"]],
  ["Autofill", "Consents", ["autoAcceptAcknowledgements", "optionalConsents"]],
  ["Autofill", "Sites and CAPTCHAs", ["excludedHosts", "captchaTakeover"]],
  ["Autofill", "Advanced", ["maxFieldsPerRequest", "requestTimeoutMs", "reviewTimeoutMs", "maxConcurrentRequests"]],
];
export const YOLO_GROUPS: [string, string[]][] = [
  ["Schedule", ["enabled", "intervalMin", "batchSize"]],
  [
    "Jobs to find",
    [
      "queries",
      "locations",
      "remoteOk",
      "postedWithinDays",
      "excludeTitleWords",
      "skipCompanies",
      "skipOutsideAvailability",
      "partialAvailability",
      "aiRelevanceCheck",
      "unclearTitles",
      "skipIneligible",
    ],
  ],
  ["Where to look", ["boards", "feeds", "jobright", "careerSites"]],
  ["Queue order", ["queueSort", "addedPlacement", "queueBySource", "sourceOrder"]],
  [
    "Filling applications",
    ["resumeUpload", "optionalCoverLetters", "aiPledges", "reviewFills", "postingRequests", "aiNavigation"],
  ],
  ["Review before submission", ["submissionReview"]],
  ["Accounts and email", ["email", "emailCodes", "verifyLinks", "gmailClientId", "gmailClientSecret"]],
  ["Advanced", ["tabFallback", "realInput", "reapplyManual", "warnOnYoloApplied"]],
];
export const LABELS: Record<string, string> = {
  "settings.overwritePrefilled": "Overwrite pre-filled fields",
  "settings.autoAcceptAcknowledgements": "Auto-accept required consents",
  "settings.optionalConsents": "Optional consents",
  "settings.coverLetterPdfs": "Write cover letters",
  "settings.draftEssays": "Draft essays with AI",
  "settings.resumeUpload": "Upload résumés",
  "settings.reviewFills": "Double-check answers with AI",
  "settings.postingRequests": "Follow instructions in the job posting",
  "settings.showBadges": "Highlight fields on the page",
  "settings.learnPrompts": "Offer to save my answers",
  "settings.maxFieldsPerRequest": "Fields per AI request",
  "settings.maxConcurrentRequests": "Parallel AI requests",
  "settings.requestTimeoutMs": "AI request timeout (ms)",
  "settings.reviewTimeoutMs": "AI review timeout (ms)",
  "settings.excludedHosts": "Excluded sites",
  "settings.captchaTakeover": "Click CAPTCHAs for me",
  "settings.essayDefaultWords": "Essay length (words)",
  "settings.coverLetterDefaultWords": "Cover letter length (words)",
  "settings.coverLetterOnePage": "Keep generated cover letters to one page",
  "settings.tailorOnePage": "Keep the tailored résumé to one page",
  "yolo.enabled": "Turn YOLO off after import",
  "yolo.intervalMin": "Run a batch every (minutes)",
  "yolo.batchSize": "Applications per batch",
  "yoloState.batchJobs": "Jobs attempted",
  "yolo.queries": "Search queries",
  "yolo.locations": "Locations",
  "yolo.skipCompanies": "Skip companies",
  "yolo.postedWithinDays": "Posted within (days)",
  "yolo.remoteOk": "Include remote jobs",
  "yolo.excludeTitleWords": "Skip titles with",
  "yolo.skipOutsideAvailability": "Skip jobs outside my availability",
  "yolo.partialAvailability": "Jobs that partly fit my availability",
  "yolo.aiRelevanceCheck": "Check job titles with AI",
  "yolo.unclearTitles": "Jobs with unclear titles",
  "yolo.skipIneligible": "Skip jobs I’m not eligible for",
  "yolo.feeds": "GitHub job lists",
  "yolo.careerSites": "Company career sites",
  "yolo.boards": "Job boards",
  "yolo.queueSort": "Apply order",
  "yolo.addedPlacement": "Jobs you queue",
  "yolo.queueBySource": "Rank by source first",
  "yolo.sourceOrder": "Source order",
  "yolo.realInput": "Human-like input on bot-checked pages",
  "yolo.gmailClientId": "Gmail OAuth client ID",
  "yolo.gmailClientSecret": "Gmail OAuth client secret",
  "yolo.email": "YOLO email",
  "yolo.emailCodes": "Use emailed access codes",
  "yolo.verifyLinks": "Open emailed verification links",
  "yolo.tabFallback": "Retry in a background tab",
  "yolo.optionalCoverLetters": "Write optional cover letters",
  "yolo.resumeUpload": "Upload résumés",
  "yolo.reviewFills": "Double-check answers with AI",
  "yolo.aiNavigation": "Use AI navigation when stuck",
  "yolo.postingRequests": "Follow instructions in the job posting",
  "yolo.aiPledges": "Promises that no AI was used",
  "yolo.reapplyManual": "Re-apply to jobs I submitted myself",
  "yolo.warnOnYoloApplied": "Warn me on jobs already applied to",
};
function location(key: LocalKey, path: string[]): { page: string; section: string; label: string } {
  const first = path[0] ?? "";
  const label = LABELS[`${key}.${path.join(".")}`] ?? path.map(importLabel).join(" › ");
  if (key === "profile") {
    if (first === "resumeText") return { page: "Documents", section: "Résumé text", label: "Résumé text" };
    if (first === "learnedAnswers") return { page: "Saved Answers", section: "Saved answers", label: "Saved answer" };
    if (path.join(".") === "essayGuidance.coverLetterTemplate")
      return { page: "Documents", section: "Cover letters", label: "Cover letter template" };
    if (first === "skills" && path[1] === "experience" && path[2])
      return { page: "Profile", section: "Skills", label: `Experience with ${path[2]}` };
    const field = profileFields.get(path.join("."));
    return { page: "Profile", section: field?.section ?? importLabel(first), label: field?.label ?? label };
  }
  if (key === "settings") {
    const group = SETTINGS_GROUPS.find(([, , keys]) => keys.includes(first));
    return { page: group?.[0] ?? "Autofill", section: group?.[1] ?? "Advanced", label };
  }
  if (key === "yolo")
    return {
      page: "YOLO Mode",
      section: YOLO_GROUPS.find(([, keys]) => keys.includes(first))?.[0] ?? "Advanced",
      label,
    };
  const groups: Partial<Record<LocalKey, [string, string, string]>> = {
    documentsIndex: ["Documents", "Upload", "Document"],
    tailorResume: ["Documents", "Résumé for AI tailoring (.tex)", "AI tailoring résumé and fallback PDF"],
    resumeTextSource: ["Documents", "Résumé text", "Extract from"],
    apiKeys: ["AI", "API keys", "API key"],
    keyState: ["AI", "API key status", "Key status"],
    selectedModel: ["AI", "Model", "Selected model"],
    fallbackModel: ["AI", "Model", "Fallback model"],
    reviewModel: ["AI", "Model", "Review model"],
    modelCatalog: ["AI", "Model caches", "Model catalog"],
    modelListFetchedAt: ["AI", "Model caches", "Model list last fetched"],
    modelCapabilities: ["AI", "Model caches", "Model capabilities"],
    applications: ["Applications", "Application history", "Application"],
    yoloQueue: ["Applications", "Queued jobs", "Queued job"],
    yoloInFlight: ["Applications", "Queued jobs", "Interrupted job (recovered into the queue or history)"],
    yoloState: ["Applications", "Current batch", "Current batch"],
    yoloSourceCheck: ["Applications", "Source check", "Source check"],
    yoloTabHosts: ["YOLO Mode", "Advanced", "Sites needing a background tab"],
    employerBoards: ["YOLO Mode", "Where to look", "Company board lookups"],
    savedIndex: ["Applications", "Saved answers and files", "Saved answers and files"],
    vault: ["YOLO Mode", "Accounts and email", "Site account"],
    gmailRefresh: ["YOLO Mode", "Accounts and email", "Gmail connection"],
  };
  const group = groups[key] ?? ["Data", "Other data", importLabel(key)];
  return { page: group[0], section: group[1], label: path.length ? `${group[2]} › ${label}` : group[2] };
}

function entryIdentity(value: unknown): string | undefined {
  if (!object(value)) return undefined;
  const v = object(value.meta) ? value.meta : value;
  if (typeof v.id === "string") return `id:${v.id}`;
  if (typeof v.key === "string") return `key:${v.key}`;
  for (const fields of [
    // Before company and title, which two references can share.
    ["name"],
    ["school", "degree"],
    ["company", "title"],
    ["organization", "role"],
    ["country"],
    ["language"],
    ["url"],
  ]) {
    if (fields.every((f) => typeof v[f] === "string" && v[f])) return JSON.stringify(fields.map((f) => v[f]));
  }
  return undefined;
}
export function importEntryLabel(value: unknown): string {
  if (!object(value)) return String(value ?? "");
  const v = object(value.meta) ? value.meta : value;
  return (
    [
      v.label,
      v.fileName,
      v.question,
      v.school,
      v.name,
      v.language,
      v.country,
      [v.title ?? v.role, v.company ?? v.organization].filter(Boolean).join(" · "),
      v.url,
      v.id,
    ].find((x): x is string => typeof x === "string" && !!x) ?? "Entry"
  );
}

export function buildImportPlan(data: Export, snapshot: ImportSnapshot): ImportPlan {
  const plan: ImportPlan = { changes: [], collections: [], snapshot, skippedLogins: [] };
  const add = (key: LocalKey, path: string[], before: unknown, after: unknown, extra: Partial<ImportChange> = {}) => {
    if (equalImportValues(before, after) && extra.kind !== "order") return;
    plan.changes.push({
      id: JSON.stringify([key, path, extra.kind ?? "value", extra.oldIndex, extra.newIndex]),
      key,
      path,
      before,
      after,
      kind: "value",
      ...location(key, path),
      ...extra,
    });
  };
  const collection = (key: LocalKey, path: string[], before: unknown[], after: unknown[], documents = false) => {
    const id = JSON.stringify([key, path]);
    const unused = new Set(before.map((_, i) => i));
    const exact = new Map<string, number[]>();
    const identities = new Map<string, number[]>();
    const indexValue = (map: Map<string, number[]>, key: string, index: number) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(index);
    };
    for (let i = before.length - 1; i >= 0; i--) {
      const signature = JSON.stringify(before[i]);
      indexValue(exact, signature, i);
      const identity = entryIdentity(before[i]);
      if (identity !== undefined) indexValue(identities, identity, i);
    }
    const take = (bucket: number[] | undefined) => {
      while (bucket?.length) {
        const index = bucket.pop()!;
        if (unused.has(index)) return index;
      }
      return undefined;
    };
    const matches = after.map((value) => {
      let index = take(exact.get(JSON.stringify(value)));
      const identity = entryIdentity(value);
      if (index === undefined && identity !== undefined) index = take(identities.get(identity));
      if (index === undefined) return null;
      unused.delete(index);
      return index;
    });
    plan.collections.push({ id, key, path, before, after, matches });
    for (let i = 0; i < after.length; i++) {
      const oldIndex = matches[i] ?? undefined;
      add(key, path, oldIndex === undefined ? undefined : before[oldIndex], after[i], {
        kind: documents ? "document" : "item",
        collection: id,
        oldIndex,
        newIndex: i,
        label: object(after[i])
          ? importEntryLabel(after[i])
          : `${location(key, path).label}: ${importEntryLabel(after[i])}`,
      });
    }
    for (const i of unused)
      add(key, path, before[i], undefined, {
        kind: documents ? "document" : "item",
        collection: id,
        oldIndex: i,
        label: object(before[i])
          ? importEntryLabel(before[i])
          : `${location(key, path).label}: ${importEntryLabel(before[i])}`,
      });
    // Entry selection and order are independent. Keeping an entry never silently deletes it when importing order.
    const natural = [
      ...before.map((_, i) => i).filter((i) => !unused.has(i)),
      ...matches.flatMap((i, j) => (i === null ? [`new:${j}`] : [])),
    ];
    const incoming = matches.map((i, j) => i ?? `new:${j}`);
    if (!equalImportValues(natural, incoming))
      add(key, path, before.map(importEntryLabel), after.map(importEntryLabel), {
        kind: "order",
        collection: id,
        label: `${location(key, path).label}: list order`,
      });
  };
  const walk = (key: LocalKey, before: unknown, after: unknown, path: string[] = []) => {
    if (equalImportValues(before, after)) return;
    if (Array.isArray(after) || Array.isArray(before)) {
      collection(key, path, Array.isArray(before) ? before : [], Array.isArray(after) ? after : []);
    } else if (object(before) && object(after)) {
      for (const name of new Set([...Object.keys(before), ...Object.keys(after)]))
        walk(
          key,
          Object.hasOwn(before, name) ? before[name] : undefined,
          Object.hasOwn(after, name) ? after[name] : undefined,
          [...path, name],
        );
    } else add(key, path, before, after);
  };
  const current = snapshot.values;
  walk("profile", current.profile, ProfileSchema.parse(data.profile));
  const settings = SettingsSchema.parse(data.settings);
  walk("settings", current.settings, settings);
  for (const key of ["selectedModel", "fallbackModel", "reviewModel"] as const)
    if (data[key] !== undefined) walk(key, current[key], data[key]);
  const yolo = data.yolo ? { ...migrateYoloReview(data.yolo, settings.reviewFills), enabled: false } : current.yolo;
  walk("yolo", current.yolo, yolo);
  const applications = LOCAL_SCHEMAS.applications.parse(data.applications);
  if (data.applications) walk("applications", current.applications, applications);
  for (const a of applications) {
    const saved = data.saved?.[a.key];
    if (saved)
      add("savedIndex", [a.key], snapshot.saved[a.key], saved, {
        kind: "saved",
        label: `Saved responses: ${importEntryLabel(a)}`,
      });
  }
  for (const [site, account] of Object.entries(data.accounts ?? {})) {
    // Kept, as importAccounts (background/yolo/accounts.ts) does: the file's password may be from before a reset.
    if (current.vault[site]) {
      if (account.login) plan.skippedLogins.push(site);
      continue;
    }
    const state = current.accountState[site];
    add("vault", [site], state && { state }, account, { label: site });
  }
  // A connection that works is kept, unless the file's client ID is another: a token works only with its own.
  if (data.gmail && (!current.yoloState.gmailConnected || yolo.gmailClientId !== current.yolo.gmailClientId))
    add("gmailRefresh", [], current.gmailRefresh && "Saved connection", data.gmail);
  if (data.apiKeys) walk("apiKeys", current.apiKeys, data.apiKeys);
  for (const key of [...CARRIED, ...(data.apiKeys ? ["keyState" as const] : [])])
    if (data.local && Object.hasOwn(data.local, key)) {
      const next = LOCAL_SCHEMAS[key].parse(data.local[key]);
      // Runtime records are selected together so a partial source check or interrupted job can't be malformed.
      if (key === "yoloSourceCheck" || key === "yoloInFlight") add(key, [], current[key], next);
      else walk(key, current[key], next);
    }
  if (data.local?.yoloState) {
    const { batchAt, batchJobs, queueOnlyBatch } = LOCAL_SCHEMAS.yoloState.parse(data.local.yoloState);
    walk(
      "yoloState",
      { batchAt: current.yoloState.batchAt, queueOnlyBatch: current.yoloState.queueOnlyBatch },
      { batchAt, queueOnlyBatch },
    );
    // One change, not one per job.
    add("yoloState", ["batchJobs"], current.yoloState.batchJobs, batchJobs);
  }
  if (data.documents) collection("documentsIndex", [], snapshot.documents, data.documents, true);
  if (data.tailorResume !== undefined) {
    const incoming = data.tailorResume;
    const after = incoming && {
      ...incoming,
      info: incoming.info && {
        ...incoming.info,
        fallback: incoming.fallbackPdf ? incoming.info.fallback : null,
      },
    };
    add("tailorResume", [], snapshot.tailorResume, after, { kind: "tailor" });
  }
  return plan;
}

/** Site accounts and the Gmail token: shown masked, and stored by the background, encrypted with this browser's key. */
export const isAccountSecret = (c: ImportChange) => c.key === "vault" || c.key === "gmailRefresh";

/** The selected ones, for the background (YOLO_IMPORT_SECRETS). */
export function selectedSecrets(plan: ImportPlan, selected: ReadonlySet<string>) {
  const picked = plan.changes.filter((c) => selected.has(c.id));
  return {
    accounts: Object.fromEntries(
      picked.filter((c) => c.key === "vault").map((c) => [c.path[0], c.after as AccountBackup]),
    ),
    gmail: picked.find((c) => c.key === "gmailRefresh")?.after as string | undefined,
  };
}

/** Importing any YOLO preference also stops YOLO, as the original importer did. Show that coupled change. */
export function importSelection(plan: ImportPlan, selected: ReadonlySet<string>): Set<string> {
  const result = new Set(selected);
  if (plan.changes.some((c) => c.key === "yolo" && result.has(c.id))) {
    const off = plan.changes.find((c) => c.key === "yolo" && c.path[0] === "enabled");
    if (off) result.add(off.id);
  }
  return result;
}

function applyCollection(c: Collection, changes: ImportChange[]): unknown[] {
  const items = new Map<number | string, unknown>(c.before.map((v, i) => [i, structuredClone(v)]));
  for (const change of changes.filter((v) => v.kind !== "order")) {
    const id = change.oldIndex ?? `new:${change.newIndex}`;
    if (change.after === undefined) items.delete(id);
    else items.set(id, structuredClone(change.after));
  }
  const order = changes.some((v) => v.kind === "order")
    ? [...c.matches.map((i, j) => i ?? `new:${j}`), ...items.keys()]
    : [...items.keys()];
  return [...new Set(order)].filter((id) => items.has(id)).map((id) => items.get(id));
}

/** Check affected fields, lists and files. Concurrent edits to unchecked fields are preserved from the latest read. */
export function importSnapshotChanged(
  plan: ImportPlan,
  selected: ReadonlySet<string>,
  latest: ImportSnapshot,
): boolean {
  const choices = importSelection(plan, selected);
  const changes = plan.changes.filter((c) => choices.has(c.id));
  const fields = new Map(changes.map((c) => [JSON.stringify([c.key, c.path]), c]));
  return (
    [...fields.values()].some(
      (c) =>
        !equalImportValues(
          valueAt(plan.snapshot.values[c.key as keyof Values], c.path),
          valueAt(latest.values[c.key as keyof Values], c.path),
        ),
    ) ||
    (changes.some((c) => c.key === "yolo") && plan.snapshot.values.yolo.enabled !== latest.values.yolo.enabled) ||
    (changes.some((c) => c.key === "documentsIndex") &&
      !equalImportValues(plan.snapshot.documents, latest.documents)) ||
    (changes.some((c) => c.kind === "tailor") && !equalImportValues(plan.snapshot.tailorResume, latest.tailorResume)) ||
    changes.some(
      (c) => c.kind === "saved" && !equalImportValues(plan.snapshot.saved[c.path[0]], latest.saved[c.path[0]]),
    )
  );
}

/**
 * All validation and selection happen before the first write. Unselected roots and document blobs are untouched, and
 * site accounts and the Gmail token are left to the background (selectedSecrets).
 */
export async function applyImportPlan(
  plan: ImportPlan,
  selected: ReadonlySet<string>,
  store: Storage,
): Promise<Partial<LocalValues>> {
  const choices = importSelection(plan, selected);
  const changes = plan.changes.filter((c) => choices.has(c.id) && !isAccountSecret(c));
  if (!changes.length) return {};
  const saved = changes.filter((c) => c.kind === "saved");
  const latest = await readImportSnapshot(
    store,
    saved.map((c) => c.path[0]),
  );
  if (importSnapshotChanged(plan, choices, latest))
    throw new Error("Your data changed while you were reviewing. Reload the file to review the latest values.");
  const next: Record<string, unknown> = {};
  for (const c of changes)
    if (!Object.hasOwn(next, c.key)) next[c.key] = structuredClone(latest.values[c.key as keyof Values]);
  for (const c of changes.filter((v) => !v.collection && v.kind !== "tailor")) {
    // The index holds each record's size (background savedStore.ts); the record is written below.
    const after = c.kind === "saved" ? JSON.stringify(c.after).length : c.after;
    if (c.path.length) put(next[c.key] as Record<string, unknown>, c.path, after);
    else next[c.key] = structuredClone(after);
  }
  let documents: Document[] | undefined;
  for (const c of plan.collections) {
    const picked = changes.filter((v) => v.collection === c.id);
    if (!picked.length) continue;
    const value = applyCollection(c, picked);
    if (c.key === "documentsIndex") {
      documents = value as Document[];
      next.documentsIndex = documents.map((d) => d.meta);
    } else if (c.path.length) put(next[c.key] as Record<string, unknown>, c.path, value);
    else next[c.key] = value;
  }
  if (next.yolo) (next.yolo as LocalValues["yolo"]).enabled = false;
  const tailor = changes.find((c) => c.kind === "tailor");
  const tailorData = tailor?.after as Export["tailorResume"];
  if (tailor) next.tailorResume = tailorData?.info ?? null;
  if (next.keyState) {
    const ids = new Set(((next.apiKeys ?? latest.values.apiKeys) as LocalValues["apiKeys"]).map((k) => k.id));
    if (changes.some((c) => c.key === "keyState" && c.after !== undefined && !ids.has(c.path[0])))
      throw new Error("Select the matching API key before importing its status.");
  }
  if (saved.length) {
    const apps = (next.applications ?? latest.values.applications) as LocalValues["applications"];
    const keys = new Set(apps.map((a) => a.key));
    if (saved.some((c) => !keys.has(c.path[0])))
      throw new Error("Select the matching application before importing its saved responses.");
  }
  if (documents) {
    if (documents.some((d) => ["tailor-tex", "tailor-pdf", "tailor-fallback-pdf"].includes(d.meta.id)))
      throw new Error("A document in this file uses a reserved résumé ID. Choose a different export file.");
    if (documents.filter((d) => d.meta.isPrimaryResume).length > 1)
      throw new Error(
        "This selection keeps more than one primary résumé. Include the replacement or removal of the current primary résumé.",
      );
    if (new Set(documents.map((d) => d.meta.id)).size !== documents.length)
      throw new Error("Documents in this file have duplicate IDs. Choose a file with unique document IDs.");
  }
  // Validate before changing any files. Reuse the existing schemas and migrations.
  for (const key of Object.keys(next) as LocalKey[]) next[key] = LOCAL_SCHEMAS[key].parse(next[key]);
  const writes: Record<string, unknown> = { ...next };
  for (const c of saved) writes[`saved:${c.path[0]}`] = c.after;
  const remove = new Set<string>();
  if (documents) {
    const texts = Object.fromEntries(
      Object.entries(latest.values.resumeTexts).filter(([id]) => {
        const old = latest.documents.find((d) => d.meta.id === id);
        const next = documents.find((d) => d.meta.id === id);
        return old && next && old.base64 === next.base64 && next.meta.kind === "resume";
      }),
    );
    if (!equalImportValues(texts, latest.values.resumeTexts)) writes.resumeTexts = texts;
    for (const old of latest.documents) if (!documents.some((d) => d.meta.id === old.meta.id)) remove.add(old.meta.id);
    for (const d of documents) {
      const old = latest.documents.find((v) => v.meta.id === d.meta.id);
      if (!old || old.base64 !== d.base64) writes[`doc:${d.meta.id}`] = { base64: d.base64 };
    }
  }
  if (tailor) {
    for (const id of ["tailor-tex", "tailor-pdf", "tailor-fallback-pdf"]) remove.add(id);
    if (tailorData) {
      writes["doc:tailor-tex"] = { base64: tailorData.tex };
      writes["doc:tailor-pdf"] = { base64: tailorData.pdf };
      remove.delete("tailor-tex");
      remove.delete("tailor-pdf");
      if (tailorData.fallbackPdf) {
        writes["doc:tailor-fallback-pdf"] = { base64: tailorData.fallbackPdf };
        remove.delete("tailor-fallback-pdf");
      }
    }
  }
  // Metadata and binary contents commit together; cleanup only removes blobs no longer referenced by the index.
  await store.set(writes as Partial<LocalValues>);
  await Promise.all([...remove].map((id) => store.removeDoc(id).catch(() => undefined)));
  return next as Partial<LocalValues>;
}
