// Accounts on the employer's site (Workday needs one per company): sign in with stored credentials, else create
// them, then pass email verification with a link or code from the YOLO inbox.
import { computeAccessibleName } from "dom-accessibility-api";
import {
  EMAIL_WAIT_MS,
  NO_EMAIL,
  RE_APPLIED,
  RE_CONSENT,
  RE_OPTIONAL_CONSENT,
  RE_SF_HOST,
  RE_SIGNUP_PATH,
} from "../../shared/constants";
import { isErr, send } from "../../shared/messages";
import { workdayTenant } from "../../shared/workday";
import { setNativeValue, sleep, typeText, waitFor } from "../fill/events";
import { unlockAgreements } from "../fill/notices";
import { isOn } from "../fill/verify";
import { collapse } from "../../shared/normalize";
import { deepQueryAll } from "../scan/traverse";
import { pageLayout } from "../scan/cover";
import { labelElementFor } from "../scan/labels";
import { pressableByPeople, seenBox } from "../scan/traps";
import { isVisible } from "../scan/visibility";
import { codeInput, headings, visiblePasswords } from "./classify";
import { alertText, CLICKABLE, findButton, findSubmit, labelOf, press, pressable } from "./nav";

const RE_SIGNIN_BTN = /^(sign ?in|log ?in|continue|next|submit)$/i;
const RE_SIGNIN = /^(sign|log) ?in$/i;
const RE_SIGNUP_BTN = /^(create (an |a |my |your )?(new )?account|sign ?up|register|continue|next|submit)$/i;
// Avature (Yoyodyne): "Don't have a profile yet? … Create profile". SuccessFactors' newer sign-in (Weyland):
// a "Don't have an account yet?" link. IBM: "Create an IBMid". Dayforce: "Don't have an account? Create one now."
const RE_TO_SIGNUP =
  /^(create (an |a |my |your )?(new )?(account|profile|[a-z]+ ?id)|create one( now)?\.?|sign ?up|register|new user\??|don['’]?t have an account( yet)?\?.*)$/i;
// SuccessFactors: "Already a registered user? Please sign in".
const RE_TO_SIGNIN = /^((please )?(sign|log) ?in|already have an account\?.*)$/i;
/** A way to give the résumé, whose Continue shows once picked (Avature). */
export const RE_UPLOAD_WAY = /^(from (device|(my )?computer)|upload (a |your )?(cv|resume|résumé)( file)?)$/i;
const RE_FORGOT = /forgot (your )?password|reset (your )?password/i;
// What sends a reset or verification email from its form: never the "Sign In" beside it (Workday's sits below its
// Reset Password, and the lowest match was pressed, so the email was never sent).
const RE_SEND_BTN =
  /^(verify|confirm|continue|next|submit|send( (me )?(a |the )?(reset )?(link|email|code))?|reset( (my |your )?password)?)$/i;
const RE_SEND = /^send (me )?(a |the )?((password reset|verification|security|one[- ]time) )?(e-?mail|link|code)$/i;
// A code page's "Sign in" too: the code is the sign-in's second step.
const RE_VERIFY_BTN = new RegExp(`${RE_SEND_BTN.source}|^sign ?in$`, "i");
// What saves the new password on the page a reset link opens.
const RE_RESET_BTN = /^((reset|change|update|set|save)( (my |your )?(new )?password)?|submit|continue|next|confirm)$/i;
/** When this tab's page asked for an email (a password reset), so the sign-in it returns to waits for that email. */
const EMAIL_ASKED = "autoapply-email-asked";

/** The account a site's applications share: a Workday tenant's, a SuccessFactors company's, else the site's own. */
export function siteKey(href = location.href): string {
  const u = new URL(href);
  const h = u.hostname.toLowerCase();
  if (/\.myworkday(jobs|site)\.com$/.test(h)) return `workday:${workdayTenant(u)}`;
  // One SuccessFactors host serves many companies, each with its own accounts: Primatech's sign-in got another company's
  // password for career4.successfactors.com.
  if (!RE_SF_HOST.test(h)) return h.replace(/^www\./, "");
  // Its later pages can drop ?company= (Primatech's and Relecloud's sign-in, "/career?_s.crb=…"): the tab's last one stands,
  // remembered from every page the run saw (driver.ts). Unknown, it is no other company's: never the bare host's.
  let company = [...u.searchParams].find(([k]) => k.toLowerCase() === "company")?.[1]?.toLowerCase();
  try {
    if (company) sessionStorage.setItem("autoapply-sf-company", company);
    else company = sessionStorage.getItem("autoapply-sf-company") ?? undefined;
  } catch {
    // storage refused (a third-party frame's): the address alone
  }
  return `sf:${h}:${company ?? ""}`;
}

const emailInputs = () =>
  deepQueryAll("input").filter(
    (i) =>
      seenBox(i as HTMLInputElement) &&
      ((i as HTMLInputElement).type === "email" ||
        /e-?mail|user ?name|login/i.test(
          `${i.id} ${(i as HTMLInputElement).name} ${i.getAttribute("aria-label") ?? ""} ${i.getAttribute("data-automation-id") ?? ""} ${(i as HTMLInputElement).placeholder}`,
        )),
  ) as HTMLInputElement[];

async function type(el: HTMLInputElement, value: string) {
  el.focus();
  setNativeValue(el, "");
  await typeText(el, value, 0);
  el.dispatchEvent(new Event("blur", { bubbles: true }));
}

async function fillCredentials(email: string, password: string) {
  const page = pageLayout();
  const seen = (i: HTMLInputElement) => seenBox(i, page);
  for (const e of emailInputs().filter(seen)) await type(e, email);
  for (const p of visiblePasswords().filter(seen)) await type(p, password);
}

const consentLabel = (c: HTMLInputElement) =>
  c.labels?.[0]?.innerText ?? c.closest("label")?.innerText ?? c.getAttribute("aria-label") ?? "";

/**
 * Clicks the documents an agreement says were clicked: Dayforce's ("I clicked the links above and reviewed these
 * documents") counts only then, ticked before or after, and its sign-up went round until the run stopped (Hooli).
 * Opened, each would be a tab in front of the user.
 */
export function clickDocuments() {
  const boxes = deepQueryAll("input[type=checkbox]") as HTMLInputElement[];
  if (!boxes.some((c) => /\bclick(ed)? (on )?the links?\b/i.test(consentLabel(c)))) return;
  const stay = (e: Event) => e.preventDefault();
  addEventListener("click", stay);
  for (const a of deepQueryAll("a[href][target=_blank]")) if (isVisible(a) && RE_NOTICE.test(labelOf(a))) a.click();
  removeEventListener("click", stay);
}

/** The account form's required agreements ("I agree to the terms"), never its marketing opt-ins. */
function tickConsents() {
  clickDocuments();
  const page = pageLayout();
  for (const c of deepQueryAll("input[type=checkbox]") as HTMLInputElement[]) {
    const label = consentLabel(c);
    if (!seenBox(c, page) || !(c.required || RE_CONSENT.test(label)) || RE_OPTIONAL_CONSENT.test(label)) continue;
    if (!isOn(c)) c.click();
  }
}

const RE_NOTICE = /\b(acknowledge|privacy (notice|policy|statement)|data privacy|terms (of use|and conditions))\b/i;
const RE_NOTICE_TITLE = /\b(data privacy|privacy (notice|policy|statement)|terms (of use|and conditions))\b/i;
// Uroboros's SuccessFactors notice: "Acknowledge · Decline · Print".
const RE_ACCEPT_BTN = /^(i )?(accept|agree|acknowledge)( (and|&) continue)?$/i;
const accepted = new WeakSet<Element>();

function openNotice() {
  return deepQueryAll('dialog[open],[role="dialog"],[role="alertdialog"]').find((dialog) => {
    if (!isVisible(dialog)) return false;
    const heading = deepQueryAll('h1,h2,h3,h4,h5,h6,[role="heading"]', dialog).find(isVisible);
    const title = computeAccessibleName(dialog) || (heading ? labelOf(heading) : "");
    return RE_NOTICE_TITLE.test(title) && !RE_OPTIONAL_CONSENT.test(title) && !/\bcookies?\b/i.test(title);
  });
}

async function confirmNotice(findAccept: () => HTMLElement | null) {
  // A press while the dialog still opens can miss (Uroboros's stayed open): again until it goes.
  for (let k = 0; k < 3; k++) {
    const accept = (await waitFor(findAccept, 3000)) ?? ((await unlockAgreements()) ? findAccept() : null);
    if (!accept) break;
    await sleep(300);
    press(accept);
    if (await waitFor(() => !accept.isConnected || !isVisible(accept), 1500)) break;
  }
  await sleep(300);
}

/** Presses the accept button of a notice shown over the page. */
const acceptIn = (notice: Element) =>
  confirmNotice(() => {
    const accept = findButton(RE_ACCEPT_BTN, [], notice) ?? undefined;
    return pressable(accept) ? accept : null;
  });

/**
 * Accepts a privacy notice the page put over itself, with no questions of its own: Kiroshi's Eightfold opens its "Data
 * Privacy Agreement" once a résumé is chosen, and uploads it only then. Whether there was one.
 */
export async function acceptOpenNotice(): Promise<boolean> {
  const notice = openNotice();
  if (!notice || deepQueryAll("input:not([type=hidden]),select,textarea", notice).length) return false;
  await unlockAgreements(notice);
  if (!findButton(RE_ACCEPT_BTN, [], notice)) return false;
  await acceptIn(notice);
  return true;
}

/**
 * Presses OK on every message box over the page that asks nothing: OK is its only button, but for its ✕. Nova Scotia's
 * SuccessFactors opened one at each phone number typed ("Please ensure the Phone Number is 10 digits…"), and the form
 * under it read as an unknown page. Not one saying the application was sent, now or before. Whether there was one.
 */
export async function dismissAlerts(): Promise<boolean> {
  const oks = deepQueryAll('dialog[open],[role="dialog"],[role="alertdialog"]').flatMap((d) => {
    if (!isVisible(d) || RE_APPLIED.test(d.innerText) || /\balready applied\b/i.test(d.innerText)) return [];
    if (deepQueryAll("input:not([type=hidden]),select,textarea", d).length) return [];
    const buttons = deepQueryAll(CLICKABLE, d).filter((b) => isVisible(b) && !/^(close|[x×✕])?$/i.test(labelOf(b)));
    return buttons.every((b) => /^(ok(ay)?|got it)$/i.test(labelOf(b)) && pressable(b)) ? buttons.slice(0, 1) : [];
  });
  // The last opened is on top.
  for (const ok of new Set(oks.reverse())) press(ok);
  if (oks.length) await waitFor(() => !oks.some((b) => b.isConnected && isVisible(b)), 1500);
  return oks.length > 0;
}

/**
 * A required notice the page opens in a dialog to accept, with no box to tick: SuccessFactors' sign-up refused to go
 * on until "Acknowledge that you have read the Applicant Privacy Notice" was opened and accepted.
 */
export async function acceptNotices() {
  await dismissAlerts();
  if (await acceptOpenNotice()) return;
  const openers = deepQueryAll('[aria-haspopup="dialog"]').filter((opener) => {
    const label = `${opener.getAttribute("aria-label") ?? ""} ${opener.innerText}`;
    return RE_NOTICE.test(label) && !RE_OPTIONAL_CONSENT.test(label);
  });
  if (!openers.length) return;

  // Filling can open the notice before navigation runs. The modal hides the opener and the form from the scanner.
  const pending =
    openNotice() ??
    (openers.some((opener) => opener.getClientRects().length && opener.closest('[aria-hidden="true"]'))
      ? await waitFor(openNotice, 3000)
      : null);
  if (pending) {
    await acceptIn(pending);
    return;
  }

  for (const opener of openers) {
    if (accepted.has(opener) || !pressableByPeople(opener, labelOf(opener))) continue;
    accepted.add(opener);
    press(opener);
    await confirmNotice(() => findButton(RE_ACCEPT_BTN));
    // Only to be read (the terms of Maliwan's chatbot): left open, it hid the form and its Submit.
    const unread = openNotice();
    const close = unread && findButton(/^(close|dismiss|[x×✕])$/i, [], unread);
    if (close) press(close);
  }
}

/** `held`: the account is left alone for now (background/yolo/accounts.ts): the run ends, nothing else is pressed. */
export type AuthOutcome = { ok: true } | { fail: string } | { held: string };

/** One sign-in, sign-up or password-reset page. The next page tells the driver how it went. */
export async function handleAuth(
  kind: "signin" | "signup" | "reset",
  fillRest: () => Promise<unknown>,
): Promise<AuthOutcome> {
  const site = siteKey();
  if (kind !== "signup") remember(SIGNING_UP, null); // the site has the account
  const stored = await send({ type: "YOLO_CREDENTIAL", site, create: false });
  if (stored && "held" in stored) return stored;
  if (kind === "signin") {
    // Refused before, by this run or another: never tried again (three such tries locked Dayforce's account). A sign-in
    // that asks for the address first has its reset on the password's page.
    if (stored?.refused && visiblePasswords().length)
      return stored.exists ? forgotPassword() : refusedAccount("signin");
    if (!stored) {
      const toSignup = findButton(RE_TO_SIGNUP, ['[data-automation-id="createAccountLink"]']);
      if (toSignup) {
        press(toSignup);
        return { ok: true };
      }
      // A first-time applicant's résumé upload beside the login (Red Harbour Co's Avature): no account needed.
      const guest = (deepQueryAll("input[type=file]") as HTMLInputElement[]).some(
        (f) => !f.closest("form")?.querySelector("input[type=password]"),
      );
      // An account that exists already, asked for its password with no way to sign up (iCIMS' login.icims.com for
      // VanArsdel): reset it through the inbox, as when a sign-up is refused.
      if (!guest) return findButton(RE_FORGOT) ? forgotPassword() : { fail: "Needs an account it can't create" };
      await fillRest();
      let go = findButton(/^(continue|next)$/i);
      const way = go ? null : findButton(RE_UPLOAD_WAY);
      if (way) {
        // Trantor's does nothing until its cookie dialog is answered.
        const decline = findButton(/^(decline|reject)\b.*\bcookies$|^(decline|reject) all$/i);
        if (decline) {
          press(decline);
          await waitFor(() => !decline.isConnected || !isVisible(decline), 3000);
          await sleep(1000);
        }
        press(way);
        go = await waitFor(() => findButton(/^(continue|next)$/i), 3000);
      }
      if (!go) return { fail: "Couldn't upload a résumé as a first-time applicant" };
      press(go);
      return { ok: true };
    }
    await fillCredentials(stored.email, stored.password);
    const b = findButton(RE_SIGNIN_BTN, ['[data-automation-id="signInSubmitButton"]']);
    if (!b) return { fail: "No sign-in button" };
    press(b);
    return { ok: true };
  }
  const toSignin = kind === "signup" ? await signinInstead() : null;
  if (toSignin) {
    // The sign-in itself, beside the ways to sign up (Avature), not a link to it: pressed with its boxes empty, it went
    // nowhere.
    const [box, more] = visiblePasswords();
    if (
      stored &&
      box &&
      !more &&
      toSignin.matches("[type=submit],button:not([type])") &&
      box.form?.contains(toSignin)
    ) {
      if (stored.refused) return forgotPassword();
      await fillCredentials(stored.email, stored.password);
    }
    press(toSignin);
    return { ok: true };
  }
  const creds = await send({ type: "YOLO_CREDENTIAL", site, create: true });
  if (!creds) return { fail: "Couldn't store a password" };
  if ("held" in creds) return creds;
  await fillCredentials(creds.email, creds.password);
  await fillRest(); // name, country and the like on longer sign-up forms
  tickConsents();
  await acceptNotices();
  await sleep(300);
  const b = (kind === "reset" && findButton(RE_RESET_BTN)) || findSignup();
  if (!b) return { fail: "No create-account button" };
  // The password is in another form than the button's, a login's beside the ways to apply (Avature): it isn't sent, and
  // no account is made yet. Its Register form, next, was left to sign in with a password the site never got.
  const login = visiblePasswords()[0]?.closest("form");
  if (kind === "signup" && login && b.closest("form") && !login.contains(b)) remember(SIGNING_UP, String(Date.now()));
  press(b);
  return { ok: true };
}

/**
 * An account we made before: sign in rather than sign up again, unless that sign-in was refused (refusedAccount) and
 * the site didn't say the address has an account.
 */
export async function signinInstead(): Promise<HTMLElement | null> {
  if (resigning() || within(SIGNING_UP)) return null;
  const stored = await send({ type: "YOLO_CREDENTIAL", site: siteKey(), create: false });
  if (!stored || "held" in stored || (stored.refused && !stored.exists)) return null;
  return findButton(RE_TO_SIGNIN, ['[data-automation-id="signInLink"]']);
}

/**
 * The way to sign up beside a sign-in guarded by a CAPTCHA (Cyberlife's SuccessFactors), when the site has no account
 * of ours yet: that check is only for signing in.
 */
export async function signupInstead(): Promise<HTMLElement | null> {
  if (visiblePasswords().length !== 1 || !findButton(/^(sign ?in|log ?in)$/i)) return null;
  const way = findButton(RE_TO_SIGNUP, ['[data-automation-id="createAccountLink"]']);
  return way && !(await send({ type: "YOLO_CREDENTIAL", site: siteKey(), create: false })) ? way : null;
}

/** A sign-in that opens on a choice of providers (Workday's "Sign in with Apple / Google / email"): email shows the form. */
export const emailSignIn = () =>
  findButton(/^(sign ?in|log ?in|sign ?up|continue|register) with (your )?e-?mail( address)?$/i, [
    '[data-automation-id="SignInWithEmailButton"]',
  ]);

/** An application that opens on "Already Have an Account? Sign In", nothing else to answer (Dayforce). */
export const accountGate = () => (/(^|\| )already have an account\?/i.test(headings()) ? findButton(RE_SIGNIN) : null);

/** A login asked for inside the application form itself (iCIMS' Candidate Profile): set it; the rest is a form. */
/** A sign-up form's create-account button. */
export const findSignup = () => findButton(RE_SIGNUP_BTN, ['[data-automation-id="createAccountSubmitButton"]']);
/**
 * The button of a sign-up page asking no password, which reads as a form step: UKG's Register ("Create account" under a
 * name, a phone number and a CAPTCHA) was filled three times and never sent (Nakatomi).
 */
export const findRegister = () =>
  RE_SIGNUP_PATH.test(location.pathname) && !visiblePasswords().length && !findSubmit() ? findSignup() : null;

export async function setLogin(): Promise<AuthOutcome> {
  const creds = await send({ type: "YOLO_CREDENTIAL", site: siteKey(), create: true });
  if (!creds) return { fail: "Couldn't store a password" };
  if ("held" in creds) return creds;
  remember(SIGNING_UP, String(Date.now()));
  await fillCredentials(creds.email, creds.password);
  return { ok: true };
}

/** When this tab's sign-in sent the run to sign up again (refusedAccount), so the sign-up makes a new password. */
const RESIGNUP = "autoapply-resignup";
/** When this tab filled a sign-up form: shown again with its errors, it has no account to sign in to yet. */
const SIGNING_UP = "autoapply-signing-up";
const within = (key: string) => {
  try {
    return Date.now() - Number(sessionStorage.getItem(key) ?? 0) < 20 * 60_000;
  } catch {
    return false;
  }
};
const resigning = () => within(RESIGNUP);

/** Sign-ins that keep no account until its last step: UKG's (signin-ca.ultipro.ca, signin-us.ukg.net…), IBM's, Dayforce's. */
const RE_UNKEPT_SIGNIN =
  /^(signin(-[a-z0-9]+)?\.(ultipro\.(com|ca)|ukg\.net)|login\.ibm\.com|dfid\.dayforcehcm\.com)$/i;

/**
 * The site turned down the password held, or the sign-up. SuccessFactors keeps no account whose emailed passcode was
 * never entered: its sign-in refuses the password saved for it and its reset sends nothing (Duff, Lincoln
 * Electric), so it signs up again first, once. UKG's likewise until its Register page (with its CAPTCHA) is sent
 * (Hammond, Nakatomi), IBM's until its emailed code is entered, and Dayforce's reset has a CAPTCHA (Hooli). Elsewhere, and a refused sign-up, reset the password by email.
 */
export async function refusedAccount(kind: "signin" | "signup" | "reset", taken = false): Promise<AuthOutcome> {
  // An account with no password (Eightfold emails a code instead): the address signs in, or signs up.
  const passwordless = !visiblePasswords().length;
  const toSignin = kind === "signup" && passwordless && findButton(RE_TO_SIGNIN);
  if (toSignin) {
    press(toSignin);
    return { ok: true };
  }
  // A CAPTCHA or code turned down says nothing of the password.
  const said = alertText();
  if (!passwordless && !/captcha|robot|\bcode\b/i.test(said) && (taken || kind === "signin"))
    await send({ type: "YOLO_ACCOUNT", site: siteKey(), event: taken ? "taken" : "refused" });
  // A sign-up page with no reset of its own (Dayforce): its sign-in has one.
  const back =
    taken &&
    !findButton(RE_FORGOT) &&
    (findButton(RE_TO_SIGNIN) ??
      // findButton never goes "back".
      deepQueryAll("a,button").find(
        (e) => /^back to (the )?(log|sign)[- ]?in( page)?$/i.test(labelOf(e)) && pressableByPeople(e, labelOf(e)),
      ));
  if (back) {
    remember(RESIGNUP, String(Date.now())); // there is an account: that sign-in leads to no other sign-up
    press(back);
    return { ok: true };
  }
  const unkept = passwordless || siteKey().startsWith("sf:") || RE_UNKEPT_SIGNIN.test(new URL(location.href).hostname);
  return (kind === "signin" && unkept && signUpAgain()) || forgotPassword();
}

/** Goes to the sign-up once more, for an account that was never made: null when it did already, or has no way there. */
function signUpAgain(): AuthOutcome | null {
  if (resigning()) return null;
  const toSignup = findButton(RE_TO_SIGNUP, ['[data-automation-id="createAccountLink"]']);
  remember(RESIGNUP, String(Date.now()));
  // Not when the frame's storage is refused: a sign-up it can't remember would come back here.
  if (!toSignup || !resigning()) return null;
  press(toSignup);
  return { ok: true };
}

/**
 * The password reset's email never came: the site has no such account ("…if an account exists for this email address",
 * Workday). A sign-up cut off by a browser restart leaves its password in the vault, refused from then on (Red Meadow Co).
 */
const noReset = (message: string): AuthOutcome => (message === NO_EMAIL && signUpAgain()) || { fail: message };

/** "This email is already registered" with no password stored: reset it through the inbox. */
export async function forgotPassword(): Promise<AuthOutcome> {
  const link = findButton(RE_FORGOT, ['[data-automation-id="forgotPasswordLink"]']);
  if (!link) return { fail: "Account exists; no password reset" };
  const r = await send({ type: "YOLO_ACCOUNT", site: siteKey(), event: "reset" });
  if (r?.held) return { held: r.held };
  press(link);
  return { ok: true };
}

/** This tab's note across the site's pages (null clears it); a frame refused storage keeps none. */
function remember(key: string, value: string | null): string | null {
  try {
    const old = sessionStorage.getItem(key);
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
    return old;
  } catch {
    return null;
  }
}

/**
 * A sign-in shown again after its "forgot password" form sent the email (Workday's goes back to Sign In): the password
 * held is the one it refused, so the run follows the emailed reset link instead. Null when this tab asked for no email
 * in the last 20 minutes.
 */
export async function awaitReset(): Promise<AuthOutcome | null> {
  const at = Number(remember(EMAIL_ASKED, null));
  if (!at || Date.now() - at > 20 * 60_000) return null;
  // A minute's slack: the email's timestamp and this clock can disagree.
  const r = await send({ type: "YOLO_WAIT_EMAIL", since: at - 60_000, want: "link" });
  if (isErr(r)) return noReset(r.error.message);
  if (!r.link) return { fail: "No password reset link" };
  location.href = r.link;
  return { ok: true };
}

/**
 * The boxes a code goes in: its own, or a row of one-character boxes, one character each (Oracle's six "digit N of
 * six"): the whole code typed into the first left only its first digit there.
 */
function codeBoxes(first: HTMLInputElement, code: string): HTMLInputElement[] {
  let row: HTMLInputElement[] = [];
  for (let p = first.parentElement, i = 0; p && i < 4 && row.length < 2; p = p.parentElement, i++)
    row = (deepQueryAll("input", p) as HTMLInputElement[]).filter((x) => x.type !== "hidden" && seenBox(x));
  const box = (x: HTMLInputElement) =>
    x.maxLength === 1 || /\bdigit\b|code|otp|pin/i.test(`${x.id} ${x.name} ${x.getAttribute("aria-label") ?? ""}`);
  return row.length > 1 && row.length === code.length && row.every(box) ? row : [first];
}

/**
 * Of a sign-in's ways to verify, the one the run can answer: IBM's "Email: A one-time access code sent to your email
 * address" card, beside authenticator apps and security keys.
 */
function emailMethod(): HTMLElement | null {
  if (!/\b(verification|authentication) method|multi-?factor|two-?(step|factor)\b/i.test(document.body.innerText))
    return null;
  const cards = deepQueryAll("div,li,label,fieldset,button,a").filter((e) => {
    const t = collapse(e.textContent ?? "");
    return t.length < 200 && /^e-?mail.*\bcode\b/i.test(t) && isVisible(e) && getComputedStyle(e).cursor === "pointer";
  });
  return cards.find((e) => !cards.some((c) => c !== e && e.contains(c))) ?? null;
}

/** "Where would you like to receive a verification code?", above the phone and the email it can go to (ADP's). */
const RE_CODE_ROUTE = /\b(where|how)\b[^.?!\n]{0,60}\b(receive|get|sen[dt])\b[^.?!\n]{0,60}\bcode\b/i;
/** Of the places a code can be sent, the run's email: only it can be read. */
function emailRoute(email: string): HTMLElement | null {
  if (!RE_CODE_ROUTE.test(document.body.innerText)) return null;
  const options = deepQueryAll("*").filter(
    (e) => e.matches("input[type=radio],[role=radio],label") || /-radio(-button)?$/i.test(e.tagName),
  );
  const address = email.toLowerCase();
  const named = options.filter((e) => {
    const words = collapse((e instanceof HTMLInputElement ? labelElementFor(e) : e)?.textContent ?? "").toLowerCase();
    // Part of it may be masked: "a•••@example.com".
    return words.includes(address) || /^(e-?mail\b|[\w.+-]{0,3}[*•.…]{2,}[\w.+-]*@)/.test(words);
  });
  const o = named.at(-1);
  return o instanceof HTMLInputElement ? (labelElementFor(o) ?? o) : (o ?? null);
}

/** A "check your inbox" page: follows the emailed link, or types the emailed code. */
export async function handleVerify(since: number, email: string): Promise<AuthOutcome> {
  // Not a sign-in's address, under "An email has been sent to you. Please verify your account." (Woodgrove's Workday).
  const ask = visiblePasswords().length ? undefined : emailInputs().find((e) => !e.value);
  const method = ask || codeInput() ? null : emailMethod();
  if (method) {
    press(method);
    return { ok: true };
  }
  const route = codeInput() ? null : emailRoute(email);
  if (route && !Number(remember(EMAIL_ASKED, String(Date.now())))) {
    press(route);
    const b = await waitFor(
      () => findButton(/^(send|get|request)( (me )?(a |the |my )?code)?$/i) ?? findButton(RE_SEND_BTN),
      3000,
    );
    if (!b) return { fail: "No button to send the emailed code" };
    press(b);
    return { ok: true };
  }
  // The email is one press away, its address known: an "account already exists" page's reset (Dharma), Amazon's
  // "Select an email address to receive a verification code" (one listed, selected).
  const sender = ask || codeInput() ? null : findButton(RE_SEND);
  if (sender) {
    const before = remember(EMAIL_ASKED, String(Date.now()));
    if (!Number(before)) {
      press(sender);
      return { ok: true };
    }
    remember(EMAIL_ASKED, before); // asked already: its email, below
  }
  // A page saying it sent a code can draw its box a moment later; without one, the email holds a link.
  const input =
    codeInput() ?? (/\b(code|passcode|pin)\b/i.test(document.body.innerText) ? await waitFor(codeInput, 5000) : null);
  // "Forgot password" asks for the address first.
  if (ask && !input) {
    const page = pageLayout();
    // Taleo asks for the user name too, which is the address, and sends it with "OK".
    for (const e of emailInputs().filter((e) => e === ask || (!e.value && seenBox(e, page)))) await type(e, email);
    const b = findButton(RE_SEND_BTN) ?? findButton(/^ok$/i);
    if (!b) return { fail: "No button to send the reset email" };
    press(b);
    remember(EMAIL_ASKED, String(Date.now()));
    return { ok: true };
  }
  // This page waits for the email itself: the one it was just asked for, when it was (an earlier run's email from the
  // same site is no answer to it).
  const asked = Number(remember(EMAIL_ASKED, null));
  if (asked) since = Math.max(since, asked - 60_000);
  // A code is sent as its page shows: an earlier attempt's (Queen Consol's, 10 minutes before) is no longer valid, and typing
  // it costs one of the site's few tries.
  if (input) since = Math.max(since, Date.now() - 60_000);
  const mail = send({ type: "YOLO_WAIT_EMAIL", since, want: input ? "code" : "link" });
  // Oracle's takes some seconds over the code just typed, its box still shown (Proseware): it asks for no other.
  const gone = waitFor(() => !!input && !codeInput(), EMAIL_WAIT_MS);
  const r = await Promise.race([mail, gone.then((g) => (g ? null : mail))]);
  if (!r) return { ok: true };
  if (isErr(r)) return asked ? noReset(r.error.message) : { fail: r.error.message };
  if (r.link) {
    location.href = r.link;
    return { ok: true };
  }
  if (!input || !r.code) return { fail: "No verification code" };
  const boxes = codeBoxes(input, r.code);
  for (const [k, box] of boxes.entries()) await type(box, boxes.length > 1 ? r.code[k] : r.code);
  const b = findButton(RE_VERIFY_BTN);
  if (b) press(b);
  return { ok: true };
}
