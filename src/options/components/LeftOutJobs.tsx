import { useState } from "preact/hooks";
import { isErr, send } from "../../shared/messages";
import { normalize } from "../../shared/normalize";
import { sourceName, type LeftOut } from "../../shared/yolo";
import { useStored } from "../store";

/** Rows drawn at a time: a check can leave out thousands. */
const PAGE = 100;

function Row({ l }: { l: LeftOut }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const queue = async () => {
    setBusy(true);
    const r = await send({ type: "YOLO_QUEUE_LEFT", key: l.key }).catch(() => null);
    // Queued, the row goes with its entry.
    if (!r || isErr(r)) {
      setError(r && isErr(r) ? r.error.message : "Couldn't queue it. Try again.");
      setBusy(false);
    }
  };
  return (
    <li>
      <div class="queued-job-info">
        <a href={l.url} target="_blank" rel="noreferrer" aria-label={`${l.company} – ${l.title}`}>
          {l.title}
        </a>
        <div class="help">{[l.company, l.location, sourceName(l.source)].filter(Boolean).join(" · ")}</div>
        <div class="help">{l.reason}</div>
        {error && (
          <p role="alert" class="err">
            {error}
          </p>
        )}
      </div>
      {!l.open && (
        <button
          type="button"
          class="btn small"
          disabled={busy}
          title="Applies to it next, without checking its posting"
          aria-label={`Queue ${l.company} – ${l.title} anyway`}
          onClick={() => void queue()}
        >
          Queue anyway
        </button>
      )}
    </li>
  );
}

/** What the latest source check found and didn't queue, so a job left out by mistake can be put back. */
export function LeftOutJobs() {
  const [open, setOpen] = useState(false);
  return (
    <details class="left-out" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Jobs left out</summary>
      {/* Thousands of jobs are read from storage only when asked for. */}
      {open && <List />}
    </details>
  );
}

function List() {
  const jobs = useStored("yoloLeftOut");
  const [q, setQ] = useState("");
  const [why, setWhy] = useState("");
  const [shown, setShown] = useState(PAGE);
  if (!jobs) return <p class="muted">Loading…</p>;
  if (!jobs.length) return <p class="muted">No jobs were left out.</p>;
  const reasons = new Map<string, number>();
  for (const l of jobs) reasons.set(l.reason, (reasons.get(l.reason) ?? 0) + 1);
  const nq = normalize(q);
  const rows = jobs.filter(
    (l) =>
      (!why || l.reason === why) &&
      (!nq || normalize(`${l.company} ${l.title} ${l.location} ${sourceName(l.source)}`).includes(nq)),
  );
  return (
    <>
      <p class="help">
        Jobs already queued or applied to aren’t listed. YOLO can’t apply to Easy Apply jobs, or LinkedIn jobs whose own
        posting it couldn’t find: open those and apply yourself.
      </p>
      <div class="row">
        <input
          type="search"
          class="search"
          placeholder="Search jobs left out"
          aria-label="Search jobs left out"
          value={q}
          onInput={(e) => {
            setQ(e.currentTarget.value);
            setShown(PAGE);
          }}
        />
        <select
          aria-label="Reason"
          value={why}
          onChange={(e) => {
            setWhy(e.currentTarget.value);
            setShown(PAGE);
          }}
        >
          <option value="">All reasons ({jobs.length})</option>
          {[...reasons]
            .sort((a, b) => b[1] - a[1])
            .map(([r, n]) => (
              <option value={r}>
                {r} ({n})
              </option>
            ))}
        </select>
      </div>
      <p class="muted" role="status">
        {rows.length ? `Showing ${Math.min(shown, rows.length)} of ${rows.length}` : "No jobs match."}
      </p>
      <ul class="queued-jobs">
        {rows.slice(0, shown).map((l) => (
          <Row key={l.key} l={l} />
        ))}
      </ul>
      {rows.length > shown && (
        <button type="button" class="btn small" onClick={() => setShown(shown + PAGE)}>
          Show more
        </button>
      )}
    </>
  );
}
