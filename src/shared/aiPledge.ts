// Questions about AI's part in the application itself: a promise that none helped with it ("I certify that this
// application was not filled out by an AI tool"), or whether any did ("Did you use ChatGPT to write your answers?").
// AutoApply's filling makes the first untrue. YOLO accepts them or leaves them to the user (YOLO Mode → Filling).
import type { FieldDescriptor } from "./types";

/** Why YOLO left one: also how the page tells it from a blank Profile field. */
export const PLEDGE_NOTE = "Asks about AI’s part in this application (Leave for me)";

const AI = String.raw`\b(?:a\.?i\b\.?|artificial intelligence|chat ?gpt|gpt|claude|gemini|copilot|llms?|(?:large )?language models?|chatbots?)`;
/** The application, or what goes in it. Not one the applicant built ("LLM applications", "your application code"). */
const APPLICATION = String.raw`(?:\b(?:this|your|my|the|job|an?|any part of (?:the|this|your))\s+(?:\w+\s+)?application\b(?!\s+(?:development|code|design|security|software|layer|testing|performance|architecture))|\bapplication (?:questions?|process|form|materials?|answers?|responses?)\b|\b(?:this|the) (?:form|questionnaire)\b|\b(?:my|your|these|the|any|all|written|following|above) (?:\w+\s+)?(?:answers?|responses?|submissions?|questions|materials|essays?)\b|\b(?:my|your) (?:résumé|resume|cv|cover letter)\b|\bcover letters?\b|\b(?:recruiting|recruitment|hiring|selection) process\b)`;
/** AI used by someone to write or fill something. */
const USED = String.raw`(?:\b(?:use|uses|used|using|usage|rely|relied|relying|help|helped|assist\w*|aid|support)\b[^.?!\n]{0,60}${AI}|\b(?:written|generated|created|completed|produced|prepared|drafted|answered|filled|done)\b[^.?!\n]{0,90}${AI}|${AI}[- ](?:generated|written|assisted|created|produced|use|usage|assistance)\b|${AI}[^.?!\n]{0,60}\b(?:used|fill(?:ed|ing)?|(?:write|wrote|generate|complete|answer|help|assist|draft|prepare)\w*)\b)`;
const NOT = String.raw`\b(?:not|n['’]t|never|no|nor|without|free (?:of|from)|prohibit\w*|forbid\w*|disqualif\w*|reject\w*|refrain|independently|personally)\b|n['’]t\b`;
const ASKS = String.raw`\b(?:did|have|has|was|were|is|are|do|does)\b[^.!\n]*\?|\b(?:if you|i(?: have|['’]ve)?|whether you|how you|whether)\s+(?:\w+\s+)?(?:use|used|using)\b`;
const PROMISES = /\b(?:certif(?:y|ies)|confirm|agree|attest|acknowledge|understand|declare|affirm|promise|pledge)\b/i;
/** The employer's own AI reading applications, which Profile consents answer. */
const THEIRS =
  /\b(?:screen\w*|review\w*|evaluat\w*|assess\w*|match\w*|recruiters?|rank\w*|score\w*|we (?:may |might |will |also )*use|uses ai|(?:your|our) (?:personal )?data)\b/i;
const OWN_WORDS =
  /\b(?:my|your) own(?:,? original)?,? (?:words|work|writing)\b|\bown (?:words|work)\b[^.?!\n]*\bwithout\b/i;

const has = (re: string) => new RegExp(re, "i");
const [RE_USED, RE_NOT, RE_ASKS, RE_APPLICATION] = [USED, NOT, ASKS, APPLICATION].map(has);

const about = (sentence: string): boolean =>
  RE_APPLICATION.test(sentence) &&
  ((RE_USED.test(sentence) && !THEIRS.test(sentence) && (RE_NOT.test(sentence) || RE_ASKS.test(sentence))) ||
    // "I confirm my answers are entirely my own work" says the same without naming AI.
    (PROMISES.test(sentence) && OWN_WORDS.test(sentence)));

/**
 * Whether a field asks about AI's part in this application, or for a promise that it had none. Not a promise about the
 * interview alone, which the applicant can keep, nor a request on an essay ("please answer without AI").
 */
export function asksAiPledge(f: Pick<FieldDescriptor, "kind" | "label" | "hint" | "options">): boolean {
  const parts = [f.label, f.hint ?? "", ...(f.kind === "file" ? [] : (f.options ?? []).filter((o) => o.length > 20))];
  const text = parts.join("\n");
  const essay =
    (f.kind === "textarea" || f.kind === "contenteditable") && !/^(?:if you\b|[^.!\n]*\?\s*$)/i.test(f.label);
  if (essay && !PROMISES.test(text)) return false;
  return text.split(/(?<=[.!?])\s+|\n/).some(about);
}
