// "Follow instructions in the job posting": what a posting asks every applicant to put in their application, often to see
// who read it: "start your cover letter with the word teal", "in your application, tell us about a robot you built".
// Patterns can't tell those from "submit your résumé in English", so they only pick out the sentences that might be one
// (about 3% of postings have any), and the AI says which are (background/services/findRequests.ts).
import { clip, normalize } from "./normalize";

/** One the AI found. `words`: the exact ones it asks for, if any. `resume`: it must be in the résumé itself. */
export interface PostingRequest {
  text: string;
  words?: string;
  resume?: boolean;
}

const VERB = String.raw`(?:includ(?:e|ing)|mention(?:ing)?|start(?:ing)?|begin(?:ning)?|writ(?:e|ing)|add(?:ing)?|answer(?:ing)?|put(?:ting)?|use|using|state|say|tell(?:ing)? us|referenc(?:e|ing)|shar(?:e|ing)|describ(?:e|ing)|explain(?:ing)?|type|list|quot(?:e|ing)|prov(?:e|ing)|show(?:ing)? us|let us know|respond|title|name|contain|highlight(?:ing)?)`;
const PLACE = String.raw`(?:your (?:\w+ ){0,2}(?:applications?|cover letters?|resume|résumé|cv|answers?|responses?|submission|message|note)|(?:the|an?) (?:application|cover letter|resume|résumé)\b(?! (?:security|services?|layer|development|code|design|performance|architecture|engineer\w*|is|has)\b)|cover letters?|when (?:you )?apply(?:ing)?\b|how to apply|to apply,|in (?:the|your) (?:\w+ ){0,2}(?:section|box|comments?|message)\b|in the form below)`;
const ASK = new RegExp(
  [
    String.raw`\b${VERB}\b[^.!?\n]{0,160}\b${PLACE}`,
    String.raw`\b${PLACE}[^.!?\n]{0,160}\b${VERB}\b`,
    // "…shows you've actually read all this"
    String.raw`\b(?:shows?|prov(?:e|es|ing)|ensure|demonstrate|know|confirm|so we know|proof)\b[^.!?\n]{0,40}\byou(?:['’]ve| have)?\s+(?:\w+\s+)?read\b`,
  ].join("|"),
  "gi",
);
/** Ordinary lines about applying: accommodations, privacy, scams, agencies, AI policies, encouragement. */
const ORDINARY =
  /accommodat|disabilit|privacy|scam|fraud|impersonat|agenc(?:y|ies)|third[- ]part|unsolicited|equal (?:opportunit|employ)|criminal|e-verify|data protection|gdpr|protected (?:class|veteran)|opt[- ]out|sponsorship|background check|falsif|misrepresent|by (?:submitting|applying|clicking)|submitting your|encouraged? (?:you )?to|encourage (?:applicants|people|candidates)|we (?:may|will)\b|will (?:be )?(?:review|contact|consider|process)|process(?:ed|ing)? (?:your|of|through)|if you (?:need|require|have any questions)|deadline|applicant tracking|personal (?:data|information)|(?:use|using|use of) (?:gen|generative |an )?(?:ai|artificial intelligence)\b/i;
const AROUND = 200;
const MAX = 12;

/** The passages of a posting that may ask something of every applicant, in order. */
export function requestPassages(text: string): string[] {
  const out: string[] = [];
  let end = -1;
  for (const m of text.matchAll(ASK)) {
    const at = m.index;
    if (at < end) continue;
    // Its sentence. Postings lose their line breaks, so a long one is cut short around it.
    const before = text.slice(Math.max(0, at - AROUND), at);
    const after = text.slice(at + m[0].length, at + m[0].length + AROUND);
    const stop = /[.!?\n](?=\s|$)/.exec(after);
    const to = at + m[0].length + (stop ? stop.index + 1 : after.length);
    const passage = `${before.split(/[.!?\n]\s/).pop()}${text.slice(at, to)}`.trim();
    // Less what follows it on the line, which may be anything: "…with the word teal Experience in fraud detection".
    const own = `${before.split(/[.!?\n]\s/).pop()}${m[0]}${after.slice(0, 40)}`;
    if (ORDINARY.test(stop && stop.index < 40 ? passage : own)) continue;
    end = to;
    out.push(passage);
    if (out.length === MAX) break;
  }
  return out;
}

const words = (s: string) => ` ${normalize(s)} `;
/** Whether a text holds the exact words a request asks for. */
export const holdsWords = (text: string, r: PostingRequest): boolean =>
  !!r.words && !!normalize(r.words) && words(text).includes(words(r.words));

export const quoteRequests = (texts: string[]): string => texts.map((t) => `“${clip(t, 200)}”`).join("; ");
