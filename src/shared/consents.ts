import {
  isAiReview,
  profileConsentAnswer,
  RE_CONSENT,
  RE_INTERVIEW_RECORDING,
  RE_OPTIONAL_CONSENT,
  type ProfileConsents,
} from "./constants";
import type { Decision, FieldDescriptor } from "./types";

/** Independent consent boxes, rather than several possible answers to one consent question. */
export function consentBoxes(f: FieldDescriptor, prefs: ProfileConsents): boolean {
  return (
    f.kind === "checkbox_group" &&
    !!f.options?.length &&
    f.options.every((o) => profileConsentAnswer(o, prefs) !== null || RE_CONSENT.test(o) || RE_OPTIONAL_CONSENT.test(o))
  );
}

const ACCEPTS = /^(yes\b|(i )?(consent|agree|accept|acknowledge)\b|opt[ -]?in\b)/i;
const DECLINES = /^(no\b|(i )?(do not|don['’]t|decline|disagree|refuse|withhold)\b|opt[ -]?out\b)/i;
/** Words that ask for a permission themselves. */
const asksConsent = (text: string) =>
  RE_CONSENT.test(text) ||
  RE_INTERVIEW_RECORDING.test(text) ||
  isAiReview(text) ||
  /\b(agree|accept|allow|permission|opt[ -]?(in|out)|okay|happy|would you like|do you want|may we|can we)\b/i.test(
    text,
  );
/**
 * What a question says of consents: with its hint, unless it asks something of its own. "Will you require sponsorship?"
 * isn't about job alerts for a note beside it that mentions other roles.
 */
const consentText = (f: FieldDescriptor) =>
  f.label.includes("?") && !asksConsent(f.label) ? f.label : `${f.label} ${f.hint ?? ""}`;
/** Whether it can be answered as a permission: not a list of states, nor a box to write conferences in. */
function permits(f: FieldDescriptor): boolean {
  if (asksConsent(f.label)) return true;
  if (f.kind === "text" || f.kind === "textarea" || f.kind === "contenteditable") return false;
  if (!f.options?.length || f.kind === "checkbox_group" || f.options.length <= 2) return true;
  // "Any roles" / "Only this role" / "Not interested" choose a permission too.
  const choice = /\b(only|without|never|interested|do not|don['’]t)\b/i;
  return f.options.some((o) => ACCEPTS.test(o.trim()) || DECLINES.test(o.trim()) || choice.test(o));
}

/** Also protect Profile consents inside a mixed group with a generic heading such as "Preferences". */
export function matchesProfileConsent(f: FieldDescriptor, prefs: ProfileConsents): boolean {
  if (!permits(f)) return false;
  const text = consentText(f);
  // Long answers stating facts about the candidate are not outreach opt-ins merely because a hint mentions roles.
  if (
    f.kind !== "checkbox_group" &&
    f.options?.some((o) => o.split(/\s+/).length > 3) &&
    !RE_CONSENT.test(text) &&
    !RE_INTERVIEW_RECORDING.test(text) &&
    !isAiReview(text) &&
    profileConsentAnswer(text.split("?")[0], prefs) === null
  )
    return false;
  return (
    profileConsentAnswer(text, prefs) !== null ||
    (consentBoxes(f, prefs) && f.options!.some((o) => profileConsentAnswer(o, prefs) !== null))
  );
}

/** The same decision for the initial mapping and review, before any AI answer or Autofill consent setting. */
export function profileConsentDecision(f: FieldDescriptor, prefs: ProfileConsents): Decision | null {
  if (!matchesProfileConsent(f, prefs)) return null;
  const base = { fieldId: f.id, confidence: "high" as const, sources: ["background"] };
  // Mixed boxes need the consent handler's settings for the boxes that Profile does not own.
  if (consentBoxes(f, prefs)) return { ...base, action: "consent" };
  const answer = profileConsentAnswer(consentText(f), prefs);
  const flag = (note: string): Decision => ({ ...base, action: "flag", note });
  if (!answer) return { ...flag("Consent not set in your Profile"), unset: true };
  if (f.kind === "checkbox") return { ...base, action: "fill", checked: answer === "yes" };
  if (!f.options && (f.kind === "dropdown" || f.kind === "typeahead"))
    return { ...base, action: "fill", intendedAnswer: answer === "yes" ? "Yes" : "No" };
  // Boxes for "I Agree" and "I Do Not Agree" (Greenhouse) are one choice all the same.
  const either =
    f.options?.length === 2 &&
    [ACCEPTS, DECLINES].every((x) => f.options!.filter((o) => x.test(o.trim())).length === 1);
  if (!either && (f.multiple || f.kind === "checkbox_group" || f.kind === "multiselect"))
    return flag("Confirm the choices for your Profile consent preference");
  const re = answer === "yes" ? ACCEPTS : DECLINES;
  const hits = f.options?.flatMap((o, i) => (re.test(o.trim()) ? [i] : [])) ?? [];
  // Two-way choices: ANY ROLES / ONLY THE ROLE I AM APPLYING FOR; Umbrella's "ready to continue with my application
  // involving artificial intelligence" / "… without my application …".
  if (!hits.length && f.options?.length === 2) {
    const less = f.options.map((o) => /\b(only|without)\b/i.test(o));
    if (less[0] !== less[1]) hits.push(less.indexOf(answer === "no"));
  }
  return hits.length === 1
    ? { ...base, action: "fill", optionIndexes: hits, intendedAnswer: f.options![hits[0]] }
    : flag("No unambiguous option matches your Profile consent preference");
}
