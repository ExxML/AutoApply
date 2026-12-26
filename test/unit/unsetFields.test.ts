// YOLO: a required question a blank Profile field is for is left to the user, whatever else could answer it.
import { describe, expect, it } from "vitest";
import type { Gemini } from "../../src/background/gemini/client";
import { mapFields } from "../../src/background/services/mapFields";
import { unsetFields } from "../../src/background/services/unsetFields";
import { profileFields } from "../../src/content/match/deterministic";
import { ProfileSchema } from "../../src/shared/profileSchema";
import { defaultSettings } from "../../src/shared/settings";
import type { FieldDescriptor, Profile } from "../../src/shared/types";

const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id: label,
  kind: "text",
  label,
  required: true,
  optionsKnown: true,
  ...extra,
});
const YES_NO = { kind: "radio_group" as const, options: ["Yes", "No"] };

/** Maps the fields with an AI that answers everything and names these blank fields; the calls it got come back too. */
async function map(fields: FieldDescriptor[], profile: Profile, named: Record<string, string> = {}, yolo = true) {
  const calls: { system: string; payload: Record<string, unknown> }[] = [];
  const call = async (s: (typeof calls)[number]) => {
    calls.push(s);
    const asked = (s.payload.fields ?? []) as FieldDescriptor[];
    const decisions = asked.map((f) => ({
      fieldId: f.id,
      blankField: named[f.id] ?? "none",
      action: "fill",
      ...(f.options ? { optionIndexes: [0] } : { text: "3.8" }),
      confidence: "high",
      sources: ["resume"],
    }));
    return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
  };
  const ctx = { ai: { call } as unknown as Gemini, settings: defaultSettings(), model: "m", fallback: null };
  const { decisions } = await mapFields(ctx, { fields, profile, documents: [], job: null, yolo });
  return { decisions, calls };
}

describe("unsetFields", () => {
  it("lists blank fields by path, naming the entry, but not those whose blank says something", () => {
    const profile = ProfileSchema.parse({
      personal: { firstName: "Ada" },
      education: [{ school: "Example University", gpa: "3.8", endDate: "2028-05" }],
      experience: [{ title: "Developer Intern", company: "Acme Labs" }],
      referral: { references: [{ name: "Grace Hopper" }] },
    });
    const unset = unsetFields(profile);
    expect(unset.get("personal.lastName")?.name).toBe("Last name in Personal");
    expect(unset.get("referral.references.0.phone")?.name).toBe("Phone (Grace Hopper) in Referral and references");
    for (const path of [
      "workAuthorization.entries",
      "skills.languages",
      "education.0.gpaPercent",
      "demographics.gender",
    ])
      expect(unset.has(path), path).toBe(true);
    const fine = [
      "personal.firstName",
      "personal.middleName",
      "personal.links.linkedin",
      "personal.preferredName",
      "education.0.gpa",
      "education.0.minor",
      "education.0.expectedGraduation", // it has an end date
      "experience.0.endDate", // ongoing
      "projects",
      "skills.certifications",
      "referral.references",
      "referral.howDidYouHearDefault",
      "coop.preferredTermLength",
      "essayGuidance.aboutMe",
    ];
    expect(fine.filter((p) => unset.has(p))).toEqual([]);
  });

  it("asks nothing of a co-op program the candidate isn't in", () => {
    const has = (inCoopProgram: string) =>
      unsetFields(ProfileSchema.parse({ coop: { inCoopProgram } })).has("coop.advisorName");
    expect([has(""), has("yes"), has("no")]).toEqual([true, true, false]);
  });

  it("blocks on a co-op advisor or rank and match only for a candidate who may be in a program", async () => {
    const fields = [
      field("Co-op advisor name"),
      field("Co-op coordinator email"),
      field("Does your co-op program follow a rank/match process?", YES_NO),
    ];
    const blocks = async (inCoopProgram: string) =>
      (await map(fields, ProfileSchema.parse({ coop: { inCoopProgram } }))).decisions.map((d) => !!d.unset);
    expect(await blocks("yes")).toEqual([true, true, true]);
    expect(await blocks("")).toEqual([true, true, true]);
    expect(await blocks("no")).toEqual([false, false, false]);
  });
});

describe("required questions a blank Profile field is for", () => {
  it("are left to the user though the résumé answers them, and nothing else on the page is guessed", async () => {
    const gpa = field("What is your GPA?");
    const profile = ProfileSchema.parse({ education: [{ school: "Example University" }] });
    const { decisions, calls } = await map([gpa, field("Favourite editor?")], profile, {
      [gpa.id]: "education.0.gpa",
    });
    expect(decisions[0]).toMatchObject({
      action: "flag",
      unset: true,
      note: "Set GPA (Example University) in Education in your Profile",
    });
    expect(decisions[1].action).toBe("fill");
    expect(calls.filter((c) => /best chance/.test(c.system))).toHaveLength(0);
  });

  it("are answered as before when optional, in manual mode, or for a field that isn't blank", async () => {
    const profile = ProfileSchema.parse({ education: [{ gpa: "3.8" }] });
    const named = { GPA: "preferences.noticePeriod" };
    const action = async (f: FieldDescriptor, n: Record<string, string>, yolo = true) =>
      (await map([f], profile, n, yolo)).decisions[0].action;
    expect(await action(field("GPA"), named)).toBe("flag");
    expect(await action(field("GPA", { required: false }), named)).toBe("fill");
    expect(await action(field("GPA"), named, false)).toBe("fill");
    expect(await action(field("GPA"), { GPA: "education.0.gpa" })).toBe("fill");
  });

  it("are caught by the best guess when the first pass flags one without naming the field", async () => {
    const pay = field("What are your salary expectations?");
    const call = async (s: { system: string }) => {
      const guess = /best chance/.test(s.system);
      const decision = { fieldId: pay.id, action: guess ? "fill" : "flag", text: "Competitive", confidence: "low" };
      const blankField = guess ? "preferences.desiredCompensation.amount" : "none";
      return { data: { decisions: [{ ...decision, blankField }], verdicts: [] }, usedModel: "m", keyLabel: "k" };
    };
    const ctx = { ai: { call } as unknown as Gemini, settings: defaultSettings(), model: "m", fallback: null };
    const input = { fields: [pay], profile: ProfileSchema.parse({}), documents: [], job: null, yolo: true };
    const { decisions } = await mapFields(ctx, input);
    expect(decisions[0]).toMatchObject({ action: "flag", unset: true, note: "Set Lowest pay in Preferences in your Profile" }); // prettier-ignore
  });

  it("tells the AI of blank fields in YOLO only", async () => {
    const profile = ProfileSchema.parse({});
    const [yolo] = (await map([field("Favourite editor?")], profile)).calls;
    const [manual] = (await map([field("Favourite editor?")], profile, {}, false)).calls;
    expect(yolo.payload.unsetProfileFields).toMatchObject({
      "personal.firstName": expect.stringMatching(/^First name/),
    });
    expect(manual.payload).not.toHaveProperty("unsetProfileFields");
    expect(manual.system).not.toContain("unsetProfileFields");
  });

  it("block the answers code would give from nothing", async () => {
    const authorized = field("Are you legally authorized to work in Canada?", YES_NO);
    const whole = field("Can you work full-time for the whole internship, May 4 to August 31, 2090?", YES_NO);
    const reference = field("Email", { section: "Reference 1" });
    const flags = async (profile: Profile) =>
      (await map([authorized, whole, reference], profile)).decisions.map((d) => !!d.unset);
    expect(await flags(ProfileSchema.parse({}))).toEqual([true, true, true]);
    const set = {
      workAuthorization: { entries: [{ country: "Canada", authorized: "yes" }] },
      preferences: { earliestStartDate: "2090-01-01", availableUntil: "2090-12-31", hoursPerWeek: "40" },
      referral: { references: [{ name: "Grace Hopper", email: "grace@example.com" }] },
    };
    expect(await flags(ProfileSchema.parse(set))).toEqual([false, false, false]);
    // The hours alone.
    const { hoursPerWeek: _, ...dates } = set.preferences;
    expect(await flags(ProfileSchema.parse({ ...set, preferences: dates }))).toEqual([false, true, false]);
  });

  it("keep a saved answer to the same question", async () => {
    const whole = field("Can you commit to the whole internship?", YES_NO);
    const saved = {
      id: "1",
      question: whole.label,
      normalizedQuestion: "can you commit to the whole internship",
      kind: "radio_group",
      answer: "Yes",
    };
    const unset = async (learnedAnswers: object[]) =>
      !!(await map([whole], ProfileSchema.parse({ learnedAnswers }))).decisions[0].unset;
    expect([await unset([]), await unset([saved])]).toEqual([true, false]);
  });
});

it("a name needs each of its parts, a location its city", () => {
  expect(profileFields("personal.firstName + lastName")).toEqual(["personal.firstName", "personal.lastName"]);
  expect(profileFields("personal.address.city + region + country")).toEqual(["personal.address.city"]);
  expect(profileFields("personal.phone")).toEqual(["personal.phone.number"]);
});
