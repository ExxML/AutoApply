// What an application may claim of experience: the Profile's own amount, and a requirement only so far above it.
import { describe, expect, it } from "vitest";
import { setMonths, skillsForAi } from "../../src/shared/experience";
import { emptyProfile, ExperienceSchema, ProfileSchema, type Profile } from "../../src/shared/profileSchema";
import { screeningDecision } from "../../src/shared/screening";
import type { FieldDescriptor } from "../../src/shared/types";

const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id: "q",
  label,
  kind: "text",
  required: true,
  optionsKnown: true,
  ...extra,
});
const yesNo = { kind: "select" as const, options: ["Yes", "No"] };
/** 8 months of work with React; Python and Go set by the user. */
function profile(more: Partial<Profile["preferences"]> = {}): Profile {
  const p = emptyProfile();
  Object.assign(p.preferences, more);
  p.skills.technical = ["React", "Python", "Go", "SQL"];
  p.skills.experience = { Python: "3 years", Go: "6 months", Rust: "5 years" };
  p.experience = [
    ExperienceSchema.parse({ title: "Web Intern", employmentType: "Internship", company: "Acme", description: "Built React apps", startDate: "2025-01", endDate: "2025-08" }), // prettier-ignore
  ];
  return p;
}
const ask = (label: string, p = profile(), extra: Partial<FieldDescriptor> = {}) => {
  const d = screeningDecision(field(label, extra), p);
  return d && (d.intendedAnswer ?? d.text ?? d.action);
};

describe("experience answers", () => {
  it("rounds up to a year by default, for a stored profile too", () => {
    expect(emptyProfile().preferences.experienceRoundUp).toBe("1 year");
    expect(ProfileSchema.parse({ preferences: { experienceRoundUp: "lots" } }).preferences.experienceRoundUp).toBe(
      "1 year",
    );
  });

  it.each([
    ["none", "No", "No", "No", "No"],
    ["6 months", "Yes", "No", "No", "No"],
    ["1 year", "Yes", "Yes", "No", "No"],
    ["2 years", "Yes", "Yes", "Yes", "No"],
    ["any", "Yes", "Yes", "Yes", "Yes"],
  ] as const)("with %s, 8 months of React meets 1, 1.5, 2.5 and 6 years: %s %s %s %s", (experienceRoundUp, ...want) => {
    const p = profile({ experienceRoundUp });
    const got = ["1", "1.5", "2.5", "6"].map((n) => ask(`Do you have ${n}+ years of experience with React?`, p, yesNo));
    expect(got).toEqual(want);
  });

  it("tells a short skill from the word it is, and a product from the skill its name starts with", () => {
    const p = profile();
    p.skills.experience = { React: "3 years", Python: "3 years" };
    const q = (skill: string) => `How many years of experience do you have with ${skill}? We require at least 2 years.`;
    const did = (description: string) => {
      p.experience = [ExperienceSchema.parse({ title: "Developer", company: "Contoso", description, startDate: "2020-01", endDate: "2021-12" })]; // prettier-ignore
    };
    did("Led Go to market plans, Go-to-Market decks and R&D in Objective-C; ready to go");
    for (const skill of ["Go", "go", "R", "C"]) expect(ask(q(skill), p), skill).toBeNull();
    did("Wrote services in Go, tools in C");
    for (const skill of ["Go", "go", "C"]) expect(ask(q(skill), p), skill).toBe("2");
    for (const skill of ["React", "react", "React.js", "React Development", "Python Programming", "React or Angular"])
      expect(ask(q(skill), p), skill).toBe("3");
    // The AI's to judge, unless a job names it.
    expect(ask(q("React Native"), p)).toBeNull();
    did("Built a React Native app");
    expect(ask(q("React Native"), p)).toBe("2");
    expect(setMonths("Years of go?", { skills: { ...p.skills, technical: ["go"], experience: { go: "1 year" } } })).toBeNull(); // prettier-ignore
    expect(setMonths("Years of Go?", { skills: { ...p.skills, technical: ["go"], experience: { go: "1 year" } } })).toBe(12); // prettier-ignore
  });

  it("includes a requirement exactly at the limit, and not a month past it", () => {
    expect(ask("Do you have at least 20 months of experience with React?", profile(), yesNo)).toBe("Yes");
    expect(ask("Do you have at least 21 months of experience with React?", profile(), yesNo)).toBe("No");
  });

  it("gives the requirement in reach and the real amount past it, and says which it was", () => {
    const q = (n: number) => `How many years of experience do you have with React? We require at least ${n} years.`;
    expect(screeningDecision(field(q(1)), profile())).toMatchObject({ text: "1", sources: ["screening"] });
    expect(screeningDecision(field(q(5)), profile())).toMatchObject({ text: "0.6", sources: ["experience"] });
    const options = ["Less than 1 year", "1-2 years", "3-5 years", "5+ years"];
    expect(ask(q(1), profile(), { kind: "select", options })).toBe("1-2 years");
    expect(ask(q(5), profile(), { kind: "select", options })).toBe("Less than 1 year");
    // None holds so little: the nearest, rather than no answer.
    expect(ask(q(5), profile(), { kind: "select", options: ["1-2 years", "3-5 years"] })).toBe("1-2 years");
  });

  it("takes the duration set for a skill over what jobs show, asked with or without a requirement", () => {
    expect(ask("How many years of Python experience do you have?")).toBe("3");
    expect(ask("How many years of experience do you have with Python? At least 2 years required.")).toBe("3");
    expect(ask("Do you have 5+ years of experience with Python?", profile(), yesNo)).toBe("No");
    const p = profile();
    p.skills.experience.React = "3 months";
    expect(ask("Do you have 2+ years of experience with React?", p, yesNo)).toBe("No");
  });

  it("leaves what neither says to the AI", () => {
    for (const label of [
      "Do you have 2+ years of experience with SQL?",
      "Do you have 2+ years of Android development experience?",
      "Do you have 1+ years of experience closing sales?",
      "How many years of experience do you have with React?",
    ])
      expect(ask(label, profile(), /^Do/.test(label) ? yesNo : {}), label).toBeNull();
  });

  it("counts all dated work for experience at large, without internships where they are ruled out", () => {
    const label = "Do you have at least 1 year of full time relevant working experience?";
    expect(ask(label, profile(), yesNo)).toBe("Yes");
    expect(ask(label.replace("1 year", "4 years"), profile(), yesNo)).toBe("No");
    const none = profile({ experienceRoundUp: "6 months" });
    expect(ask("Do you have at least 1 year of work experience, excluding internships?", none, yesNo)).toBe("No");
    expect(ask(label, { ...profile(), experience: [] }, yesNo)).toBeNull();
  });
});

describe("skill durations", () => {
  it("reads the skill a question names, short names only as written", () => {
    const p = profile();
    expect(setMonths("Years of Go or Python?", p)).toBe(36);
    expect(setMonths("Years of Go and Python?", p)).toBe(6);
    expect(setMonths("How many years ago did you go to school?", p)).toBeNull();
    // One of them has none: the whole question is open.
    expect(setMonths("Years of Python and SQL?", p)).toBeNull();
  });

  it("gives the AI only listed skills' durations", () => {
    expect(skillsForAi(profile()).experience).toEqual({ Python: "3 years", Go: "6 months" });
  });
});
