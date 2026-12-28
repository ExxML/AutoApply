// Which of a posting's dated sentences state its own work term (yolo/term.ts). The AI only sorts them: code reads the
// dates and decides.
import { TERM_PROMPT } from "../gemini/prompts";
import { TERM_SCHEMA, TermZ } from "../gemini/schemas";
import type { ServiceCtx } from "./mapFields";

/** For every key and model tried: the page waits meanwhile. */
const TIMEOUT_MS = 30_000;

export async function findTerm(ctx: ServiceCtx, title: string, parts: string[]) {
  const r = await ctx.ai.call(
    {
      system: TERM_PROMPT,
      payload: { title, sentences: parts.map((text, i) => ({ i, text })) },
      schema: TERM_SCHEMA,
      validate: (d) => TermZ.parse(d),
      timeoutMs: ctx.settings.requestTimeoutMs,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
    { model: ctx.model, fallback: ctx.fallback },
  );
  return r.data;
}
