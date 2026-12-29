// What a YOLO run's page shows, for the background to tell what kind of step it is (background/yolo/classify.ts).
import { computeAccessibleName } from "dom-accessibility-api";
import type { PageFacts } from "../../shared/messages";
import { collapse } from "../../shared/normalize";
import { controlLabel } from "../scan/labels";
import { deepQueryAll } from "../scan/traverse";
import { seenBox } from "../scan/traps";
import { isVisible } from "../scan/visibility";
import { throttled } from "./frame";
import { alertText, applyInfo, findApply, findNext, findSend, findSubmit } from "./nav";

/** ATS forms embedded in a company page: the run loads them on their own. Query text is never a frame's origin. */
function isEmbeddedFormUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    return (
      ((host === "greenhouse.io" || host.endsWith(".greenhouse.io")) &&
        (host === "boards.greenhouse.io" || /^\/embed(?:\/|$)/i.test(u.pathname))) ||
      host === "jobs.lever.co" ||
      host === "jobs.eu.lever.co" ||
      host === "jobs.ashbyhq.com" ||
      host.endsWith(".myworkdayjobs.com") ||
      /^(jobs|careers)\.smartrecruiters\.com$/.test(host) ||
      host === "icims.com" ||
      host.endsWith(".icims.com") ||
      host === "workable.com" ||
      host.endsWith(".workable.com") ||
      // Abstergo's Comeet posting frames its form at www.comeet.co/jobs/…/apply, beside a frame of share buttons.
      (/(^|\.)comeet\.com?$/.test(host) && /\/apply\/?$/i.test(u.pathname))
    );
  } catch {
    return false;
  }
}

/** A job alert or talent community signup beside a posting, by its section's heading: not the application. */
export const RE_SIGNUP_BOX = /talent (community|network|pool)|job alerts?|newsletter|stay (connected|in touch)/i;

export const pageText = () => (document.body?.innerText ?? "").slice(0, 20000);

export function visiblePasswords(): HTMLInputElement[] {
  return (deepQueryAll("input[type=password]") as HTMLInputElement[]).filter((i) => seenBox(i));
}

/** Boxes for some other code (a phone's, an address's), or for typing an email address again. */
const RE_OTHER_CODE =
  /(country|area|dial(l?ing)?|phone|zip|post(al)?|region|city|state|promo(tion)?|discount|referr(al|er)|job|school|course|program)[\s_-]*code|(verify|confirm|re-?(enter|type))[\s_-]*(your[\s_-]*)?e-?mail(?![\s_-]*(code|otp|pin|token))/i;
const NO_CODE = new Set(["radio", "checkbox", "file", "email", "range", "date", "month"]);

/** The box an emailed code goes in. */
export function codeInput(): HTMLInputElement | null {
  const boxes = (deepQueryAll("input") as HTMLInputElement[]).filter((i) => !NO_CODE.has(i.type) && seenBox(i));
  // Eightfold marks most of its application's boxes one-time-code, to keep the browser from filling them: only a lone
  // one, or a code's one-character boxes, says what it is.
  const marked = boxes.filter((i) => i.autocomplete === "one-time-code");
  // Named by its label alone (ADP's "Passcode", in a component of its own): only where nothing else is asked.
  const lone = boxes.length === 1 ? controlLabel(boxes[0]) : "";
  return (
    boxes.find((i) => {
      if (i.autocomplete === "one-time-code" && (marked.length === 1 || i.maxLength === 1)) return true;
      const words = `${i.id} ${i.name} ${i.getAttribute("aria-label") ?? ""} ${i.placeholder} ${lone}`;
      // "Digit 1 of 6", its only name (Eightfold's "Verify your email").
      return /code|otp|pin|token|verif|\bdigit \d+ of \d/i.test(words) && !RE_OTHER_CODE.test(words);
    }) ?? null
  );
}

/** The text of an open dialog that is a small step of its own (Eightfold's "Verify your email", over the form it holds). */
function stepDialog(): string {
  const code = codeInput();
  const d = deepQueryAll("dialog[open],[aria-modal=true]").find((d) => {
    const boxes = isVisible(d) ? deepQueryAll("input:not([type=hidden]),select,textarea", d).filter(isVisible) : [];
    return boxes.length > 0 && (boxes.length < 3 || (!!code && boxes.includes(code)));
  });
  return (d?.innerText ?? "").slice(0, 600);
}

/** A challenge someone must solve: a visible image/checkbox frame, never the invisible score badge or one solved. */
export function challenge(): HTMLIFrameElement | undefined {
  // A solved widget stays on the page; its response token says it's done.
  const tokens = deepQueryAll(
    '[name="g-recaptcha-response"],[name="h-captcha-response"],[name="cf-turnstile-response"]',
  );
  if (tokens.some((t) => (t as HTMLTextAreaElement).value)) return undefined;
  return (deepQueryAll("iframe") as HTMLIFrameElement[]).find((f) => {
    const shown =
      /recaptcha\/(api2|enterprise)\/bframe|hcaptcha\.com.*frame=challenge|challenges\.cloudflare\.com|captcha-delivery\.com\/captcha(?:\/|[?#]|$)/.test(
        f.src,
      ) ||
      (/recaptcha\/(api2|enterprise)\/anchor|hcaptcha\.com.*frame=checkbox/.test(f.src) &&
        !/size=invisible/.test(f.src));
    const r = f.getBoundingClientRect();
    // hCaptcha shows its challenge in a page-sized "enclave" frame (Lever's submit); otherwise that frame is tiny.
    const enclave = /hcaptcha\.com/.test(f.src) && r.width > 300 && r.height > 300;
    return (shown || enclave) && r.width > 100 && r.height > 60 && isVisible(f);
  });
}

/**
 * A picture's letters still to type (UKG Ready's "Enter Captcha"), which only the user can: its Continue was pressed on
 * the empty box until the run gave up as stuck. Typed once four are in and the user has left the box.
 */
const pictureCaptcha = () =>
  deepQueryAll("img,canvas").some(
    (i) => /captcha/i.test(`${i.id} ${i.className} ${i.getAttribute("alt")} ${i.getAttribute("src")}`) && isVisible(i),
  ) &&
  (deepQueryAll("input") as HTMLInputElement[]).some(
    (i) =>
      /^(text|search|tel|number)$/.test(i.type) &&
      /captcha/i.test(`${i.id} ${i.name} ${i.placeholder} ${computeAccessibleName(i)}`) &&
      isVisible(i) &&
      (i.value.trim().length < 4 || i.matches(":focus")),
  );
export const captchaShown = () => !!challenge() || pictureCaptcha();

/**
 * The page is a bot check standing in for the one asked for: a challenge, or Cloudflare's interstitial or block page.
 * Their titles vary ("Just a moment...", "Blocked - Indeed.com"; live, 2026-11-03), but each shows its Ray ID.
 */
export const botWall = () =>
  captchaShown() ||
  /^(just a moment|security check|attention required|blocked|access denied)\b/i.test(document.title) ||
  /\bRay ID\b/.test(document.body?.textContent ?? "");

/**
 * A bot check grades the page: a score check is loaded, shown or not (an ATS sends its grade with the application and
 * may file a low one as spam), or a bot-detection service's sensor set its cookie (Akamai `_abck`, HUMAN `_px*`,
 * DataDome, Imperva `reese84`, Kasada `KP_UIDz`), which grades the browser behind every request.
 */
export const scoreCheck = () =>
  /(^|;\s*)(_abck|_px\w*|datadome|reese84|KP_UIDz\w*)=/.test(document.cookie) ||
  deepQueryAll(
    'script[src*="/recaptcha/"],iframe[src*="/recaptcha/"],script[src*="hcaptcha.com"],iframe[src*="hcaptcha.com"],script[src*="challenges.cloudflare.com/turnstile"],iframe[src*="challenges.cloudflare.com"]',
  ).length > 0;

export function embeddedForm(): string | null {
  const f = deepQueryAll("iframe").find((f) => {
    const r = f.getBoundingClientRect();
    const { src, loading } = f as HTMLIFrameElement;
    // Where nothing renders, a frame may never grow to its form's height: a lazy one never loads (Munson's CareerPuck
    // page keeps its Greenhouse form at 640x150 in the hidden frame), one sized by its own page stays put (Abstergo's
    // Comeet form at 575x100 in a background tab). A lazy one, or one addressed as an application, counts anyway.
    const ungrown = throttled() && (loading === "lazy" || /\/(apply|application|job_app)\/?([?#]|$)/i.test(src));
    return isEmbeddedFormUrl(src) && r.width > 300 && (r.height > 200 || ungrown);
  }) as HTMLIFrameElement | undefined;
  return f?.src ?? null;
}

export const headings = () =>
  collapse(
    deepQueryAll("h1,h2,h3,[role=heading],[data-automation-id=progressBarActiveStep]")
      .filter(isVisible)
      .map((h) => h.innerText)
      .join(" | "),
  ).slice(0, 300);

/** `fields`: how many fields the fill scan sees on the page. */
export function pageFacts({ fields, requiredFields }: Pick<PageFacts, "fields" | "requiredFields">): PageFacts {
  const apply = findApply();
  const applyDetails = applyInfo(apply);
  return {
    text: pageText().slice(0, 4000),
    title: document.title,
    path: location.pathname,
    headings: headings(),
    alerts: alertText().slice(0, 600),
    dialog: stepDialog(),
    fields,
    passwords: visiblePasswords().length,
    codeInput: !!codeInput(),
    captcha: captchaShown(),
    scored: scoreCheck(),
    embedded: !!embeddedForm(),
    apply: applyDetails.kind !== "none",
    applyKind: applyDetails.kind,
    applyInForm: applyDetails.inForm,
    requiredFields,
    onward: !!(findNext() || findSubmit()),
    submits: !!findSend(),
  };
}
