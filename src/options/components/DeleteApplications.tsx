// Applications: asks before deleting the ticked applications. Ticking all of them starts a new job search.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { isErr, send } from "../../shared/messages";
import { awaitsReview, type Application } from "../../shared/yolo";
import { goTo } from "../sections";
import { formatBytes } from "./SavedResponses";

/** Deleting more than this many asks for their number, as deleting all does: all but one must not skip it. */
const TYPE_OVER = 10;
const OUTCOMES = [
  ["submitted", "submitted"],
  ["review", "ready for review"],
  ["blocked", "blocked"],
  ["failed", "failed"],
  ["skipped", "skipped"],
] as const;
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

export interface Deletion {
  apps: Application[];
  /** Every application there is, not only every one shown. */
  all: boolean;
  /** How many of them the page's filters hide. */
  hidden: number;
  savedBytes: number;
  queued: number;
  yoloOn: boolean;
  /** The job YOLO is applying to, if any. */
  running: string;
}

/** `what` is as it was when the user asked: what is recorded while the dialog is open isn't deleted. */
export function DeleteApplications({ what, onClose }: { what: Deletion; onClose: (deleted?: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState("");
  const [clearJobs, setClearJobs] = useState(true);
  const [yoloOff, setYoloOff] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    dialog.current!.showModal();
    cancel.current!.focus();
  }, []);

  const { apps, all, hidden } = what;
  const count = apps.length;
  const mustType = count > TYPE_OVER || (all && count > 1);
  const ready = !busy && (!mustType || typed.replace(/[\s,.]/g, "") === String(count));
  const submitted = apps.filter((a) => a.status === "submitted").length;
  const reviews = apps.filter(awaitsReview).length;
  const counts = OUTCOMES.map(([status, label]) => [apps.filter((a) => a.status === status).length, label] as const);

  const remove = async (e: Event) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      // Off first: YOLO left on could apply again to what it no longer remembers.
      if (all && what.yoloOn && yoloOff) {
        const off = await send({ type: "YOLO_SET", enabled: false });
        if (isErr(off)) throw new Error(off.error.message);
      }
      const r = await send({
        type: "YOLO_DELETE_APPLICATIONS",
        keys: apps.map((a) => a.key),
        clearJobs: all && clearJobs,
      });
      if (isErr(r)) throw new Error(r.error.message);
      onClose(r.deleted);
    } catch {
      setError("Couldn't delete them. Try again.");
      setBusy(false);
      // A second Escape closes a dialog whatever the page says.
      if (!dialog.current?.open) dialog.current?.showModal();
    }
  };

  return (
    <dialog
      ref={dialog}
      class="confirm-dialog delete-applications"
      aria-labelledby="delete-applications-title"
      aria-describedby="delete-applications-description"
      onCancel={(e) => busy && e.preventDefault()}
      onClose={() => !busy && onClose()}
    >
      <form onSubmit={(e) => void remove(e)}>
        <h2 id="delete-applications-title">
          Delete {all && count > 1 ? "all " : ""}
          {plural(count, "application")}?
        </h2>
        <div id="delete-applications-description">
          <p>
            {all
              ? "Start a new job search with an empty log. "
              : `${count === 1 ? "Its entry" : "Their entries"}, saved answers and files are deleted. `}
            This cannot be undone.
          </p>
          {all && (
            <p class="help">
              {counts
                .filter(([n]) => n)
                .map(([n, label]) => `${n.toLocaleString()} ${label}`)
                .join(" · ")}
              {what.savedBytes > 0 && ` · ${formatBytes(what.savedBytes)} of saved answers and files`}
              <br />
              Your profile, documents, saved answers to reuse, site accounts and settings stay.
            </p>
          )}
          {hidden > 0 && (
            <p>
              <b>
                {hidden.toLocaleString()} of them {hidden === 1 ? "is" : "are"} hidden by your filters.
              </b>
            </p>
          )}
          <p class="delete-warning">
            YOLO won't remember{" "}
            {count === 1 ? "this job and may apply to it again if it's" : "these jobs and may apply again to any"} still
            posted
            {submitted > 0 &&
              (count === 1
                ? ", though you already applied"
                : `, including ${submitted.toLocaleString()} already submitted`)}
            .
          </p>
          {reviews > 0 && (
            <p class="help">
              {reviews.toLocaleString()} {reviews === 1 ? "is" : "are"} waiting for your review. Any open tabs stay
              open, but AutoApply stops tracking them.
            </p>
          )}
          {all && what.running && (
            <p class="help">YOLO is applying to {what.running} now. It may finish, and is then listed.</p>
          )}
        </div>
        {all && (
          <>
            <label class="inline">
              <input
                type="checkbox"
                checked={clearJobs}
                disabled={busy}
                onChange={(e) => setClearJobs(e.currentTarget.checked)}
              />{" "}
              Also clear {what.queued > 0 && `${plural(what.queued, "queued job")} and `}the last source check
            </label>
            {what.yoloOn && (
              <label class="inline">
                <input
                  type="checkbox"
                  checked={yoloOff}
                  disabled={busy}
                  onChange={(e) => setYoloOff(e.currentTarget.checked)}
                />{" "}
                Turn YOLO off, so you can change your searches first
              </label>
            )}
            <div class="delete-backup">
              <button type="button" class="btn small" disabled={busy} onClick={() => goTo("#/data/export")}>
                Export a backup first
              </button>
              <p class="help">Nothing is deleted until you come back and confirm.</p>
            </div>
          </>
        )}
        {mustType && (
          <label class="delete-count">
            <span>
              Type <b>{count}</b> to confirm
            </span>
            <input
              inputMode="numeric"
              autocomplete="off"
              value={typed}
              disabled={busy}
              onInput={(e) => setTyped(e.currentTarget.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" class="err">
            {error}
          </p>
        )}
        <div class="row">
          <button ref={cancel} type="button" class="btn small" disabled={busy} onClick={() => dialog.current!.close()}>
            Cancel
          </button>
          <button type="submit" class="btn small danger" disabled={!ready}>
            {busy ? "Deleting…" : all && count > 1 ? `Delete all ${count}` : `Delete ${plural(count, "application")}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
