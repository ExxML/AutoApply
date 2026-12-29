// What kind of step a YOLO run's page is, from the facts its driver reads off it (content/yolo/classify.ts). The
// wording tests live here, out of the content script every page loads.
import { RE_APPLIED, RE_SIGNUP_PATH } from "../../shared/constants";
import type { PageFacts, StepKind } from "../../shared/messages";
import { collapse } from "../../shared/normalize";

/** The form came back with its errors, whatever thanks it shows (SuccessFactors: "Please correct the errors below."). */
const RE_TURNED_DOWN =
  /\b(correct|fix|resolve|address) (the|these|any|all|following|errors?)\b[^.]{0,40}\b(errors?|fields?|issues?|problems?|below)\b|\berrors? (below|found|occurred)\b|\bfields? (is|are) (required|mandatory|invalid)\b/i;
const RE_BLOCKED =
  /just a moment|verify(ing)? (that )?you are (a )?human|access denied|attention required|unusual traffic|are you a robot|request unsuccessful|you have been blocked/i;
const RE_HARD_BLOCKED = /access denied|request unsuccessful|you have been blocked/i;
const RE_CLOSED =
  /(ce poste|cet emploi|cette offre|cet affichage) (n['’]est plus|est (maintenant )?(fermé|expiré|comblé|pourvu))|n['’]accept(e|ons) plus (de|les) (nouvelles )?candidatures|no longer (accepting|available|open|active)|\bnot accepting (any |new )*applications\b|(job|position|posting|role|requisition|opening) (has been |is )?(closed|filled|expired|removed|unavailable)|(page|job) (you('re| are) looking for )?(can'?t|cannot|could not) be found|(page|job) you('re| are) looking for (doesn'?t|does not|no longer) exists?|(page|job|position|posting|role) you(['’]re| are) looking for (is not|isn['’]?t) available|(job|position|posting|role|opportunity) is (currently )?(not |un)available\s*([.!\n]|$)|\b(page|job) not found\b|this job has expired/i;
const RE_VERIFY =
  /verify your (email|account|identity)|(verification|confirmation|security) (code|email|link)|check your (email|inbox)|we(['’]ve| have)? (just )?sent (you )?(an? )?(email|code|link|one[- ]time password)|enter the (\d+[- ]digit )?code|one[- ]time (pass)?code/i;
/** A second step set up at sign-in ("Multifactor authentication enrollment for email": its address, Send code). */
const RE_SECOND_STEP = /\b(multi-?factor|two-?(step|factor)) (authentication|verification)\b/i;
const RE_FORGOT = /forgot (your )?password|reset (your )?password/i;
/** A submission held until the emailed link opens ("Verify your email to complete your application"), not a mere notice. */
const RE_CONFIRM_FIRST =
  /\b(verify|confirm|activate) your (e-?mail|account|application|submission)( address)?\b[^.!\n]{0,40}\b(to|before|in order to) (complete|finish|submit|send|process)|\bto (complete|finish|submit) your (application|submission)\b[^.!\n]{0,40}\b(verify|confirm|click|follow|open)\b|\b(application|submission) (is|will) not (be )?(complete|submitted|sent|considered|processed|reviewed) until|\bwon'?t be (submitted|sent|considered|processed|reviewed) until/i;
/** The emailed link or code didn't take. */
const RE_VERIFY_FAILED =
  /\b(not|n't|unable to|failed to) (be |been )?(verified|confirmed|activated)|expired|invalid|no longer valid|already (been )?used|went wrong/i;
// SuccessFactors heads its page "Career Opportunities: Password Reset".
const RE_RESET = /(reset|new|change|create) (your )?password|password (reset|change)/i;
// Not "Already registered?", over a login (Ewing's Avature).
const RE_SIGNUP = /create (an |your )?account|sign ?up|(?<!\balready )register|new (user|candidate)/i;
/** "Report suspicious activity here" in a careers site's fraud banner (Oscorp) is not a flag on us. */
const RE_FLAGGED =
  /flagged as (possible )?spam|(detected|due to|because of) (some )?(unusual or )?suspicious activity|recaptcha (verification )?failed/i;
/** The site turned down our sign-up or sign-in: the address has an account whose password we don't hold. */
const RE_REFUSED =
  /account (with|for) this email|incorrect|invalid (email|password|credentials|username|login)|wrong (email|password|credentials)|account (might|may) be locked|not recognized/i;
/**
 * Of those, a sign-up's: the address has an account already. Dayforce: "Try again using a different email address".
 * Taleo: "This user name cannot be used to create a new candidate record."
 */
const RE_TAKEN =
  /already (exists|registered|in use|have an account)|email (address )?is (already )?(taken|registered)|existing (record|account|profile) with (that|this) e-?mail|try (again )?(with|using) (a different|another) e-?mail|user ?name cannot be used to create/i;
/** A "forgot password" form shown in place, under no heading of its own (Red Harbour Co's Avature: "Reset Password … Continue"). */
const RE_RESET_ASK = /\b(e-?mail|send) you an? (link|code|e-?mail)\b[^.]{0,40}\breset (your )?password/i;

const RE_NEWCOMER = /\b(first time|new) here\?|\bdon['’]?t (have an account|recogni[sz]e this e-?mail)\b/i;
/** A login's own page, before its password: "Log in to IBM. Don't have an account? Create an IBMid". */
const RE_ID_FIRST = /\b(log|sign) ?in to\b[^]{0,120}\bdon['’]?t have an account\b/i;
/** SuccessFactors, after a sign-up's passcode: "There is already an account with the email … Send Password Reset Email". */
const RE_ACCOUNT_EXISTS = /\balready an account with\b[^]{0,200}\bpassword reset\b/i;

/**
 * `hidden`: the run is in the hidden frame, where bot checks fail but a tab often passes them, or never shows them:
 * the frame is a cross-site one (the site's own cookies set by script are dropped, and Cloudflare's checks can't run)
 * in a document with no window or screen. Its bot checks are "blocked", for the tab retry. So is a step the run would
 * send while an invisible score check grades it: the frame's low score can file the application as spam unseen.
 * `sent`: the run pressed a Submit. Before that, a page still offering one confirms nothing, whatever it says: Umbrella's
 * review step, all the application's own words, was recorded as submitted.
 */
export function kindOf(f: PageFacts, hidden: boolean, sent = true): StepKind {
  const kind = stepKind(f, hidden, sent);
  return hidden && f.scored && /^(job|form|signin|signup|reset)$/.test(kind) ? "blocked" : kind;
}

function stepKind(f: PageFacts, hidden: boolean, sent: boolean): StepKind {
  if (f.captcha) return hidden ? "blocked" : "captcha";
  if (confirmFirst(f)) return "verify";
  // Nor a step still asking something, with a way on: Cornerstone's last one, an applicant's statement to agree to, has
  // these words in its legal text, and an application never sent was recorded as submitted.
  if (
    f.fields < 3 &&
    (sent || (!f.submits && !(f.requiredFields && f.onward))) &&
    !RE_TURNED_DOWN.test(f.alerts) &&
    (RE_APPLIED.test(f.text) || /\/(thanks|thank-you|confirmation|success|submitted)\b/i.test(f.path))
  )
    return "success";
  // In a tab, a challenge page ("Just a moment…", "Verify you are human") is the user's to pass, like a widget; a
  // block page is no check anyone can pass.
  if (f.text.length < 2000 && (RE_BLOCKED.test(f.text) || RE_BLOCKED.test(f.title)))
    return hidden || RE_HARD_BLOCKED.test(`${f.title} ${f.text}`) ? "blocked" : "captcha";
  if (f.fields < 2 && RE_CLOSED.test(f.text)) return "closed";
  if (!f.fields && !f.onward && RE_FLAGGED.test(f.text)) return hidden ? "blocked" : "flagged";
  // Only a page the run can't get past otherwise: a code box, a "check your inbox" page with little else, or Workday's
  // sign-in turning an unverified account away with an alert over its form. A form merely mentioning email is a form, in
  // an alert too: Eightfold's keeps "Verify your identity to review and update your profile" over the application of an
  // address it knows.
  if (
    (RE_VERIFY.test(f.text) && (f.codeInput || (!f.passwords && f.fields < 3))) ||
    (RE_VERIFY.test(f.alerts) && (f.codeInput || f.passwords > 0 || f.fields < 3)) ||
    // Its Submit then opens a dialog of its own for the emailed code.
    RE_VERIFY.test(f.dialog ?? "")
  )
    return "verify";
  // Not a posting for that work, or a form step of one's application.
  if (RE_SECOND_STEP.test(f.headings) && !f.passwords && f.fields < 3 && !f.requiredFields && !f.apply) return "verify";
  if (
    !f.passwords &&
    (RE_FORGOT.test(f.headings) || (f.fields < 3 && (RE_RESET_ASK.test(f.text) || RE_ACCOUNT_EXISTS.test(f.text))))
  )
    return "verify";
  if (f.passwords >= 2) return RE_RESET.test(f.headings) ? "reset" : "signup";
  // Cross Tech's /create-account is headed "Sign in" like its login: the address says which it is.
  if (f.passwords === 1)
    return (RE_SIGNUP.test(f.headings) && !/sign ?in|log ?in/i.test(f.headings)) || RE_SIGNUP_PATH.test(f.path)
      ? "signup"
      : "signin";
  // An email-first sign-in (Eightfold's "Email · Continue · First time here? Create an account"): no password yet.
  // Its address box and a heading that is only "Sign in": Workday's step "Create Account/Sign In" heads its sign-up too,
  // which reads as no fields while it renders. Named after the employer ("Biffco Career Center Login") when the
  // page offers newcomers an account: filled as a form, it said "We don't recognize this email" until the run gave up.
  if (
    !f.passwords &&
    f.fields === 1 &&
    RE_SIGNUP.test(f.text) &&
    (/(^|\|)\s*(sign ?in|log ?in)\s*(\||$)/i.test(f.headings) ||
      (/(^|\|)[^|/]*\b(sign ?in|log ?in)\s*(\||$)/i.test(f.headings) && RE_NEWCOMER.test(f.text)))
  )
    return "signin";
  // IBM's asks for its ID first, "Remember me" beside it: filled as a form, the run went on to reset the password of an
  // account it never had.
  if (f.fields > 0 && f.fields < 3 && f.onward && !f.apply && RE_ID_FIRST.test(f.text)) return "signin";
  // Its sign-up, asking the address alone: as a form step, "An account already exists with this email" ended the run.
  if (f.fields === 1 && /(^|\|)\s*sign ?up\s*(\||$)/i.test(f.headings) && /(sign|log) ?in\b/i.test(f.text))
    return "signup";
  // Not a page asking questions of its own (iCIMS's "Enter Your Information" email step beside an iframe): loading
  // the frame instead looped back to the posting.
  if (f.fields < 3 && !f.requiredFields && f.embedded) return "embedded";
  // A posting with a search box or two (Indeed's What / Where) is still a posting. More page chrome can produce
  // several scan-visible controls, so a real navigation link always opens the posting's application. A custom
  // entry CTA can do the same when there are no required application fields; native submits remain form steps so
  // validation/refills and the dry-run stop still apply.
  if (
    f.applyKind === "link" ||
    (f.applyKind === "entry" && !f.requiredFields && (f.fields < 3 || (!f.applyInForm && !f.onward)))
  )
    return "job";
  // A review step has nothing to fill, only the way on.
  if (f.fields > 0 || f.onward) return "form";
  return "unknown";
}

/**
 * Oracle opens the candidate's own page once an application is in, whatever that lists: a draft of another job there read
 * as a form, and the run opened it. `sent`: this run pressed Submit.
 */
export const oracleSent = (url: string, sent: boolean) =>
  sent && /^https:\/\/[^?#]+\/CandidateExperience\/[^?#]+\/my-profile\/?([?#]|$)/i.test(url);

/**
 * Workday sends an application submitted without an account to its job list, the application's id in the address, under
 * a dialog offering to create one: a sign-up, by its fields (Pawtucket). `last`: the run's step before.
 */
export const workdaySent = (url: string, last = "") =>
  last.startsWith("form|") &&
  /^https:\/\/[^/]+\.myworkday(jobs|site)\.com\/[^?#]*\?([^#]*&)?Job_Application_ID=\w/i.test(url);

/**
 * Whether a run can't have sent anything: no step held a form, nor followed an Apply. Its "submitted" is an earlier
 * application's: Nakatomi's posting, "You have already applied", was recorded as sent again.
 */
export const neverSent = (steps: string[]) =>
  !!steps.length &&
  !/\b(form|signup|captcha|embedded|flagged)\b|\bjob(>(success|unknown))+$/.test(
    steps.map((s) => s.split("|")[0]).join(">"),
  );

/** A sign-in turned down in plain text, no alert (Amazon's A to Z: "The login information you provided appears to be incorrect"; IBM's: "Incorrect IBMid or password"). */
const RE_LOGIN_WRONG =
  /\b(log-?in|sign-?in|user ?name|password|credentials|e-?mail)\b[^.!?\n]{0,60}\b(incorrect|invalid|wrong|(did|do|does)(n['’]t| not) match|not recognized)\b|\b(incorrect|invalid|wrong) (\w+ (or|and) )?(log-?in|user ?name|password|credentials|e-?mail)\b/i;

/**
 * A sign-in whose password works no more until it is reset. Workday: "You need to reset your password due to an
 * administrator request. Click Forgot Password to continue." Alchemax' had it pressed again and gave up.
 */
const RE_MUST_RESET =
  /\b(need|have|required|must) (to )?(reset|change) your password\b|\bpassword (has |is )?(expired|must be (reset|changed))\b/i;

/** A sign-up turned down for its address. */
export const taken = (f: PageFacts) => RE_TAKEN.test(f.alerts);

/** `last`: the run's step before. Text alone counts only on a sign-in that came back to itself. */
export const refused = (f: PageFacts, last = "") =>
  RE_REFUSED.test(f.alerts) ||
  taken(f) ||
  (f.passwords === 1 && RE_MUST_RESET.test(f.alerts)) ||
  (f.passwords === 1 && last.startsWith("signin|") && RE_LOGIN_WRONG.test(f.text));

/**
 * Only an error to read: Vehement's SuccessFactors ("An error occurred while processing your request") in the hidden frame,
 * which keeps no cookies the page needs. A tab opens it. Not one asking to be loaded again (Workday's), which is.
 */
export const errorPage = (f: PageFacts) =>
  !f.fields &&
  !f.onward &&
  f.text.length < 600 &&
  /\ban? (\w+ )?error (has )?occurred\b/i.test(f.text) &&
  !/\b(refresh|reload) the page\b/i.test(f.text);

/**
 * The site locked the account for a while. Dayforce: "This Account Is Locked", its page asking to check an email that
 * holds no link. Not Workday's guess at a refused password ("… or your account might be locked").
 */
const RE_LOCKED =
  /\baccount (is|has been|was) ((now|currently|temporarily) )*locked\b|\btoo many (failed |unsuccessful |incorrect |invalid )?(log-?in|sign-?in|password)[^.!?\n]{0,30}\battempts\b/i;
/** `last`: the run's step before. Plain text counts only on a page with nothing to fill that a sign-in led to. */
export const lockedOut = (kind: StepKind, f: PageFacts, last = "") =>
  kind !== "job" &&
  (!f.fields || signingIn(kind, f)) &&
  RE_LOCKED.test(`${f.headings}\n${f.alerts}\n${!f.fields && last.startsWith("signin|") ? f.text : ""}`);

/**
 * The security question an account step asks: only the user knows its answer, and a wrong guess counts toward a lock.
 * Dayforce's reset, past its emailed code: "In what city or town did your mother and father meet?"
 */
const RE_SECURITY_QUESTION =
  /[^.?!\n]*\b(mother|father|maiden|pet|childhood|(first|favou?rite) (car|job|school|teacher|concert|movie|book|food|colou?r)|(were you|you were) born|you gr[eo]w up)\b[^.?!\n]*\?|\bsecurity question\b/i;
export const securityQuestion = (kind: StepKind, f: PageFacts): string =>
  /^(verify|reset|signin)$/.test(kind) && f.fields > 0 && f.fields < 4
    ? (RE_SECURITY_QUESTION.exec(f.text)?.[0].trim() ?? "")
    : "";

/** A confirmation page that holds the application until its emailed link opens. */
export const confirmFirst = (f: PageFacts) => f.fields < 3 && !f.onward && RE_CONFIRM_FIRST.test(f.text);

/** The page after an emailed link or code says it didn't work (expired, already used). */
export const verifyFailed = (f: PageFacts) => RE_VERIFY_FAILED.test(f.text);

/** An account step, or a page of its own address asking only for one's email (Amazon's /authenticate). */
export const signingIn = (kind: StepKind, f: PageFacts) =>
  /^(signin|signup|reset|verify)$/.test(kind) ||
  (kind === "form" &&
    f.fields < 3 &&
    /(^|[/_-])(auth(enticat(e|ion)|orize)?|log-?in|sign-?in|sso)([/_.-]|$)/i.test(f.path));

/** What tells one step from the next, for loop detection. */
export const signature = (kind: StepKind, f: PageFacts) => `${kind}|${f.path}|${f.headings}|${f.fields}`;

/**
 * The same step for the third time, or an account step for the fifth whatever its fields: Planet Express's "Create account"
 * adds one more form beside its sign-in at each press, which went on until the time limit.
 */
export function looping(steps: string[], sig: string, account: boolean): boolean {
  const page = (s: string) => s.replace(/\|\d+$/, "");
  return (
    steps.filter((s) => s === sig).length >= 3 || (account && steps.filter((s) => page(s) === page(sig)).length >= 5)
  );
}

/** What a confirmation page says ("Thank you for applying…"): the lines from RE_APPLIED's match, else its headings. */
export function confirmation(f: PageFacts): string {
  const lines = f.text.split("\n").map(collapse).filter(Boolean);
  const i = lines.findIndex((l) => RE_APPLIED.test(l));
  return (i < 0 ? f.headings : lines.slice(i, i + 3).join(" ")).slice(0, 400);
}
