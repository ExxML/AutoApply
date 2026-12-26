// The internship length to answer: the AI reads the options as months, code picks by the profile's preference.
import { describe, expect, it } from "vitest";
import { localDecisions, mapFields, mappingPayloadBase } from "../../src/background/services/mapFields";
import type { Gemini } from "../../src/background/gemini/client";
import { coopForAi, lengthsBestFirst } from "../../src/shared/availability";
import { emptyProfile } from "../../src/shared/profileSchema";
import { screeningDecision } from "../../src/shared/screening";
import { defaultSettings } from "../../src/shared/settings";
import type { FieldDescriptor, Profile } from "../../src/shared/types";

type Mode = Profile["coop"]["preferredTermLength"];
const lengths = (...n: number[]) => n.map((m) => `${m} month${m === 1 ? "" : "s"}`);
const profile = (accepted: string[], mode: Mode = "", ranking: number[] = [], until = ""): Profile => {
  const p = emptyProfile();
  Object.assign(p.coop, {
    acceptableTermLengths: accepted,
    preferredTermLength: mode,
    termLengthRanking: lengths(...ranking),
  });
  Object.assign(p.preferences, { earliestStartDate: until && "2090-01-01", availableUntil: until });
  return p;
};
const field = (label: string, options?: string[], extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id: "q",
  kind: options ? "select" : "text",
  label,
  required: true,
  optionsKnown: true,
  ...(options ? { options } : {}),
  ...extra,
});
const ALL = lengths(4, 6, 8);

describe("the lengths in the candidate's order", () => {
  it.each<[string, Profile, number[] | null]>([
    ["none set", profile([]), null],
    ["longest", profile(ALL), [8, 6, 4]],
    ["shortest", profile(ALL, "shortest"), [4, 6, 8]],
    ["ranked", profile(ALL, "ranking", [6, 4, 8]), [6, 4, 8]],
    ["ranked in part: the rest last, longest first", profile(ALL, "ranking", [6]), [6, 8, 4]],
    ["ranked once, no longer accepted", profile(ALL, "ranking", [12, 4]), [4, 8, 6]],
    ["within the dates", profile(ALL, "", [], "2090-06-30"), [6, 4]],
    ["no time for any", profile(ALL, "", [], "2090-02-28"), []],
    ["All, within the dates", profile(["All"], "shortest", [], "2090-03-31"), [1, 2, 3]],
  ])("%s", (_, p, want) => expect(lengthsBestFirst(p)).toEqual(want));

  it("is what the AI gets, not the settings behind it", () => {
    const { coop } = mappingPayloadBase({ profile: profile(ALL, "ranking", [6, 4, 8]), documents: [], job: null })
      .profile as { coop: object };
    expect(coop).toEqual({ internshipLengthsBestFirst: lengths(6, 4, 8) });
    const said = (p: Profile) => coopForAi(p).internshipLengthsBestFirst;
    expect(said(profile(["All"]))).toEqual(["any"]);
    expect(said(profile(["All"], "", [], "2090-03-31"))).toEqual(["any, up to 3 months"]);
    expect(said(profile(ALL, "", [], "2090-02-28"))).toEqual(["none"]);
    expect(said(profile([]))).toBeUndefined();
  });
});

describe("a length question the AI has read", () => {
  type Months = [number, number];
  const WEEKS: [string, Months][] = [["12-16 weeks", [3, 4]], ["5-6 months", [5, 6]], ["8+ months", [8, 99]]]; // prettier-ignore
  const TERMS: [string, Months][] = [["One semester", [4, 4]], ["Two semesters", [8, 8]], ["Either", [0, 99]]]; // prettier-ignore
  const LONG: [string, Months][] = [["8 months", [8, 8]], ["A year", [12, 12]], ["Flexible", [0, 99]]]; // prettier-ignore
  const NONE: [string, Months][] = [["A quarter", [3, 3]], ["A year", [12, 12]], ["Flexible", [0, 99]], ["Other", [0, 0]]]; // prettier-ignore
  const ask = async (p: Profile, options: [string, Months][], q: object = {}, extra: Partial<FieldDescriptor> = {}) => {
    const ai = {
      call: async (s: { payload: { fields?: unknown } }) => ({
        data: s.payload.fields
          ? {
              // The model's own pick is wrong every time: code decides.
              decisions: [{ fieldId: "q", action: "fill", optionIndexes: [options.length - 1], confidence: "high", sources: ["coop"] }], // prettier-ignore
              lengthQuestions: [{ fieldId: "q", options: options.map(([, [min, max]]) => ({ min, max })), asksLongest: false, ...q }], // prettier-ignore
            }
          : { verdicts: [] },
        usedModel: "m",
        keyLabel: "k",
      }),
    } as unknown as Gemini;
    const { decisions } = await mapFields(
      { ai, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("Pick your placement", options.map(([o]) => o), extra)], // prettier-ignore
        profile: p,
        documents: [],
        job: null,
      },
    );
    return decisions[0].intendedAnswer ?? decisions[0].optionIndexes ?? decisions[0].note;
  };
  const ranking = profile(ALL, "ranking", [6, 4, 8]);

  it.each<[string, Profile, [string, Months][], object, string]>([
    ["the longest", profile(ALL), WEEKS, {}, "8+ months"],
    ["the shortest", profile(ALL, "shortest"), WEEKS, {}, "12-16 weeks"],
    ["the first ranked", ranking, WEEKS, {}, "5-6 months"],
    ["the job's length first", ranking, WEEKS, { required: { min: 8, max: 99 } }, "8+ months"],
    ["a length the job asks for that isn't accepted changes nothing", ranking, WEEKS, { required: { min: 12, max: 12 } }, "5-6 months"], // prettier-ignore
    ["how long they are available: the longest", ranking, WEEKS, { asksLongest: true }, "8+ months"],
    ["Either, when two will do", ranking, TERMS, {}, "Either"],
    ["not Flexible, when only one will", ranking, LONG, {}, "8 months"],
    ["none: the user's", ranking, NONE, {}, "No length offered fits your accepted lengths and dates"],
    ["no time for it: the user's", profile(ALL, "", [], "2090-02-28"), LONG, {}, "No length offered fits your accepted lengths and dates"], // prettier-ignore
  ])("%s", async (_, p, options, q, want) => expect(await ask(p, options, q)).toBe(want));

  it("ticks every length that will do", async () => {
    expect(await ask(ranking, WEEKS, {}, { kind: "checkbox_group" })).toBe("12-16 weeks, 5-6 months, 8+ months");
  });

  it("keeps the AI's answer when its reading doesn't match the list, or no lengths are set", async () => {
    expect(await ask(ranking, WEEKS, { options: [{ min: 4, max: 4 }] })).toEqual([2]);
    expect(await ask(profile([]), WEEKS)).toEqual([2]);
  });
});

describe("the rules that need no AI", () => {
  const local = (label: string, p: Profile) =>
    localDecisions({ fields: [field(label, lengths(4, 6, 8))], profile: p, documents: [], job: null }).get("q")
      ?.intendedAnswer;
  it.each<[string, Profile, string]>([
    ["Internship length", profile(ALL), "8 months"],
    ["Internship length", profile(ALL, "shortest"), "4 months"],
    ["Internship length", profile(ALL, "ranking", [6, 4]), "6 months"],
    ["How long are you available for your co-op term?", profile(ALL, "shortest"), "8 months"],
    ["The term length you are available for and prefer", profile(ALL, "shortest"), "4 months"],
  ])("%s", (label, p, want) => expect(local(label, p)).toBe(want));

  it.each(["Less than 4 months", "4-6 months", "4 months or more", "4+ months"])(
    "leave %j to the AI's reading",
    (o) => {
      const f = field("Internship length", [o, "8 months"]);
      const p = profile(ALL, "shortest");
      expect(localDecisions({ fields: [f], profile: p, documents: [], job: null }).has("q")).toBe(false);
    },
  );

  it("leave which length is preferred to the preference, but not how long they are available", () => {
    const wanted = field("Preferred internship length in months (at least 4 months)");
    expect(screeningDecision(wanted, profile(ALL))).toMatchObject({ text: "8" });
    expect(screeningDecision(wanted, profile(ALL, "shortest"))).toBeNull();
    const available = field("How many months are you available? At least 4 months.");
    expect(screeningDecision(available, profile(ALL, "shortest"))).toMatchObject({ text: "8" });
    const yesNo = field("Are you available for an internship of at least 6 months?", ["Yes", "No"]);
    expect(screeningDecision(yesNo, profile(ALL, "shortest"))).toMatchObject({ intendedAnswer: "Yes" });
  });
});
