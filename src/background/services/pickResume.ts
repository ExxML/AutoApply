// Résumé variants: the upload for a job is the résumé that best fits it, decided in code (no AI call).
import { normalize } from "../../shared/normalize";
import type { DocumentMeta, JobContext } from "../../shared/types";

// Words every posting or résumé uses: one variant happening to have "using" must not outweigh "React".
const FILLER = new Set(
  (
    "resume cv a an the and or of for to in on at by with from as is are be been was were will would can could " +
    "should may must our we you your us it its this that these those their they he she his her my me i not no " +
    "all any each more most other such than then into over about across within who what when where which how " +
    "also new well work working team role job position experience year month company including etc help " +
    "build built develop developed design designed strong ability skill knowledge understanding plus great"
  ).split(" "),
);

/** "Node.js/React apps" → [node, js, react, app]: "Engineering" meets "Engineer", "Systems" meets "System". */
const terms = (s: string) =>
  normalize(s.replace(/[^\p{L}\p{N}+#]/gu, " "))
    .split(" ")
    .filter((w) => w.length > 1 && !/^\d+$/.test(w) && !FILLER.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|s)$/, "") : w));

/**
 * The résumé that best fits the job: each word of the job's description (up to 3 uses) and title (3 more) counts
 * for the résumés whose label or text has it, more the fewer of them do. Words all variants share cancel out, so
 * a JavaScript and a Systems résumé are told apart by what differs ("React" vs "kernel"). With no difference
 * found, the primary résumé.
 *
 * A label of keywords that clearly fits best decides alone: a long résumé's incidental words ("employee", "global")
 * outweighed it, and its own words ("project") counted for nothing once every résumé's text had them.
 */
export function pickResume(docs: DocumentMeta[], job: JobContext | null, texts: Record<string, string>): string | null {
  const resumes = docs.filter((d) => d.kind === "resume").sort((a, b) => +b.isPrimaryResume - +a.isPrimaryResume);
  let best = resumes[0]?.id ?? null;
  if (resumes.length < 2 || !job) return best;
  const weight = new Map<string, number>();
  for (const w of terms(job.text || job.header || "")) weight.set(w, Math.min((weight.get(w) ?? 0) + 1, 3));
  for (const w of new Set(terms(job.jobTitle))) weight.set(w, (weight.get(w) ?? 0) + 3);
  /** Each résumé's score by its words in `sets`, and how many of the job's words only it has. */
  const rate = (sets: Set<string>[]) => {
    const rated = resumes.map((d) => ({ id: d.id, score: 0, own: 0 }));
    for (const [w, n] of weight) {
      const having = rated.filter((_, i) => sets[i].has(w));
      for (const r of having) r.score += n * Math.log(resumes.length / having.length);
      if (having.length === 1) having[0].own++;
    }
    return rated.sort((a, b) => b.score - a.score);
  };
  const [first, second] = rate(resumes.map((d) => new Set(terms(d.label))));
  // Not on a word or two: a frontend job's "design systems" isn't a match for "Software Engineer - Systems".
  if (first.own >= 3 && first.score >= 1.5 * second.score) return first.id;
  const [fit] = rate(resumes.map((d) => new Set(terms(`${d.label} ${texts[d.id] ?? ""}`))));
  if (fit.score > 0) best = fit.id;
  return best;
}
