// §14.7 file upload: DataTransfer into <input type=file>, or drop onto a dropzone.
import { computeAccessibleName } from "dom-accessibility-api";
import {
  RE_ACTION_LABEL,
  RE_COVER_LETTER,
  RE_DROPZONE,
  RE_RESUME_FILE,
  RE_RESUME_ONLY,
  RE_UPLOAD_BUTTON,
} from "../../shared/constants";
import { trapControl, trapNamed } from "../../shared/trapWords";
import { collapse, normalize } from "../../shared/normalize";
import type { DocumentMeta } from "../../shared/types";
import { COPIED_UPLOAD, type FieldHandle, type ScanState } from "../scan/fields";
import { deepQueryAll, shadowOf } from "../scan/traverse";
import { isVisible, isVisibleAnyOpacity, outOfSight } from "../scan/visibility";
import { pressable } from "../yolo/nav";
import { clickForPicker, dispatching, isForbiddenClick, realClick, sleep, uploads, waitFor } from "./events";
import type { FillResult } from "./native";

/** The kinds of document an upload's own words ask for, besides the résumé and cover letter. */
const RE_TRANSCRIPT_DOC = /\btranscripts?\b|\bgrades?\b|\bacademic record|\bproof of (enrol|registration)/i;
const RE_OTHER_DOC =
  /\bportfolio|\bwriting sample|\bwork samples?\b|\breferences?\b|\brecommendation|\bcertificat|\blicen[cs]e|\bpassport|\bwork permit|\bvisa\b|\bproof of (enrol|registration)/i;

/**
 * Whether a document of `kind` is what this upload asks for. A wrong document gets an applicant turned down (Primatech's
 * cover letter got the transcript, its uploader named only by its tooltip): an upload naming documents takes only
 * those; one naming none (Attachments) takes what was chosen for it.
 */
export function documentFits(h: FieldHandle, kind: DocumentMeta["kind"]): boolean {
  const own = `${h.desc.label} ${h.desc.hint ?? ""}`;
  const box = collapse(h.container?.textContent ?? "");
  const text = box.length <= 400 ? `${own} ${box}` : own;
  const wants = new Set<DocumentMeta["kind"]>();
  if (RE_COVER_LETTER.test(text)) wants.add("cover_letter");
  if (RE_RESUME_ONLY.test(text.replace(RE_COVER_LETTER_MENTION, " "))) wants.add("resume");
  if (RE_TRANSCRIPT_DOC.test(text)) wants.add("transcript");
  if (RE_OTHER_DOC.test(text)) wants.add("other");
  return !wants.size || wants.has(kind);
}
/**
 * One upload taking several files, named by its question or section as the résumé's and the transcript's: Capital
 * One's "Resume / Transcript" ("your resume followed by your transcript") got the transcript alone.
 */
export function resumeAndTranscript(h: FieldHandle): boolean {
  const text = `${h.desc.label} ${h.desc.hint ?? ""} ${h.desc.section ?? ""}`;
  return (
    h.desc.kind === "file" &&
    !!(fileInputIn(h.el) ?? fileInputIn(h.container))?.multiple &&
    RE_RESUME_ONLY.test(text) &&
    /\btranscripts?\b/i.test(text)
  );
}
/** "Complement your resume with a cover letter": a cover letter's box naming the résumé it accompanies. */
// No leading \b: a box's text runs its heading into it ("Cover LetterComplement your resume").
const RE_COVER_LETTER_MENTION = /(complement|accompany|accompanies|along with|with|to) your r[ée]sum[ée]\b/gi;

export function accepts(accept: string | undefined, meta: DocumentMeta): boolean {
  if (!accept?.trim()) return true;
  const ext = "." + (meta.fileName.split(".").pop() ?? "").toLowerCase();
  return (
    accept
      .split(",")
      .map((t) => t.trim().toLowerCase())
      // "pdf" for ".pdf": Dayforce leaves the dots out, and got no résumé.
      .some(
        (t) =>
          t === ext ||
          `.${t}` === ext ||
          t === meta.mimeType ||
          (t.endsWith("/*") && meta.mimeType.startsWith(t.slice(0, -1))),
      )
  );
}

/** Pick a document of the same kind whose type the field accepts. */
export function compatibleDoc(meta: DocumentMeta, docs: DocumentMeta[], accept?: string): DocumentMeta | null {
  if (accepts(accept, meta)) return meta;
  return docs.find((d) => d.kind === meta.kind && accepts(accept, d)) ?? null;
}

/** Documents besides the résumé and cover letter: Vehement's SuccessFactors takes the transcript in "Additional Document". */
const RE_MORE_DOCS = /\btranscripts?\b|\b(additional|supporting) (documents?|attachments?|files?)\b/i;

const fileInputIn = (el: Element) =>
  el instanceof HTMLInputElement && el.type === "file"
    ? el
    : ([...el.querySelectorAll<HTMLInputElement>("input[type=file]")].find((i) => !i.matches(COPIED_UPLOAD)) ?? null);

const uploadDialogs = () => deepQueryAll('dialog[open],[role="dialog"]').filter(isVisible);
// SuccessFactors' dialog names its input "To choose a file from your computer press Spacebar".
const RE_LOCAL_FILE =
  /^(?:(?:upload|choose|select)(?: a file)? from )?(?:(?:my|your|this) )?(?:computer|device)$|^to (?:choose|select) a file from (?:my|your|this) (?:computer|device)\b/i;
/** Beside a file already there: SuccessFactors' pencil opens the same dialog on the account's last one. */
const RE_REPLACE_FILE = /\b(edit|replace|change) (the |your )?(document|file|attachment|r[ée]sum[ée]|cv)\b/i;
/** What sends the file chosen in an upload dialog: SuccessFactors' "Upload Resume" dialog holds it until "Upload". */
const RE_DIALOG_SEND = /^((upload|attach)( (the )?(file|document|r[ée]sum[ée]|resume))?|done)$/i;

/** Some uploaders render a file-source chooser outside the field after its visible attachment button is pressed. */
function localFileInNewDialog(before: Element[]): HTMLInputElement | null {
  const dialogs = uploadDialogs().filter((dialog) => !before.includes(dialog));
  if (dialogs.length !== 1) return null;
  const files = deepQueryAll('input[type="file"]', dialogs[0]) as HTMLInputElement[];
  // An Uppy uploader (HiBob's "Add document"): its inputs, one for folders, are hidden behind its own buttons.
  const uppy = files.find((i) => i.classList.contains("uppy-Dashboard-input") && !i.webkitdirectory && !i.disabled);
  if (uppy) return uppy;
  if (files.length !== 1) return null;
  const [input] = files;
  // A native chooser can be transparent above its visible "My Computer" label.
  return !input.disabled &&
    isVisibleAnyOpacity(input) &&
    !outOfSight(input) &&
    !trapNamed(input) &&
    RE_LOCAL_FILE.test(computeAccessibleName(input))
    ? input
    : null;
}

/** Text including shadow roots: SmartRecruiters lists the uploaded file inside its dropzone's shadow root. */
function deepText(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
  if (n instanceof Element && n.matches("style,script")) return "";
  const sr = n instanceof Element ? shadowOf(n) : null;
  return [...(sr ? [sr] : []), ...n.childNodes].map(deepText).join(" ");
}

const RE_UPLOADED = /uploaded|attached|✓/i;

/** `before`: the box's text before the upload; a word like "uploaded" there already ("Files uploaded must be PDFs") proves nothing. */
function uploadedIn(h: FieldHandle, name: string, before?: string): boolean {
  const input = fileInputIn(h.el) ?? fileInputIn(h.container);
  if (input?.files?.[0]?.name === name) return true;
  const text = collapse(deepText(h.container));
  return normalize(text).includes(normalize(name)) || (RE_UPLOADED.test(text) && !RE_UPLOADED.test(before ?? ""));
}

/**
 * Empties a hidden input still holding a file its page never took, so that uploading it again reaches the page: Johnson
 * Electric's Workday step wasn't listening yet, and the same file, "already there", was skipped from then on.
 */
export function dropUntaken(h: FieldHandle) {
  const input = fileInputIn(h.el) ?? fileInputIn(h.container);
  const name = input?.files?.[0]?.name;
  if (input && name && !isVisible(input) && !normalize(deepText(h.container)).includes(normalize(name)))
    input.value = "";
}

/** In the tab's sessionStorage: uploads the page took and loaded itself again for (a résumé parser's). */
const PARSED = "autoapply-parsed";
const PARSER_MS = 5000;
/** YOLO's run: the hidden page keeps its sessionStorage from one job to the next, and a site's jobs can share a path. */
let uploadRun = "";
export const setUploadRun = (id: string) => void (uploadRun = id);
const uploadKey = (h: FieldHandle) => `${uploadRun}${location.pathname}|${h.desc.label}`;
const parsed = (): string[] => {
  try {
    return JSON.parse(sessionStorage.getItem(PARSED) ?? "[]") as string[];
  } catch {
    return []; // no storage for this page
  }
};
addEventListener("pagehide", () => {
  const mine = [...uploads].filter(([, at]) => Date.now() - at < PARSER_MS).map(([k]) => k);
  if (!mine.length) return;
  try {
    sessionStorage.setItem(PARSED, JSON.stringify([...new Set([...parsed(), ...mine])]));
  } catch {
    // no storage for this page
  }
});

/**
 * Whether the page's own table of attachments lists the file, to delete there: Taleo's, from its résumé step. Attached
 * once more, it asked whether to overwrite it and showed the box empty again, until the run stopped (Nuka).
 */
const inAttachments = (h: FieldHandle, name: string): boolean =>
  deepQueryAll("tr,[role=row]").some(
    (row) =>
      !row.contains(h.el) &&
      isVisible(row) &&
      [...row.querySelectorAll("td,th,[role=cell],[role=gridcell]")].some(
        (c) => collapse(c.textContent ?? "") === name,
      ) &&
      [...row.querySelectorAll("a,button,[role=button]")].some((b) =>
        /^(delete|remove|supprimer)\b/i.test(collapse(b.textContent ?? "")),
      ),
  );

export async function fillFile(h: FieldHandle, meta: DocumentMeta, base64: string): Promise<FillResult> {
  if (inAttachments(h, meta.fileName)) return { outcome: "ok", shown: meta.fileName };
  // Vault-Tec's Taleo posts the page to its parser as "Upload resume" gets the file, and shows the form again, filled from it
  // and its box empty: uploaded again each time, the run never got past that step.
  if (!h.replace && parsed().includes(uploadKey(h))) return { outcome: "ok", shown: meta.fileName };
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const current = (fileInputIn(h.el) ?? fileInputIn(h.container))?.files?.[0];
  // Regenerated documents keep their filename: skip an upload only when its bytes also match.
  if (current?.name === meta.fileName && current.size === bytes.length) {
    const previous = await current.arrayBuffer().then(
      (buffer) => new Uint8Array(buffer),
      () => null,
    );
    if (previous && bytes.every((b, i) => b === previous[i])) return { outcome: "ok", shown: meta.fileName };
  }
  const before = collapse(deepText(h.container));
  const dialogsBefore = uploadDialogs();
  const file = new File([bytes], meta.fileName, { type: meta.mimeType });
  const dt = new DataTransfer();
  dt.items.add(file);
  let dialog: Element | null = null;
  const setInput = (input: HTMLInputElement) => {
    // Now: Uppy (HiBob's dialog) puts a new input in its place once it has the file.
    dialog = input.closest('dialog,[role="dialog"]');
    uploads.set(uploadKey(h), Date.now());
    dispatching(() => {
      input.files = dt.files;
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  let input = fileInputIn(h.el);
  if (input) setInput(input);
  else {
    dispatching(() => {
      for (const type of ["dragenter", "dragover", "drop"])
        h.el.dispatchEvent(new DragEvent(type, { bubbles: true, composed: true, cancelable: true, dataTransfer: dt }));
    });
    // An "Upload"/"Attach" button reveals the real input, or clicks one kept elsewhere to open its picker.
    const btn = deepQueryAll("button,[role=button]", h.container).find((b) => {
      if (!pressable(b) || isForbiddenClick(b) || b.matches(':disabled,[aria-disabled="true"]')) return false;
      const label = computeAccessibleName(b) || collapse(b.textContent ?? "");
      return (
        (RE_UPLOAD_BUTTON.test(label) || RE_REPLACE_FILE.test(label)) &&
        !/\b(download|delete|remove)\b/i.test(label) &&
        !trapControl(label)
      );
    });
    if (btn && !uploadedIn(h, meta.fileName, before)) {
      const dialogs = uploadDialogs();
      input =
        clickForPicker(btn) ?? (await waitFor(() => fileInputIn(h.container) ?? localFileInNewDialog(dialogs), 1000));
      if (input) setInput(input);
    }
  }
  // The input holds the file at once, but a dialog's own "Upload" sends it: SuccessFactors' "Upload Resume" dialog,
  // which it also opens by itself on its profile page, said "Your Resume is not on file" without it.
  if (dialog) {
    const box: Element = dialog;
    // One that sends by itself on choosing closes or drops its button meanwhile.
    await sleep(500);
    const sends = () =>
      deepQueryAll("button,[role=button]", box).filter((b) => RE_DIALOG_SEND.test(collapse(b.textContent ?? "")));
    // One may show only once the file is in: HiBob's "Done".
    const b = await waitFor(
      () => sends().find((b) => isVisible(box) && pressable(b) && !b.matches(':disabled,[aria-disabled="true"]')),
      sends().length || box.querySelector(".uppy-Root") ? 20_000 : 0,
    );
    if (b) realClick(b);
  }
  // The old file often has the new one's name: taken once the box says something else, or a notice asks first.
  if (h.replace)
    await waitFor(
      () => collapse(deepText(h.container)) !== before || uploadDialogs().some((d) => !dialogsBefore.includes(d)),
      3000,
    );
  const ok = await waitFor(() => uploadedIn(h, meta.fileName, before), 3000);
  return ok ? { outcome: "ok", shown: meta.fileName } : { outcome: "flag", note: "Upload the file manually" };
}

/** The parent, or across a shadow root its host. */
const up = (e: Element): HTMLElement | null =>
  e.parentElement ?? ((e.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ?? null;
/** Whether `box` holds `e`, shadow roots included. */
const holds = (box: Element, e: Element) => {
  for (let n: Element | null = e; n; n = up(n)) if (n === box) return true;
  return false;
};

/**
 * Résumé dropzones that have no file input at all become pseudo file fields. Legacy Greenhouse's "Attach, Militech, …"
 * box clicks a file input in a separate upload form, and its question ("Resume/CV") sits beside it.
 */
export function findDropzones(handles: FieldHandle[], state: ScanState): FieldHandle[] {
  const out: FieldHandle[] = [];
  // Also the box around a bare "Browse" button: SuccessFactors' new application (SAP UI5's FileUploader, "sapUiFup")
  // names no upload in its classes, and its Next stays disabled until the résumé is in (Primatech).
  // Its parts sit in shadow roots (the Browse button, the input), so the box is found across them.
  const browse = deepQueryAll("button,[role=button]").flatMap((b) => {
    if (!RE_ACTION_LABEL.test(collapse(b.textContent ?? "")) || !isVisible(b)) return [];
    for (let box: HTMLElement | null = b, i = 0; box && i < 8; box = up(box), i++) {
      const t = collapse(box.textContent ?? "");
      if (t.length > 300) break;
      if (RE_RESUME_FILE.test(t)) return [box];
    }
    return [];
  });
  const boxes = [...deepQueryAll('[class*="drop" i],[class*="upload" i],[class*="attach" i]'), ...browse];
  const DOCS = [RE_RESUME_ONLY, RE_COVER_LETTER, RE_MORE_DOCS];
  /** A row of a résumé's box and a cover letter's (SuccessFactors' quick apply) is two uploads, not one for both. */
  const severalUploads = (z: Element) => {
    const asked = boxes
      .filter((b) => b !== z && z.contains(b))
      .map((b) => DOCS.filter((re) => re.test(collapse(b.textContent ?? ""))));
    return new Set(asked.filter((d) => d.length === 1).flat()).size > 1;
  };
  /** An extra document's box counts only with its upload button: a line of text can name one too. */
  const uploadsMore = (z: Element) =>
    RE_MORE_DOCS.test(collapse(z.textContent ?? "")) &&
    deepQueryAll("button,[role=button]", z).some((b) => RE_UPLOAD_BUTTON.test(computeAccessibleName(b)));
  /**
   * A bare link naming the document, beside the button that attaches it, is one upload with it: SuccessFactors' profile
   * page has an "Upload Resume" icon over "Click here to attach your Resume". Alone, nothing in the link could be pressed,
   * and the file's name never showed in it (Lucerne).
   */
  const besideButton = (box: Element) =>
    box.matches("a") &&
    !!box.parentElement &&
    deepQueryAll("button,[role=button]", box.parentElement).some(
      (b) => !box.contains(b) && RE_UPLOAD_BUTTON.test(computeAccessibleName(b)),
    );
  for (const box of boxes) {
    const own = collapse(box.textContent ?? "");
    const named = (RE_RESUME_FILE.test(own) || RE_MORE_DOCS.test(own)) && !besideButton(box);
    const z = named || !box.parentElement ? box : box.parentElement;
    const text = z === box ? own : collapse(z.textContent ?? "");
    // A Browse button is an upload by itself; other boxes must say so.
    if (
      text.length > 300 ||
      !isVisible(z) ||
      outOfSight(z) ||
      state.frameHidden ||
      !(RE_RESUME_FILE.test(text) || uploadsMore(z))
    )
      continue;
    if (!browse.includes(box) && !RE_DROPZONE.test(text)) continue;
    if (severalUploads(z)) continue;
    // UI5's hidden input is scanned unlabeled, or named by its tooltip ("All files will be replaced on each upload",
    // Primatech's cover letter, which the review then took for a transcript upload): the box's words name it.
    const bare =
      browse.includes(box) &&
      handles.find(
        (h) =>
          h.desc.kind === "file" &&
          (!h.desc.label || h.desc.label === (h.el as HTMLInputElement).title) &&
          holds(z, h.el),
      );
    if (bare) {
      bare.desc.label = text.slice(0, 120);
      bare.container = z;
      continue;
    }
    if (fileInputIn(z) || handles.some((h) => h.container.contains(z) || holds(z, h.el))) continue;
    if (out.some((o) => o.el.contains(z) || z.contains(o.el))) continue;
    let id = state.ids.get(z);
    if (!id) state.ids.set(z, (id = `f${state.next++}`));
    const required = [z, box].some((e) => e.getAttribute("aria-required") === "true") || /\*/.test(text);
    const desc = { id, kind: "file" as const, label: text.slice(0, 120), required, optionsKnown: true };
    out.push({
      id,
      desc,
      el: z,
      container: z,
      prefilled: false,
      sensitive: false,
      consent: false,
    });
  }
  return out;
}
