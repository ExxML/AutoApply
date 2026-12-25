// Answers that give themselves away as an AI's: never sent.
// What only an AI's own words contain. Each pattern keeps clear of what an applicant writes: "I am an AI engineer",
// "Sure, I can work weekends", "my training data was imbalanced", "I don't have personal experience with Rust".
const I_AM = String.raw`\bi(?:'m|’m| am) (?:just |only )?`;
const MODEL = String.raw`(?:ai(?: (?:assistant|(?:language )?model|chatbot))?|artificial intelligence|llm|(?:large )?language model|chatbot)`;
/** The AI is the whole of it: not "an AI engineer", "an AI/ML developer" or "an AI, robotics and design student". */
const MODEL_END = String.raw`(?=\s*(?:[.!?;]|$)|,? (?:and |so |but )?i(?:'m|’m)? |,? (?:made|created|built|developed|designed|trained) by\b)`;
const ASSENT = String.raw`(?:sure(?: thing)?|certainly|of course|absolutely|great|okay|ok|understood|got it)\s*[!,.:]\s*`;
const HERE_IS = String.raw`(?:here(?:'s|’s| is)|below is)\s+`;
const DRAFT = String.raw`(?:draft|response|answer|cover letter|letter|essay|reply|rewrite|version|paragraph)\b(?! times?\b)`;
const REWRITE = String.raw`(?:shorten|lengthen|revise|rewrite|adjust|tweak|modify|tailor|refine|edit|change) (?:it|this|the (?:draft|response|answer|letter|tone|length|text))\b`;
const WHOSE = String.raw`(?:company|employer|organi[sz]ation|hiring manager|recipient|manager|university|school|job|position|role|project|product|team|candidate|applicant|full|first|last)(?:['’]s)?[ _](?:name|title)`;

/**
 * An answer that gives itself away as an AI's ("As an AI, I…", "Sure! Here is a draft"), or was never finished
 * ("[Company Name]"): never sent. Precision first: a genuine answer it rejects is lost, so phrases people use too
 * ("Let me know if you need anything else", "Based on the job description") and style words are left out.
 */
export const RE_AI_TELL = new RegExp(
  [
    // "As an AI language model, I…", "As an LLM I cannot…"; not "As an AI engineer, I…", "I sold it as an AI assistant I built"
    String.raw`(?:^|[.!?,;:(\n"“]\s*|\b(?:but|because|since|and|so|that) )as an? ${MODEL}(?:,\s*(?:i|my)\b| i(?: (?:do not|cannot|can not|lack|am (?:unable|not))\b| (?:don|can)['’]t\b|['’]m (?:unable|not)\b))`,
    // "I'm an AI language model.", "I am an AI and I cannot…"
    String.raw`${I_AM}an? ${MODEL}${MODEL_END}`,
    // "I am ChatGPT.", "I'm Claude, made by Anthropic"; not a person named Claude
    String.raw`(?:${I_AM}|\bas )chat ?gpt(?=\s*(?:[,.!?;]|$))`,
    String.raw`${I_AM}(?:claude|gemini|copilot|bard),? (?:an? ${MODEL}${MODEL_END}|(?:made|created|built|developed|trained) by\b)`,
    String.raw`\bmy (?:knowledge|training(?: data)?) cut-?off\b`,
    String.raw`\bi (?:do not|don['’]t) have personal (?:experiences?|opinions?|feelings?|beliefs?) or (?:experiences?|opinions?|feelings?|emotions?|beliefs?)\b`,
    // "Sure! Here is a cover letter", "Here is a tailored response:"; not "Sure, here is a link", "Here's the short answer:"
    String.raw`^\s*${ASSENT}${HERE_IS}(?:an?|the|your) (?!(?:short|long|quick|simple|honest|brief) )(?:[\w-]+,? ){0,4}?${DRAFT}`,
    String.raw`^\s*${HERE_IS}(?:an?|your) (?:[\w-]+,? ){0,4}?${DRAFT}(?: (?:to|for|based on|tailored to|in|under|within)\b[^.!?\n]{0,80})?:`,
    // Offers to change the draft; not "Let me know if you would like any references"
    String.raw`\blet me know if you(?:(?:'d|’d| would) like| want| need) (?:(?:any|some) (?:further |other )?(?:changes|edits|revisions|adjustments|tweaks|modifications)(?=\s*(?:[.!]|$))|me to ${REWRITE})`,
    String.raw`\b(?:would you like|do you want) me to ${REWRITE}`,
    // A count on a line of its own; not "a thesis (9000 words)"
    String.raw`(?:^|\n)\s*(?:\(\s*(?:~|about |approximately )?\d+ (?:words|characters)\s*\)|\(?(?:word|character) count:\s*~?\d+(?: \w+)?\)?)\s*$`,
    // A refusal opening the answer: "I'm sorry, but I can't assist with that."
    String.raw`^\s*(?:(?:i(?:'m|’m| am) )?(?:very |so )?sorry[,.]?\s+(?:but )?|i apologi[sz]e[,.]?\s+(?:but )?|unfortunately,?\s+)?i(?:(?:'m|’m| am) (?:unable|not able) to| can(?:not| not|['’]t)) (?:(?:assist|help|comply) with|fulfill) (?:that|this|your)(?: request)?\s*(?:[.,;!]|$)`,
    // Our own request talked about
    String.raw`(?:^|[.!?\n]\s*)(?:based on|according to) the (?:candidate['’]s |(?:provided|given|supplied) (?:candidate )?)(?:r[eé]sum[eé]|cv|profile)(?: and (?:r[eé]sum[eé]|cv|profile))?,? (?:i\b|my\b|the candidate\b)`,
    String.raw`^\s*the (?:(?:candidate|applicant)(?:['’]s)? |provided )?(?:profile|r[eé]sum[eé]|cv) (?:does not|doesn['’]t) (?:mention|state|specify|include|indicate|contain|list|say|provide)\b`,
    String.raw`^\s*not (?:specified|mentioned|stated|provided|listed|found|available) in (?:the )?(?:candidate['’]s |provided )?(?:profile|r[eé]sum[eé]|cv|data)\b`,
    String.raw`\b(?:essayGuidance|learnedAnswers|candidateInstruction|desiredCompensationForThisJob)\b`,
    // Blanks never filled in: "[Company Name]", "[insert reason]", "{{company}}"; not code ("[role]", "{{ value }}")
    String.raw`(?<![\w\])])\[(?:your (?:[\w'’]+ ){0,2}[\w'’]+|insert [^\]\n]{1,60}|(?:the )?${WHOSE}|company|employer|organi[sz]ation)\]`,
    String.raw`<(?:(?:your|insert) [^<>\n]{1,40}|${WHOSE})>`,
    String.raw`\{\{\s*(?:${WHOSE}|company|employer)\s*\}\}|\{full name\}`,
  ].join("|"),
  "i",
);

/** Em dashes, a common tell of AI-written prose, as a person types them. */
export const plainDashes = (s: string) => s.replace(/\s*—\s*/g, " - ");
