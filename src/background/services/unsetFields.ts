// The Profile's blank fields. YOLO never answers a required question one of them is for: the application is Blocked.
// The Profile page marks these same fields.
import { PROFILE_GROUPS, type CardSpec, type FieldSpec, type GroupSpec } from "../../options/profileFields";
import type { Profile } from "../../shared/types";

/** A blank field by its path ("education.0.gpa"): its name and section on the Profile page, and that page's help. */
export type UnsetFields = Map<string, { name: string; help: string; group: string }>;

/** Blank here says something, or stands in for something: not a field left to fill in. A list's items have no index. */
const BLANK_IS_FINE = new Set([
  // The candidate may have none.
  "personal.middleName",
  "personal.address.line2",
  "personal.links.linkedin",
  "personal.links.github",
  "personal.links.portfolio",
  "personal.links.website",
  "personal.links.other",
  "education.minor",
  "education.honors",
  "experience",
  "projects",
  "extracurriculars",
  "skills.certifications",
  // Ongoing.
  "education.endDate",
  "experience.endDate",
  // The Profile page says what is used instead.
  "personal.preferredName",
  "personal.address.regionCode",
  "coop.preferredTermLength",
  "coop.termLengthRanking",
  "skills.experience",
  "skills.levels",
  "preferences.desiredCompensation.strategy",
  "referral.howDidYouHearDefault",
  "referral.referrerName",
  // Notes beside an answer, and essay material.
  "workAuthorization.entries.notes",
  "preferences.relocationNotes",
  "preferences.desiredCompensation.notes",
  "skills.soft",
]);
const ESSAY_GROUPS = new Set(["projects", "extracurriculars", "essayGuidance"]);
/** Asked only of candidates in a co-op program. */
const COOP_ONLY = new Set([
  "coop.programName",
  "coop.workTermNumber",
  "coop.advisorName",
  "coop.advisorEmail",
  "coop.rankMatch",
]);

const at = (o: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);
const blank = (v: unknown) => v === undefined || (Array.isArray(v) ? !v.length : typeof v === "string" && !v.trim());

export function unsetFields(profile: Profile): UnsetFields {
  const out: UnsetFields = new Map();
  const add = (f: FieldSpec, group: GroupSpec, holder: unknown, list = "", index = 0) => {
    const path = list ? `${list}.${f.path}` : f.path;
    if (BLANK_IS_FINE.has(path) || (f.when && !f.when(profile)) || !blank(at(holder, f.path))) return;
    if (COOP_ONLY.has(path) && profile.coop.inCoopProgram === "no") return;
    if (path === "education.expectedGraduation" && !blank(at(holder, "endDate"))) return;
    // Which school, country or person: an entry's first field names it.
    const of = list && Object.values(holder as object).find((v) => typeof v === "string" && v.trim());
    const name = `${f.label}${of ? ` (${of})` : list ? ` ${index + 1}` : ""} in ${group.title}`;
    out.set(list ? `${list}.${index}.${f.path}` : path, { name, help: f.help, group: group.id });
  };
  const addCard = (c: CardSpec, group: GroupSpec) => {
    const entries = at(profile, c.path) as object[];
    if (!entries.length && !BLANK_IS_FINE.has(c.path))
      out.set(c.path, { name: `${c.title} in ${group.title}`, help: "", group: group.id });
    entries.forEach((e, i) => c.fields.flat().forEach((f) => add(f, group, e, c.path, i)));
  };
  for (const g of PROFILE_GROUPS) {
    if (ESSAY_GROUPS.has(g.id)) continue;
    for (const item of g.items) {
      if ("card" in item) addCard(item, g);
      else add(item, g, profile);
    }
  }
  return out;
}
