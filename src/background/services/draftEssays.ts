// §10.8.3 essay drafting.
import { stripMarkdown, trimToLimits } from "../../shared/essay";
import { plainDashes, RE_AI_TELL } from "../../shared/aiTell";
import { holdsWords, type PostingRequest } from "../../shared/postingRequests";
import type { EssayItem, JobContext, Profile } from "../../shared/types";
import { coopForAi } from "../../shared/availability";
import { skillsForAi } from "../../shared/experience";
import { screeningDecision } from "../../shared/screening";
import { BadOutputError, BlockedError } from "../gemini/errors";
import { ESSAY_REQUESTS_RULE, ESSAYS_PROMPT, INSTRUCTION_RULE } from "../gemini/prompts";
import { ESSAYS_MET_SCHEMA, ESSAYS_SCHEMA, EssaysZ } from "../gemini/schemas";
import { jobBrief } from "./jobBrief";
import { compactProfile, type ServiceCtx } from "./mapFields";

export interface EssayResult {
  fieldId: string;
  text: string | null;
  note?: string;
  /** The posting's requests it meets, by their text. */
  met?: string[];
}

export async function draftEssays(
  ctx: ServiceCtx,
  items: EssayItem[],
  profile: Profile,
  job: JobContext | null,
  /** What the posting asks applicants for, to work into these answers. */
  requests: PostingRequest[] = [],
): Promise<EssayResult[]> {
  const local = new Map<string, EssayResult>();
  // An item the user gave their own words for is theirs to answer, not the screening policy's.
  for (const i of items.filter((i) => !i.instruction)) {
    const d = screeningDecision(
      {
        id: i.fieldId,
        label: i.question,
        hint: i.hint,
        kind: "textarea",
        required: true,
        optionsKnown: true,
        maxLength: i.maxChars,
      },
      profile,
      job,
    );
    if (d) local.set(i.fieldId, { fieldId: i.fieldId, text: d.text ?? null, ...(d.note ? { note: d.note } : {}) });
  }
  const {
    resumeText,
    learnedAnswers: _l,
    ...rest
  } = {
    ...profile,
    coop: coopForAi(profile),
    skills: skillsForAi(profile),
  };
  const resume = resumeText.slice(0, 12000);
  const letterContext = { profile: compactProfile(rest) ?? {}, resume };
  // The cover letter template goes only with cover letters: beside a "Why us?" question, the model wrote a letter
  // ("Dear Hiring Team, …") in its words.
  const { coverLetterTemplate: _t, ...guidance } = rest.essayGuidance;
  const essayContext = { profile: compactProfile({ ...rest, essayGuidance: guidance }) ?? {}, resume };
  const base = { job: jobBrief(job) };
  const target = (i: EssayItem) =>
    i.maxWords || i.maxChars
      ? undefined
      : i.kind === "cover_letter"
        ? ctx.settings.coverLetterDefaultWords
        : ctx.settings.essayDefaultWords;

  async function run(batch: EssayItem[], asks: PostingRequest[]): Promise<EssayResult[]> {
    try {
      const r = await ctx.ai.call(
        {
          system:
            ESSAYS_PROMPT +
            (batch.some((i) => i.instruction) ? INSTRUCTION_RULE : "") +
            (asks.length ? ESSAY_REQUESTS_RULE : ""),
          context: batch.some((i) => i.kind === "cover_letter") ? letterContext : essayContext,
          payload: {
            ...base,
            ...(asks.length && { postingRequests: asks.map(({ text, words }, i) => ({ i, text, words })) }),
            items: batch.map(({ instruction, ...i }) => ({
              ...i,
              ...(instruction && { candidateInstruction: instruction }),
              targetWords: target(i),
            })),
          },
          schema: asks.length ? ESSAYS_MET_SCHEMA : ESSAYS_SCHEMA,
          validate: (d) => EssaysZ.parse(d),
          essay: true,
          timeoutMs: ctx.settings.requestTimeoutMs * 2,
          signal: ctx.signal,
        },
        { model: ctx.model, fallback: ctx.fallback },
      );
      return batch.map((item) => {
        const e = r.data.essays.find((x) => x.fieldId === item.fieldId);
        // Em dashes typed as a person does, before the limits are counted.
        const text = e ? trimToLimits(plainDashes(stripMarkdown(e.text)), item) : "";
        // A draft that gives itself away as an AI's ("As an AI…") is never sent.
        if (RE_AI_TELL.test(text)) return { fieldId: item.fieldId, text: null, note: "The draft read as AI-written" };
        // Exact words are looked for, cut-off endings and all; the rest is the writer's word.
        const met = asks.filter((a, i) => (a.words ? holdsWords(text, a) : e?.met.includes(i))).map((a) => a.text);
        return text
          ? { fieldId: item.fieldId, text, ...(met.length && { met }) }
          : { fieldId: item.fieldId, text: null, note: "No draft returned" };
      });
    } catch (e) {
      if (!(e instanceof BadOutputError || e instanceof BlockedError)) throw e;
      if (batch.length > 1) return (await Promise.all(batch.map((i) => run([i], asks)))).flat();
      return [
        {
          fieldId: batch[0].fieldId,
          text: null,
          note: e instanceof BlockedError ? "AI declined this field" : "Draft failed",
        },
      ];
    }
  }

  const batches: EssayItem[][] = [];
  const pending = items.filter((i) => !local.has(i.fieldId));
  // Instructed items alone: the prompt rule that gives the user's words the last say reaches no other answer.
  for (const group of [
    pending.filter((i) => i.kind === "cover_letter" && !i.instruction),
    pending.filter((i) => i.kind !== "cover_letter" && !i.instruction),
    ...pending.filter((i) => i.instruction).map((i) => [i]),
  ])
    for (let i = 0; i < group.length; i += 4) batches.push(group.slice(i, i + 4));
  // Each request goes to one call, which sees all it could go in: the cover letter's when it names one.
  const open = batches.filter((b) => !b[0].instruction);
  const letter = open.find((b) => b[0].kind === "cover_letter");
  const essays = open.find((b) => b[0].kind !== "cover_letter");
  const home = (r: PostingRequest) => (/cover letter/i.test(r.text) ? (letter ?? essays) : (essays ?? letter));
  const write = (b: EssayItem[]) => run(b, requests.filter((r) => home(r) === b)); // prettier-ignore
  const mapped = new Map((await Promise.all(batches.map(write))).flat().map((e) => [e.fieldId, e]));
  return items.map((i) => local.get(i.fieldId) ?? mapped.get(i.fieldId)!);
}
