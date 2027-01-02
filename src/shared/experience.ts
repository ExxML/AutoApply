// How much experience an application may claim: what the Profile shows, and how far above it a requirement may be met.
import type { Profile } from "./profileSchema";

/** How far an answer may go above the candidate's experience to meet a requirement: a Profile value, and its months. */
export const ROUND_UP = { none: 0, "6 months": 6, "1 year": 12, "2 years": 24, any: Infinity } as const;
export const ROUND_UPS = Object.keys(ROUND_UP) as [keyof typeof ROUND_UP, ...(keyof typeof ROUND_UP)[]];

/** What the Profile offers for a skill, worded as the AI reads it. */
export const DURATIONS = ["3 months", "6 months", "1 year", "1.5 years", ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n} years`), "10+ years"]; // prettier-ignore
const monthsOf = (d: string) => parseFloat(d) * (/year/.test(d) ? 12 : 1);

type Skilled = Pick<Profile, "skills">;
/** The durations the user set, of skills still listed: one removed keeps its own, unused, for when it is added again. */
const setFor = (p: Skilled): [string, string][] =>
  p.skills.technical.flatMap((s) => (DURATIONS.includes(p.skills.experience[s]) ? [[s, p.skills.experience[s]]] : []));

/** What follows a skill's name, each time text has it as a word of its own. */
function after(text: string, skill: string): string[] {
  const name = skill.trim();
  if (!name) return [];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "C", "Go" and "R" are letters and words too: only with a capital, and not in "Objective-C", "R&D" or "Go to market".
  const re =
    name.length <= 2
      ? new RegExp(
          `(?<![A-Za-z0-9+#&-])(?:${[name[0].toUpperCase() + name.slice(1), name.toUpperCase()].map(escape).join("|")})(?![A-Za-z0-9+#&-]| to\\b)`,
          "g",
        )
      : new RegExp(`(?<![a-z0-9+#])${escape(name)}(?![a-z0-9+#])`, "gi");
  return [...text.matchAll(re)].map((m) => text.slice(m.index + m[0].length));
}
/** Whether text names a skill. */
export const names = (text: string, skill: string): boolean => after(text, skill).length > 0;

/** A capitalized word that only describes a skill ("Python Programming Experience"), rather than naming another. */
const RE_PLAIN = /^(experience|programming|development|developer|engineering|coding|scripting|language|framework|library|skills?|and|or|in|at|for|is|do|have|required|minimum)\b/i; // prettier-ignore
/** Whether a question is about a skill, not about a longer name that starts with it: "React Native" isn't React. */
const asksOf = (question: string, skill: string): boolean =>
  after(question, skill).some((rest) => !/^\s+[A-Z]/.test(rest) || RE_PLAIN.test(rest.trim()));

/**
 * Months the user set for the skill a question names; null for none. Of several ("C++ or Rust"), the longest where any
 * will do, else the shortest; one without a duration leaves the question open.
 */
export function setMonths(question: string, p: Skilled): number | null {
  const own = setFor(p).filter(([s]) => asksOf(question, s));
  if (!own.length || own.length < p.skills.technical.filter((s) => asksOf(question, s)).length) return null;
  const months = own.map(([, d]) => monthsOf(d));
  return /\bor\b|\//i.test(question) ? Math.max(...months) : Math.min(...months);
}

/** The skills as the AI gets them: durations only of those listed. */
export const skillsForAi = (p: Skilled) => ({ ...p.skills, experience: Object.fromEntries(setFor(p)) });
