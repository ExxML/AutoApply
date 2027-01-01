// What an opened posting asks of applicants, and whether it is the role searched for (yolo/eligible.ts). The AI only
// reads the sentences: code compares them with the Profile, which it isn't shown.
import { NEEDS_PROMPT } from "../gemini/prompts";
import { NEEDS_SCHEMA, NeedsZ } from "../gemini/schemas";
import type { Question, Verdict } from "../yolo/eligible";
import type { ServiceCtx } from "./mapFields";

/** For every key and model tried: the page waits meanwhile. */
const TIMEOUT_MS = 40_000;

export async function readNeeds(ctx: ServiceCtx, title: string, searches: string[], q: Question): Promise<Verdict> {
  const r = await ctx.ai.call(
    {
      system: NEEDS_PROMPT,
      payload: {
        title,
        sentences: q.sentences.map((text, i) => ({ i, text })),
        ...(q.role ? { searches, posting: q.posting } : {}),
      },
      schema: NEEDS_SCHEMA,
      validate: (d) => NeedsZ.parse(d),
      timeoutMs: ctx.settings.requestTimeoutMs,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
    { model: ctx.model, fallback: ctx.fallback },
  );
  return r.data;
}
