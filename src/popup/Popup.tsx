import { useEffect, useRef, useState } from "preact/hooks";
import {
  canRunIn,
  ensureContentScript,
  isErr,
  send,
  siteUrl,
  type AiStatusResponse,
  type MadeDoc,
  type MadeDocKind,
  type Responses,
} from "../shared/messages";
import { Icon } from "../shared/icons";
import type { YoloStatus } from "../shared/yolo";

/** The YOLO card's text while it's on: what YOLO is doing, the job it's on, then the rest, a line each. */
export function yoloLines(y: YoloStatus): { status: string; job: string; details: string[] } {
  const line = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");
  const attempted = y.batchSize ? `${y.attemptedBatch} of ${y.batchSize} attempted` : "";
  const results =
    !!y.attemptedBatch && `${y.submittedBatch} submitted${y.reviewBatch ? `, ${y.reviewBatch} to review` : ""}`;
  const batch = line(attempted, results);
  // The batch's next job, unless the one running is outside it (or the batch size was lowered meanwhile).
  const nth = !y.resumedRun && y.attemptedBatch < y.batchSize && `Applying ${y.attemptedBatch + 1} of ${y.batchSize}`;
  const next =
    !!y.nextCheckAt && `next batch at ${new Date(y.nextCheckAt).toLocaleTimeString([], { timeStyle: "short" })}`;
  const counts = line(
    !!y.pendingReviews && `${y.pendingReviews} awaiting your review`,
    !!y.queued && `${y.queued} queued`,
    !!y.blocked && `${y.blocked} blocked`,
  );
  // Of every batch, unlike the line above them. Then a notice that isn't what holds YOLO up.
  const totals = [counts && `Total: ${counts}`, y.paused !== y.pauseReason ? y.paused : ""];
  const which = y.queueOnlyBatch ? "batch (queued jobs)" : "batch";
  const text = {
    applying: {
      status: y.tabRun ? "Applying to a job tab" : nth ? line(nth, results) : line("Applying now", attempted),
      job: y.running ?? "Starting the next job",
      details: [y.queueOnlyBatch ? "Queued jobs only this batch" : "", ...totals],
    },
    finding: { status: line("Finding jobs", attempted), job: "", details: [...totals] },
    paused: {
      status: line("Paused", next),
      job: "",
      details: [y.pauseReason, batch && `This ${which}: ${batch}`, ...totals],
    },
    waiting: {
      status: line("Waiting", next),
      job: "",
      details: [batch && `Last ${which}: ${batch}`, ...totals],
    },
  }[y.phase];
  return { ...text, details: text.details.filter(Boolean) };
}

function YoloProgress({ yolo }: { yolo: YoloStatus }) {
  const { status, job, details } = yoloLines(yolo);
  return (
    <>
      <span class={`yolo-status ${yolo.phase}`}>{status}</span>
      {job && (
        <span class="yolo-job" title={job}>
          {job}
        </span>
      )}
      {details.map((d) => (
        <span class="yolo-detail">{d}</span>
      ))}
    </>
  );
}

/** The job-tabs run's progress, or what the button does. */
export function tabsText(y: YoloStatus): string {
  const left = (y.tabJobs ?? 0) + (y.tabRun ? 1 : 0);
  if (!left) return "Submits an application to each job open in this window, one at a time.";
  return [
    y.tabRun && y.running ? `Applying: ${y.running}` : "",
    `${left} job tab${left === 1 ? "" : "s"} left`,
    y.tabRun ? "" : y.paused,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Skipped job tabs listed in full; the rest go in a tooltip, so the popup stays under its 600px height cap. */
const SKIPPED_SHOWN = 2;

const openOptions = (hash: string) =>
  void chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/index.html#${hash}`) });

/** The header's icons, each named by its tooltip. */
const LINKS = [
  ["profile", "Edit profile", () => openOptions("/profile/personal")],
  ["applications", "Applications", () => openOptions("/applications")],
  ["guide", "Guide", () => openOptions("/guide")],
  ["settings", "Settings", () => void chrome.runtime.openOptionsPage()],
] as const;

/** Saves a made document to Downloads; false when it's no longer kept (the browser restarted). */
async function download(id: string): Promise<boolean> {
  const d = await send({ type: "GET_DOCUMENT", id }).catch(() => null);
  if (!d) return false;
  const bytes = Uint8Array.from(atob(d.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: d.meta.mimeType }));
  Object.assign(document.createElement("a"), { href: url, download: d.meta.fileName }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

const DOC_NAMES: [MadeDocKind, string][] = [
  ["resume", "résumé"],
  ["cover_letter", "cover letter"],
];

/** Generate a résumé or cover letter for the tab's job, to attach by hand where autofill can't. */
function MakeDocs({ tabId, canRun }: { tabId: number; canRun: boolean }) {
  const [made, setMade] = useState<Responses["MADE_DOCS"] | null>(null);
  const [gone, setGone] = useState<Partial<Record<MadeDocKind, boolean>>>({});
  const set = (kind: MadeDocKind, d: MadeDoc | undefined) => setMade((m) => m && { ...m, [kind]: d });
  /** Each kind's latest press: a reply to an earlier one (since cancelled) is dropped. */
  const presses = useRef<Partial<Record<MadeDocKind, number>>>({});

  useEffect(() => {
    const load = () => void send({ type: "MADE_DOCS", tabId }).then(setMade, () => undefined);
    load();
    // Made in the background: a popup reopened mid-make sees it finish.
    const keys = [`madeResume:${tabId}`, `madeLetter:${tabId}`];
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) =>
      area === "session" && keys.some((k) => k in changes) && load();
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [tabId]);

  const make = async (kind: MadeDocKind) => {
    const prev = made?.[kind];
    const press = (presses.current[kind] = (presses.current[kind] ?? 0) + 1);
    // Pressed while it's being made: cancel, as though never asked for.
    if (prev && "pending" in prev) {
      set(kind, undefined);
      await send({ type: "CANCEL_DOC", tabId, kind }).catch(() => undefined);
      return;
    }
    set(kind, { pending: Date.now() });
    setGone((g) => ({ ...g, [kind]: false }));
    try {
      await ensureContentScript(tabId);
      // A second press asks for a new résumé (or retries a failed one): the first is kept for the job, for fills.
      const r = await send({ type: "MAKE_DOC", tabId, kind, fresh: !!prev });
      if (!r || presses.current[kind] !== press) return;
      set(kind, r);
      if ("meta" in r) await download(r.meta.id);
    } catch {
      if (presses.current[kind] !== press) return;
      set(kind, { error: { kind: "other", message: "Couldn't reach AutoApply. Please try again." } });
    }
  };

  if (!made) return null;
  return (
    <div class="make-docs">
      <div class="tabs-row">
        {DOC_NAMES.map(([kind, name]) => {
          const d = made[kind];
          const pending = !!d && "pending" in d;
          return (
            <button
              type="button"
              class="btn"
              onClick={() => void make(kind)}
              disabled={!pending && (!canRun || (kind === "resume" && !made.tailorReady))}
              aria-busy={pending}
            >
              {pending ? `Cancel ${name}` : `${d && "meta" in d ? "Regenerate" : "Generate"} ${name}`}
            </button>
          );
        })}
      </div>
      {/* Once one is made, its file line says the rest. */}
      {!made.resume && !made.cover_letter && <p class="help">Tailored to this job and downloaded for you to attach.</p>}
      {!made.tailorReady && (
        <p class="help">
          To generate résumés,{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              openOptions("/documents");
            }}
          >
            upload a LaTeX résumé
          </a>{" "}
          in Documents.
        </p>
      )}
      {DOC_NAMES.map(([kind, name]) => {
        const d = made[kind];
        if (!d) return null;
        if ("pending" in d)
          return (
            <p class="help" role="status">
              Writing {name}… Press Cancel to stop.
            </p>
          );
        if ("error" in d)
          return (
            <p class="err" role="alert">
              {d.error.message}
            </p>
          );
        return (
          <p class="help made-doc" role="status">
            <a
              href="#"
              title="Download again"
              onClick={(e) => {
                e.preventDefault();
                void download(d.meta.id).then((ok) => setGone((g) => ({ ...g, [kind]: !ok })));
              }}
            >
              {d.meta.fileName}
            </a>{" "}
            · {gone[kind] ? "No longer available: generate it again." : d.note}
          </p>
        );
      })}
    </div>
  );
}

export function Popup() {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  /** Whether AutoApply can run in the tab; null until known. */
  const [canRun, setCanRun] = useState<boolean | null>(null);
  const [info, setInfo] = useState<AiStatusResponse | null>(null);
  const [msg, setMsg] = useState("");
  const [yolo, setYolo] = useState<YoloStatus | null>(null);
  const [startingBatch, setStartingBatch] = useState<"discover" | "queue" | null>(null);
  const [batchError, setBatchError] = useState("");
  const [readingTabs, setReadingTabs] = useState(false);
  const [tabsError, setTabsError] = useState("");
  // Kept by the background: a popup closed mid-read shows the read when reopened.
  const reading = readingTabs || !!yolo?.tabsReading;
  const tabsRead = reading ? null : yolo?.tabsRead;
  const tabsResult = tabsRead && !("error" in tabsRead) ? tabsRead : null;
  const tabsFailure = tabsError || (tabsRead && "error" in tabsRead ? tabsRead.error : "");

  const site = tab && siteUrl(tab);
  const pageName = site ? new URL(site).hostname : canRun ? tab?.title || "This page" : "";

  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const turn = ++latest;
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (turn !== latest) return;
      setTab(t ?? null);
      const runs = !!t && (await canRunIn(t));
      if (turn === latest) setCanRun(runs);
    };
    void load();
    // Opened before the tab's next page arrives, the popup follows it there.
    const updated = (_id: number, _change: chrome.tabs.OnUpdatedInfo, t: chrome.tabs.Tab) => {
      if (t.active) void load();
    };
    chrome.tabs.onUpdated.addListener(updated);
    return () => chrome.tabs.onUpdated.removeListener(updated);
  }, []);

  useEffect(() => {
    const loadYolo = () => void send({ type: "YOLO_STATUS" }).then(setYolo);
    loadYolo();
    // Watch key names only; the background supplies the popup's status without exposing raw settings or jobs.
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (
        (area === "local" &&
          ["yolo", "yoloState", "yoloQueue", "yoloSourceCheck", "applications"].some((key) => key in changes)) ||
        (area === "session" && ["yoloTabsRead", "yoloRun"].some((key) => key in changes))
      )
        loadYolo();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);

  const setYoloOn = async (enabled: boolean) => {
    setBatchError("");
    const r = await send({ type: "YOLO_SET", enabled });
    // Turning it on with no résumé for its upload mode is refused.
    setMsg(isErr(r) ? r.error.message : "");
    setYolo(await send({ type: "YOLO_STATUS" }));
  };

  const startBatch = async (queueOnly = false) => {
    if (startingBatch) return;
    setStartingBatch(queueOnly ? "queue" : "discover");
    setBatchError("");
    try {
      const r = await send(queueOnly ? { type: "YOLO_APPLY_QUEUED" } : { type: "YOLO_FORCE_BATCH" });
      if (isErr(r)) setBatchError(r.error.message);
      setYolo(await send({ type: "YOLO_STATUS" }));
    } catch {
      setBatchError("Couldn't start a batch. Please try again.");
    } finally {
      setStartingBatch(null);
    }
  };

  const applyTabs = async () => {
    if (reading || tab?.windowId === undefined) return;
    setReadingTabs(true);
    setTabsError("");
    try {
      // The background keeps the outcome (YOLO_STATUS tabsRead), so the read goes on if the popup closes.
      await send({ type: "YOLO_APPLY_TABS", windowId: tab.windowId });
      setYolo(await send({ type: "YOLO_STATUS" }));
    } catch {
      setTabsError("Couldn't read this window's tabs. Please try again.");
    } finally {
      setReadingTabs(false);
    }
  };

  const stopTabs = async (now: boolean) => {
    await send({ type: "YOLO_TABS_STOP", now });
    setYolo(await send({ type: "YOLO_STATUS" }));
  };

  useEffect(() => {
    const load = () => void send({ type: "AI_STATUS" }).then(setInfo);
    load();
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, []);

  const fill = async () => {
    if (tab?.id === undefined) return;
    try {
      const reachable = await ensureContentScript(tab.id);
      await chrome.tabs.sendMessage(tab.id, { type: "TRIGGER_FILL", force: true });
      setMsg(reachable ? "" : "Part of this page can't be filled until you reload it.");
    } catch {
      setMsg("This page can't be filled (reload it, or it's a browser page).");
    }
  };

  return (
    <div class="popup">
      <header class="popup-head">
        <h1 class="brand">
          <a href="https://github.com/ExxML/AutoApply" target="_blank" rel="noreferrer">
            <img src="/icons/48.png" alt="" width={24} height={24} /> AutoApply
          </a>
        </h1>
        <nav class="links" aria-label="Settings pages">
          {LINKS.map(([icon, name, open]) => (
            <a
              href="#"
              title={name}
              aria-label={name}
              onClick={(e) => {
                e.preventDefault();
                open();
              }}
            >
              <Icon name={icon} />
            </a>
          ))}
        </nav>
      </header>
      <div class="host" title={pageName}>
        {canRun === false ? "AutoApply can't run on this page" : pageName || "\u00a0"}
      </div>
      <div class="meta">
        {!info ? (
          "Checking…"
        ) : info.ready ? (
          "Ready"
        ) : (
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              openOptions("/setup");
            }}
          >
            Finish setup
          </a>
        )}{" "}
        · Model: {info?.model ?? "none"}
        {info?.provider !== "claude" && ` · ${info?.keysTotal ?? 0} keys · ${info?.keysHealthy ?? 0} healthy`}
      </div>
      <button type="button" class="btn primary" onClick={() => void fill()} disabled={!canRun}>
        Fill this page
      </button>
      {msg && <p class="err">{msg}</p>}
      {canRun !== null && tab?.id !== undefined && <MakeDocs tabId={tab.id} canRun={canRun} />}
      {yolo && (
        <button
          type="button"
          // Nothing to search yet: the card leads to setup instead of acting as a switch.
          role={yolo.searches || yolo.enabled ? "switch" : undefined}
          aria-checked={yolo.searches || yolo.enabled ? yolo.enabled : undefined}
          aria-labelledby="yolo-label"
          aria-describedby="yolo-help"
          class={`yolo${yolo.enabled ? " on" : ""}`}
          onClick={() => void (yolo.searches || yolo.enabled ? setYoloOn(!yolo.enabled) : openOptions("/yolo"))}
        >
          <span class="yolo-head">
            <span id="yolo-label">YOLO Mode</span>
            <span class="switch" />
          </span>
          <span id="yolo-help" class="help">
            {!yolo.searches ? (
              "Add a job search query to turn it on"
            ) : yolo.enabled ? (
              <YoloProgress yolo={yolo} />
            ) : (
              "Applies to new jobs from your searches, in the background."
            )}
          </span>
          {yolo.warnings.map((w) => (
            <span class="help err" role="alert">
              {w}
            </span>
          ))}
        </button>
      )}
      {yolo?.enabled && !!yolo.sourceProblems && (
        <p class="help err">
          {yolo.sourceProblems} source{yolo.sourceProblems === 1 ? "" : "s"} had problems at the last check.{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              openOptions("/applications");
            }}
          >
            See report
          </a>
        </p>
      )}
      {yolo && yolo.searches > 0 && (yolo.enabled || yolo.queued > 0) && (
        <div class="yolo-actions">
          <div class="tabs-row">
            {yolo.enabled && (
              <button
                type="button"
                class="btn"
                onClick={() => void startBatch()}
                disabled={!!startingBatch}
                aria-describedby="force-batch-help"
                aria-busy={startingBatch === "discover"}
              >
                {startingBatch === "discover" ? "Starting batch…" : "Force start batch"}
              </button>
            )}
            <button
              type="button"
              class="btn"
              onClick={() => void startBatch(true)}
              disabled={!!startingBatch || !yolo.queued || !yolo.batchSize}
              aria-describedby="queued-batch-help"
              aria-busy={startingBatch === "queue"}
            >
              {startingBatch === "queue" ? "Starting batch…" : "Apply queued jobs"}
            </button>
          </div>
          {yolo.enabled && (
            <p id="force-batch-help" class="help">
              Force start: a new batch now. Resets the batch timer.
            </p>
          )}
          <p id="queued-batch-help" class="help">
            {!yolo.batchSize
              ? "Set Applications per batch above 0 in Settings → YOLO mode."
              : "Apply queued: one batch from the queue. Resets the timer. If YOLO is off, it turns on only for this batch."}
          </p>
          {batchError && (
            <p class="err" role="alert">
              {batchError}
            </p>
          )}
        </div>
      )}
      {yolo && (
        <div class="yolo-actions">
          <div class="tabs-row tabs-run">
            <button
              type="button"
              class="btn"
              onClick={() => void applyTabs()}
              disabled={reading || tab?.windowId === undefined}
              aria-describedby="tabs-help"
              aria-busy={reading}
            >
              {reading ? "Reading tabs…" : "YOLO apply to job tabs"}
            </button>
            {(!!yolo.tabJobs || yolo.tabRun) && (
              <div class="tabs-row" role="group" aria-label="Stop applying to job tabs">
                <button type="button" class="btn danger" onClick={() => void stopTabs(true)}>
                  Stop now
                </button>
                {/* Only while a tab is being applied to with more after it: otherwise both stop the same way. */}
                {yolo.tabRun && !!yolo.tabJobs && (
                  <button type="button" class="btn" onClick={() => void stopTabs(false)}>
                    Stop after this tab
                  </button>
                )}
              </div>
            )}
          </div>
          <p id="tabs-help" class="help" role="status">
            {tabsText(yolo)}
          </p>
          {tabsResult && (
            <div class="help" role="status">
              <p>
                {[
                  tabsResult.added
                    ? `Applying to ${tabsResult.added} job tab${tabsResult.added === 1 ? "" : "s"}.`
                    : "No new job tabs to apply to.",
                  tabsResult.others
                    ? `${tabsResult.others} other tab${tabsResult.others === 1 ? " isn't a job posting" : "s aren't job postings"}.`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              </p>
              {!!tabsResult.skipped.length && (
                <ul class="tabs-skipped">
                  {tabsResult.skipped.slice(0, SKIPPED_SHOWN).map((s) => (
                    <li>
                      <span class="tab-name">{s.label}</span>: {s.reason}
                    </li>
                  ))}
                  {tabsResult.skipped.length > SKIPPED_SHOWN && (
                    <li
                      title={tabsResult.skipped
                        .slice(SKIPPED_SHOWN)
                        .map((s) => `${s.label}: ${s.reason}`)
                        .join("\n")}
                    >
                      {tabsResult.skipped.length - SKIPPED_SHOWN} more
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
          {tabsFailure && (
            <p class="err" role="alert">
              {tabsFailure}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
