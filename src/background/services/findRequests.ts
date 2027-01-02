// Which passages of a posting ask every applicant to put something in their application (shared/postingRequests.ts).
// The AI only sorts them and copies what is asked: code checks the copy and whether an answer meets it.
import { collapse, normalize } from "../../shared/normalize";
import type { PostingRequest } from "../../shared/postingRequests";
import { REQUESTS_PROMPT } from "../gemini/prompts";
import { REQUESTS_SCHEMA, RequestsZ } from "../gemini/schemas";
import type { ServiceCtx } from "./mapFields";

/** For every key and model tried: the fill waits meanwhile. */
const TIMEOUT_MS = 30_000;

export async function findRequests(ctx: ServiceCtx, passages: string[]): Promise<PostingRequest[]> {
  const r = await ctx.ai.call(
    {
      system: REQUESTS_PROMPT,
      payload: { passages: passages.map((text, i) => ({ i, text })) },
      schema: REQUESTS_SCHEMA,
      validate: (d) => RequestsZ.parse(d),
      timeoutMs: ctx.settings.requestTimeoutMs,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
    { model: ctx.model, fallback: ctx.fallback },
  );
  const out = new Map<string, PostingRequest>();
  for (const { i, ask, words, resume } of r.data.requests) {
    const passage = passages[i];
    if (!passage) continue;
    const said = (t: string) => !!normalize(t) && normalize(passage).includes(normalize(t));
    // Shown to the user and met as it stands: the posting's own words, never the AI's.
    const text = said(ask) ? collapse(ask) : passage;
    out.set(text, { text, ...(words && said(words) && { words: collapse(words) }), ...(resume && { resume: true }) });
  }
  return [...out.values()];
}
