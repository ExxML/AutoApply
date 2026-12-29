// YOLO's navigation: finding and pressing Apply / Next / Submit, the clicks a normal fill never makes.
import { isSocialUrl } from "../../shared/constants";
import { collapse } from "../../shared/normalize";
import { pointerClick, uploadsSettled } from "../fill/events";
import { preferSeen, pressableByPeople } from "../scan/traps";
import { HOST_TAG, deepQueryAll } from "../scan/traverse";
import { isVisible, outOfSight } from "../scan/visibility";

/**
 * A job page's way into its application: "Apply for this job online" (iCIMS), "Apply without an Account" (Dayforce).
 * These wordings are in French too: Quebec's postings keep their own buttons whatever the browser's language, and
 * Dynacorp's form, its Next reading "Suivant", was given up.
 */
const APPLY_OPENING = String.raw`apply( now| today| here| online| manually| without (an )?account| as (a )?guest| (for|to) (this |the )?(job|position|role|opportunity|opening|internship|posting|vacancy)( online| now)?)|i'?m interested|start (my |your )?application|apply on (the )?(company|employer)('s)? (site|website)|postule[rz]( maintenant| en ligne| ici| sans compte| (à|pour) (ce poste|cet emploi|cette offre))|je postule|(poser|déposer) (ma|sa|votre) candidature`;
export const RE_APPLY = new RegExp(`^(apply|postule[rz]|${APPLY_OPENING})(\\s*[→›»])?$`, "i");
/** Unlike a bare "Apply", these labels belong to a job detail page rather than a final form submission. */
export const RE_APPLY_OPENING = new RegExp(`^(${APPLY_OPENING})(\\s*[→›»])?$`, "i");
export type ApplyKind = "none" | "link" | "entry" | "submit";
export const RE_NEXT =
  /^(next( step| page)?|continue( to (the )?(next step|review|application))?|save (and|&) (continue|next)|proceed|review( (and|&) submit| (my |your )?application)?|go to review|i accept|i agree|(accept|agree) and continue|submit profile|suivante?|(étape|page) suivante|continuer|(enregistrer|sauvegarder) et continuer|(passer|continuer) à l['’]étape suivante|(réviser|vérifier)( (ma|la|votre) candidature)?|j['’]accepte|accepter et continuer)(\s*[→›»])?$/i;
export const RE_SUBMIT =
  /^(submit( (my |your |the )?application)?|send( (my )?application)?|apply|complete( (my )?application)?|finish|submit and finish|confirm (and|&) submit|(soumettre|envoyer)( (ma|la|votre) (candidature|demande))?|postuler|terminer)$/i;
/** Other ways in (third-party profiles, résumé parsers), and buttons that go back or out. */
const RE_AVOID =
  /linkedin|indeed|seek\b|google|facebook|apple|microsoft|github|autofill|use my last|parse|easy apply|quick apply|cancel|\bback\b|previous|save (for later|as draft|draft)|withdraw|sign out|log ?out|annuler|précédent|\bretour\b|brouillon|déconne|(postuler|continuer) (avec|via)/i;

/** Workday's controls by their stable ids: one handler covers every Workday tenant. */
const WORKDAY = {
  apply: ['[data-automation-id="applyManually"]', '[data-automation-id="adventureButton"]'],
  next: ['[data-automation-id="pageFooterNextButton"]', '[data-automation-id="bottom-navigation-next-button"]'],
};

export const CLICKABLE = "button,input[type=submit],input[type=button],a[href],[role=button],[role=link]";

export const labelOf = (el: HTMLElement): string => {
  const own =
    (el instanceof HTMLInputElement ? el.value : el.innerText || el.textContent) || el.getAttribute("aria-label");
  // A custom element's inner button shows its host's slotted text (SmartRecruiters' <spl-button>Next</spl-button>).
  const host = (el.getRootNode() as ShadowRoot).host as HTMLElement | undefined;
  return collapse(own ?? "") || collapse(host ? host.innerText || host.textContent || "" : "");
};

/**
 * Distinguishes a real job-page entrance from a final form action. A relative or absolute anchor can only navigate;
 * native submits must stay in the form path so validation/refills and YOLO dry runs still work, unless worded as an
 * entrance: a page-wide form (ASP.NET's) makes a posting's "Apply to this job" a submit. The step's required fields
 * still tell a form apart (background/yolo/classify.ts).
 */
export function applyInfo(el: HTMLElement | null): { kind: ApplyKind; inForm: boolean } {
  if (!el) return { kind: "none", inForm: false };
  const inForm = !!el.closest("form");
  const a = el.closest("a[href]") as HTMLAnchorElement | null;
  const href = a?.getAttribute("href")?.trim() ?? "";
  if (href && !/^(#|javascript:|mailto:|tel:)/i.test(href)) return { kind: "link", inForm };

  const control = el.closest("button,input") as HTMLButtonElement | HTMLInputElement | null;
  const nativeSubmit =
    control instanceof HTMLInputElement
      ? control.type === "submit" || control.type === "image"
      : !!control && control.type === "submit" && !!control.closest("form");
  const label = labelOf(el);
  if (nativeSubmit) return { kind: RE_APPLY_OPENING.test(label) ? "entry" : "submit", inForm };

  // A custom button outside a form is commonly a job-detail entry point. A generic Apply in a form is a submit.
  if (RE_APPLY_OPENING.test(label) || (RE_APPLY.test(label) && !inForm)) return { kind: "entry", inForm };
  return { kind: "submit", inForm };
}

const usable = (el: HTMLElement) =>
  isVisible(el) &&
  !outOfSight(el) && // a button only a bot would find
  !el.closest(HOST_TAG) &&
  !(el as HTMLButtonElement).disabled &&
  el.getAttribute("aria-disabled") !== "true";

/** The visible, enabled controls matching `re`. */
const controls = (re: RegExp, root?: Element) =>
  deepQueryAll(CLICKABLE, root).filter((el) => {
    const t = labelOf(el);
    return t.length < 60 && re.test(t) && !RE_AVOID.test(t) && usable(el);
  });

/** The visible, enabled control matching `re` that sits lowest on the page (a form's own buttons come last), no decoy. */
export function findButton(
  re: RegExp,
  selectors: string[] = [],
  root?: Element,
  skip: (el: HTMLElement) => boolean = () => false,
): HTMLElement | null {
  for (const sel of selectors) {
    const w = deepQueryAll(sel, root).find(usable);
    if (w) return w;
  }
  const matches = preferSeen(controls(re, root).filter((el) => !skip(el)));
  return matches.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom).pop() ?? null;
}

/**
 * Whether the page's Apply controls are one posting's: links all to one place, at most two buttons (its top and
 * bottom Apply). A job list's lead to many (86 on Buynlarge's Lever board, 21 on Y Combinator's).
 */
export function oneApply(): boolean {
  const all = controls(RE_APPLY);
  const links = new Set(all.flatMap((el) => (el.closest("a[href]") as HTMLAnchorElement | null)?.href ?? []));
  return links.size <= 1 && all.length - all.filter((el) => el.closest("a[href]")).length <= 2;
}

/**
 * A posting's Apply that is no control at all: a div, or a link without an href, with a click handler (React's
 * listen at the root). Only entrance wordings, on something that shows as clickable; the innermost such element.
 */
function looseApply(): HTMLElement | null {
  const matches = deepQueryAll("div,span,li,a:not([href])").filter((el) => {
    if (el.childElementCount > 3 || el.closest(HOST_TAG)) return false;
    const t = collapse(el.textContent ?? "");
    return (
      t.length < 60 &&
      RE_APPLY_OPENING.test(t) &&
      (el.matches("a,[onclick],[tabindex]") || getComputedStyle(el).cursor === "pointer") &&
      usable(el)
    );
  });
  return matches.find((el) => !matches.some((m) => m !== el && el.contains(m))) ?? null;
}

/**
 * An Apply that is a link in the site's own menus: Torgue's French footer has a "Postuler" to its job search, below
 * the posting's own.
 */
const menuApply = (el: HTMLElement) =>
  RE_APPLY.test(labelOf(el)) &&
  applyInfo(el).kind === "link" &&
  !!el.closest("nav,footer,[role=navigation],[role=contentinfo]");
export const findApply = () =>
  findButton(RE_APPLY, WORKDAY.apply, undefined, menuApply) ?? findButton(RE_APPLY, WORKDAY.apply) ?? looseApply();
/** The progress bar's own "Review" (Phenom's <li role=button>): on the review page it was pressed in place of Submit. */
const stepTab = (el: HTMLElement) => /^review$/i.test(labelOf(el)) && !!el.closest("li,[role=tab]");
export const findSubmit = () => findButton(RE_SUBMIT, [], undefined, menuApply);
/** Oracle's "Submit · Review application": the second only asks its chat assistant for advice, and was pressed for good. */
const advises = (el: HTMLElement) => /^review (my |your |the )?application$/i.test(labelOf(el)) && !!findSubmit();
export const findNext = () => findButton(RE_NEXT, WORKDAY.next, undefined, (el) => stepTab(el) || advises(el));
const RE_SEND_APPLICATION =
  /^(submit( (my |your |the )?application)?|send (my )?application|complete (my )?application|submit and finish|confirm (and|&) submit|soumettre( (ma|la|votre) (candidature|demande))?|envoyer (ma|la|votre) (candidature|demande))$/i;
export const findSend = () => findButton(RE_SEND_APPLICATION);

/**
 * Presses a control the way a pointer would: at its center, on what is topmost there (Workday lays a click-catching
 * overlay over its buttons). A link opening a new window loads in this frame instead.
 */
export function press(el: HTMLElement) {
  uploadsSettled();
  const a = el.closest("a[href]") as HTMLAnchorElement | null;
  if (a && a.target === "_blank" && /^https?:/.test(a.href)) {
    location.href = a.href;
    return;
  }
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const top = document.elementFromPoint(at.x, at.y) as HTMLElement | null;
  pointerClick(top && (el.contains(top) || el.parentElement?.contains(top)) ? top : el, at);
}

/** A dialog offering job alerts, not asking for the application (Glassdoor's after its Apply: "Notify me when new … jobs"). */
const RE_ALERT_OFFER = /job alerts?|\bnotify me\b|\bupdate your (job )?preferences\b/i;
const RE_DECLINE =
  /^(skip( for now)?|not now|no,? thanks?( you)?|maybe later|passer( pour l['’]instant)?|pas maintenant|non,? merci|plus tard)$/i;
const declined = new WeakSet<Element>();

/**
 * Declines a job alert offered in a dialog over the page, once per dialog: its ticked boxes unticked first, since
 * Glassdoor's "Skip for now" still saves the alert its pre-ticked "Notify me" asks for (live, 2026-12-18). Never a
 * dialog with the application's own fields or buttons. Whether it pressed the decline.
 */
export function declineAlertOffer(): boolean {
  for (const d of deepQueryAll("dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]")) {
    if (declined.has(d) || !isVisible(d) || !RE_ALERT_OFFER.test(d.innerText)) continue;
    if (d.querySelector("input[type=password],input[type=file],[required],[aria-required=true]")) continue;
    if (findButton(RE_SUBMIT, [], d) || findButton(RE_NEXT, [], d) || findButton(RE_APPLY, [], d)) continue;
    const no = deepQueryAll(CLICKABLE, d).find((b) => RE_DECLINE.test(labelOf(b)) && usable(b) && pressable(b));
    if (!no) continue;
    declined.add(d);
    const ticked = () => [...d.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((c) => c.checked);
    for (const c of ticked()) c.click();
    if (ticked().length) return false; // a box that won't untick: declining would sign up for it
    press(no);
    return true;
  }
  return false;
}

const RE_PROFILE_SAVE = /\bsave\b[^?]{0,60}\bto (your|my) (presence|profile|account)\b[^?]{0,20}\?/i;

/**
 * Answers No to a dialog asking, on Submit, whether to keep the application's changes in the user's account (UKG: "You
 * have made changes to your documents. Would you like to save these changes to your presence?"): the application goes
 * on, the account stays as it was. Whether it pressed No.
 */
export function declineProfileSave(): boolean {
  for (const d of deepQueryAll("dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]")) {
    if (declined.has(d) || !isVisible(d) || !RE_PROFILE_SAVE.test(d.innerText)) continue;
    if (d.querySelector("input,select,textarea")) continue;
    const buttons = deepQueryAll(CLICKABLE, d).filter((b) => usable(b) && pressable(b));
    const no = buttons.find((b) => /^no$/i.test(labelOf(b)));
    if (!no || !buttons.some((b) => /^yes$/i.test(labelOf(b)))) continue;
    declined.add(d);
    press(no);
    return true;
  }
  return false;
}

const ALERTS =
  '[role=alert],[aria-live=assertive],[data-automation-id*="error" i],[class*="error" i]:not(input):not(textarea):not(select)';

/**
 * An alert that only says to wait. IBM's login "Please wait" read as its answer: the page was filled again as its
 * password page came, and "Log in" pressed there with no password. Its "Sending verification email" read as the page
 * to check the inbox from, before its code box came: the run waited for a link, and the code went unread.
 */
const RE_WAITING =
  /^(?:(?:active )?(?:loading|uploading|processing|submitting|saving)(?: indicator)?|sending(?: (?:you|your|an?|the))?(?: (?:verification|confirmation|security))? (?:e-?mail|code|link)|(?:one moment )?please(?: wait(?: while we [^.!?]{3,60})?)?|[\s.…,])+$/i;

/** Visible messages the page shows about the last step (errors, banners), as one text. */
export const alertText = () =>
  deepQueryAll(ALERTS)
    .filter(isVisible)
    .map(labelOf)
    .filter((t) => t.length > 2 && t.length < 300 && !RE_WAITING.test(t))
    .join(" | ");

/** Visible validation messages: the page refused a step. */
export function validationErrors(): HTMLElement[] {
  return deepQueryAll(`[aria-invalid="true"],${ALERTS}`).filter((el) => {
    if (!usable(el)) return false;
    if (el.getAttribute("aria-invalid") === "true") return true;
    const t = labelOf(el);
    // SuccessFactors' "Section has no errors" beside each section, read as a refused Submit.
    if (RE_WAITING.test(t) || /\bno errors?\b/i.test(t)) return false;
    return t.length > 2 && t.length < 300 && /required|invalid|error|must|please|enter|select|missing|problem/i.test(t);
  });
}

/** What the navigator may never press: other sites' sign-ins and Easy Apply, parsers, ways back or out. */
const RE_NAV_AVOID =
  /\b(withdraw|delete|remove|sign ?out|log ?out|cancel|unsubscribe|back|previous)\b|save (for later|as (a )?draft|draft)|\b(sign|log) ?(in|up)? with\b|\b(apply|continue|connect) with\b|easy apply|quick apply|autofill|auto-fill|use my last|job alert|annuler|précédent|\bretour\b|brouillon|supprimer|retirer|déconne|(postuler|continuer|connecter|connexion) (avec|via)\b|alerte/i;
/**
 * What the navigator names, pressed only if a person could: on the page, seen (not a honeypot button hidden for bots),
 * and not worded for bots or AI ("Automated applicants click here"), another site's sign-in or a way out.
 */
export function pressable(el: HTMLElement | undefined): el is HTMLElement {
  if (!el?.isConnected || el.closest(HOST_TAG)) return false;
  if (isSocialUrl(el.closest<HTMLAnchorElement>("a[href]")?.href ?? "")) return false;
  const label = labelOf(el);
  return !RE_NAV_AVOID.test(label) && pressableByPeople(el, label);
}
