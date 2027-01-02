// What the posting of a tab's application asks every applicant for, and what has been put in so far. An application can
// run over several pages, so what one page's answers hold counts on the next.
import { defang } from "../shared/injection";
import { holdsWords, requestPassages, type PostingRequest } from "../shared/postingRequests";
import { session } from "../shared/storage";
import type { JobContext } from "../shared/types";
import { AllKeysExhaustedError } from "./gemini/errors";
import { findRequests } from "./services/findRequests";
import type { ServiceCtx } from "./services/mapFields";

export interface Place {
  tabId: number;
  /** The page, by its address: answers drafted again on it replace what they held. */
  url: string;
  /** The YOLO run filling it. `adopted`: the user pressed Continue YOLO. `resumed`: they are there to help. */
  run?: { id: string; adopted: boolean; resumed: boolean };
}
interface Log {
  passages: string[];
  found: PostingRequest[];
  /** Each request met, by its text, and the page that holds it. */
  met: Record<string, string>;
  run?: string;
  /** The user was told what is left. */
  told?: boolean;
}

const keyOf = (p: Place) => `postingRequests:${p.tabId}`;
const same = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

let changing: Promise<unknown> = Promise.resolve();
/** One change at a time: a page's essays and its cover letter finish together. */
function change(p: Place, fn: (log: Log) => void): Promise<void> {
  const next = changing.then(async () => {
    const log = await session.get<Log>(keyOf(p));
    if (!log) return;
    fn(log);
    await session.set(keyOf(p), log);
  });
  changing = next.catch(() => undefined);
  return next;
}

const asking = new Map<string, Promise<PostingRequest[]>>();

/** The tab's requests, asked of the AI once per posting. Null when there are none, or the AI didn't answer. */
async function open(p: Place, job: JobContext | null, ctx: () => Promise<ServiceCtx | null>): Promise<Log | null> {
  const passages = requestPassages(defang(job?.text ?? ""));
  if (!passages.length) return null;
  const old = await session.get<Log>(keyOf(p));
  const known = old && same(old.passages, passages) ? old : null;
  // Another run of the same job starts from empty pages; one the user continued goes on from its own.
  const fresh = known && p.run && !p.run.adopted && known.run !== p.run.id;
  if (known && !fresh) return known.found.length ? known : null;
  const key = passages.join("\n");
  try {
    let found = known?.found;
    if (!found) {
      if (!asking.has(key)) {
        const c = await ctx();
        if (!c) return null;
        if (!asking.has(key))
          asking.set(
            key,
            findRequests(c, passages).finally(() => asking.delete(key)),
          );
      }
      found = await asking.get(key)!;
    }
    // Another frame or call may have kept it meanwhile, with answers already noted.
    const now = await session.get<Log>(keyOf(p));
    if (now && same(now.passages, passages) && now.run === p.run?.id) return now.found.length ? now : null;
    const log: Log = { passages, found, met: {}, ...(p.run && { run: p.run.id }) };
    await session.set(keyOf(p), log);
    return found.length ? log : null;
  } catch (e) {
    if (e instanceof AllKeysExhaustedError) throw e;
    return null;
  }
}

/** What this page's answers should hold: nothing another page already does, nor what belongs in the résumé. */
export async function requestsHere(p: Place, job: JobContext | null, ctx: () => Promise<ServiceCtx | null>) {
  const log = await open(p, job, ctx);
  return log ? log.found.filter((r) => !r.resume && (!log.met[r.text] || log.met[r.text] === p.url)) : [];
}

/** Of the requests `given` to what was just written, the ones it meets. */
export const noteMet = (p: Place, given: PostingRequest[], met: string[]) =>
  given.length
    ? change(p, (log) => {
        for (const { text } of given)
          if (met.includes(text)) log.met[text] = p.url;
          else if (log.met[text] === p.url) delete log.met[text];
      })
    : Promise.resolve();

/**
 * The requests nothing meets yet: `answers` is the page's own text, whoever wrote it. `last`: YOLO is about to submit.
 * Once the user was told, in the tab before them, and pressed Continue YOLO, it's their call.
 */
export async function unmetRequests(
  p: Place,
  job: JobContext | null,
  ctx: () => Promise<ServiceCtx | null>,
  { answers, resume, last }: { answers: string; resume: string; last: boolean },
): Promise<PostingRequest[]> {
  const log = await open(p, job, ctx);
  if (!log || (last && log.told && p.run?.adopted)) return [];
  const here = log.found.filter((r) => holdsWords(r.resume ? resume : answers, r)).map((r) => r.text);
  const left = log.found.filter(({ text }) => !here.includes(text) && !log.met[text]);
  if (here.length || (last && left.length && p.run?.resumed))
    await change(p, (l) => {
      for (const t of here) l.met[t] ??= p.url;
      if (last && left.length && p.run?.resumed) l.told = true;
    });
  return left;
}
