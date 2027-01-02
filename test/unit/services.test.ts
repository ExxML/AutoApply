import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  deniesNeededSponsorship,
  auditAnswers,
  localDecisions,
  validateDecisions,
  compactProfile,
  mapFields,
  payTarget,
} from "../../src/background/services/mapFields";
import { chooseOptions, validateChoices } from "../../src/background/services/chooseOptions";
import { draftEssays } from "../../src/background/services/draftEssays";
import { pickResume } from "../../src/background/services/pickResume";
import { unsetFields } from "../../src/background/services/unsetFields";
import { parseEssayLimits, stripMarkdown, trimToLimits, wordCount } from "../../src/shared/essay";
import { BadOutputError } from "../../src/background/gemini/errors";
import type { Gemini } from "../../src/background/gemini/client";
import type { DocumentMeta, FieldDescriptor, FieldKind, JobContext } from "../../src/shared/types";
import { defaultSettings } from "../../src/shared/settings";
import { emptyProfile, ExperienceSchema, ReferenceSchema, WorkAuthEntrySchema } from "../../src/shared/profileSchema";
import { todayIso } from "../../src/shared/time";
import { sinAnswer } from "../../src/shared/constants";

const field = (id: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id,
  kind: "text",
  label: id,
  required: false,
  optionsKnown: true,
  ...extra,
});

describe("response validation (§10.8.1)", () => {
  const fields = [
    field("f1"),
    field("f2", { kind: "radio_group", options: ["Yes", "No"] }),
    field("f3", { kind: "select", options: ["A", "B", "C"] }),
    field("f4", { kind: "checkbox_group", options: ["x", "y", "z"] }),
  ];

  it("drops unknown ids and flags missing ones", () => {
    const out = validateDecisions(fields, [
      { fieldId: "nope", action: "fill", text: "x", confidence: "high", sources: ["personal"] },
      { fieldId: "f1", action: "fill", text: "Ada", confidence: "high", sources: ["personal"] },
    ]);
    expect(out.map((d) => d.fieldId)).toEqual(["f1", "f2", "f3", "f4"]);
    expect(out[0]).toMatchObject({ action: "fill", text: "Ada" });
    expect(out[1]).toMatchObject({ action: "flag", note: "No AI decision" });
  });

  it("flags an answer that reads as an AI's, unless the user's instruction asked for it", () => {
    const answer = (text: string, told = false) =>
      validateDecisions(
        [field("f1")],
        [{ fieldId: "f1", action: "fill", text, confidence: "high", sources: ["resume"] }],
        told,
      )[0];
    const flagged = answer("As an AI, I have no employer.");
    expect(flagged).toMatchObject({ action: "flag", note: "The answer read as AI-written" });
    expect(flagged.suggestion).toBeUndefined();
    expect(answer("As an AI, I have no employer.", true).action).toBe("fill");
    expect(answer("As an AI engineer, I shipped two products.").action).toBe("fill");
  });

  it("answers a skipped required 'If …' follow-up with N/A, and flags other skipped required fields", () => {
    const req = (label: string) => field(label, { label, kind: "textarea", required: true });
    const out = validateDecisions(
      [req("If less than 40 hours/week, please state how many hours"), req("Why us?")],
      ["If less than 40 hours/week, please state how many hours", "Why us?"].map((fieldId) => ({
        fieldId,
        action: "skip" as const,
        confidence: "high" as const,
        sources: [],
      })),
    );
    expect(out.map((d) => d.text ?? d.action)).toEqual(["N/A", "flag"]);
  });

  it("reads a fill given only as a search query as its answer", () => {
    const out = validateDecisions(
      [field("school", { kind: "dropdown", optionsKnown: false })],
      [{ fieldId: "school", action: "fill", searchQuery: "MIT", confidence: "high", sources: ["education"] }],
    );
    expect(out[0]).toMatchObject({ action: "fill", intendedAnswer: "MIT" });
  });

  it("leaves an optional box unticked without a source, but flags a required one", () => {
    const box = (id: string, required: boolean) => field(id, { kind: "checkbox", required });
    const out = validateDecisions(
      [box("custom", false), box("req", true)],
      ["custom", "req"].map((fieldId) => ({
        fieldId,
        action: "fill" as const,
        checked: false,
        confidence: "high" as const,
        sources: [],
      })),
    );
    expect(out.map((d) => d.action)).toEqual(["fill", "flag"]);
  });

  it("turns out-of-range or non-integer indexes into flags", () => {
    const out = validateDecisions(fields, [
      { fieldId: "f2", action: "fill", optionIndexes: [2], confidence: "high", sources: ["personal"] },
      { fieldId: "f3", action: "fill", optionIndexes: [1.5], confidence: "high", sources: ["personal"] },
    ]);
    expect(out[1].action).toBe("flag");
    expect(out[2].action).toBe("flag");
  });

  it("keeps only the first index for single-choice fields but all for multi", () => {
    const out = validateDecisions(fields, [
      { fieldId: "f3", action: "fill", optionIndexes: [2, 0], confidence: "high", sources: ["personal"] },
      { fieldId: "f4", action: "fill", optionIndexes: [0, 2], confidence: "high", sources: ["personal"] },
    ]);
    expect(out[2].optionIndexes).toEqual([2]);
    expect(out[3].optionIndexes).toEqual([0, 2]);
  });

  it("a single-choice decision follows the option the model names over its index", () => {
    const out = validateDecisions(
      [field("y", { kind: "select", options: ["2024", "2028"] })],
      [
        {
          fieldId: "y",
          action: "fill",
          intendedAnswer: "2028",
          optionIndexes: [0],
          confidence: "high",
          sources: ["personal"],
        },
      ],
    );
    expect(out[0].optionIndexes).toEqual([1]);
    // Plaid: no 2028 among the years; the index points at 2027.
    const missing = (options: string[]) =>
      validateDecisions(
        [field("y", { kind: "select", options })],
        [
          {
            fieldId: "y",
            action: "fill",
            intendedAnswer: "2028",
            optionIndexes: [0],
            confidence: "high",
            sources: ["education"],
          },
        ],
      )[0];
    expect(missing(["2027", "2026"])).toMatchObject({ action: "flag", note: "No option for 2028", suggestion: "2028" });
    expect(missing(["Class of 2028", "2026"])).toMatchObject({ action: "fill", optionIndexes: [0] });
  });

  it("a skipped required field becomes a flag", () => {
    const out = validateDecisions(
      [field("d", { required: true }), field("o")],
      [
        { fieldId: "d", action: "skip", confidence: "high" },
        { fieldId: "o", action: "skip", confidence: "high" },
      ],
    );
    expect(out.map((d) => d.action)).toEqual(["flag", "skip"]);
  });

  it("a fill citing none of the candidate's data is a guess, left for the user", () => {
    const today = todayIso().split("-");
    const out = validateDecisions(
      [
        field("q1", { kind: "radio_group", options: ["Yes", "No"], label: "Offer deadlines?" }),
        field("q2", { label: "Preferred office" }),
        field("q3", { label: "School" }),
        field("q4", { kind: "file", label: "Transcript" }),
        field("q5", { kind: "checkbox", label: "I agree to the terms" }),
        field("q6", { label: "Date" }),
        field("q7", { kind: "dropdown", label: "Please read the agreement below", options: ["I will read it."] }),
        field("q8", { kind: "dropdown", label: "AI Policy for Application", options: ["Yes", "No"] }),
        field("q9", { label: "Today's Date of Application (MM/DD/YY Format)" }),
      ],
      [
        { fieldId: "q1", action: "fill", optionIndexes: [1], confidence: "high", sources: [] },
        { fieldId: "q2", action: "fill", text: "Toronto", confidence: "high", sources: ["job.descriptionExcerpt"] },
        { fieldId: "q3", action: "fill", text: "MIT", confidence: "high", sources: ["profile.education"] },
        { fieldId: "q4", action: "fill", documentId: "t", confidence: "high" },
        { fieldId: "q5", action: "fill", checked: true, confidence: "high" },
        { fieldId: "q6", action: "fill", text: `${today[1]}/${today[2]}/${today[0]}`, confidence: "high" },
        { fieldId: "q7", action: "fill", optionIndexes: [0], confidence: "high", sources: ["profile"] },
        { fieldId: "q8", action: "fill", optionIndexes: [0], confidence: "high", sources: ["profile"] },
        { fieldId: "q9", action: "fill", text: `${today[1]}/${today[2]}/${today[0].slice(2)}`, confidence: "high" },
      ],
    );
    expect(out.map((d) => d.action)).toEqual(["flag", "flag", "fill", "fill", "fill", "fill", "fill", "fill", "fill"]);
    expect(out[0]).toMatchObject({ note: "Not in your profile" });
    expect(out[0].suggestion).toBeUndefined();
  });

  it("gives the Profile's completed work terms (Vehement)", () => {
    const profile = emptyProfile();
    profile.coop.workTermNumber = "4th work term";
    profile.coop.workTermsCompleted = "2";
    const label =
      "Since the start of your current academic program, how many work terms have you completed? A work term is any full-time opportunity.";
    const ask = (over: Partial<FieldDescriptor>) =>
      localDecisions({ fields: [field("a", { label, ...over })], profile, documents: [], job: null }).get("a");
    expect(ask({ kind: "select", options: ["0", "1", "2", "3", "4 or more"], optionsKnown: true })).toMatchObject({
      optionIndexes: [2],
    });
    expect(ask({ kind: "select", options: ["0", "1+"], optionsKnown: true })).toMatchObject({ optionIndexes: [1] });
    expect(ask({ kind: "typeahead" })).toMatchObject({ intendedAnswer: "2" });
    expect(ask({ kind: "number" })).toMatchObject({ text: "2" });
    expect(ask({ label: "How many work terms will you have completed by May 2027?" })?.text).not.toBe("2");
    profile.coop.workTermsCompleted = "";
    expect(ask({ kind: "number" })?.action).toBe("flag");
  });

  it("searches Workday's Citizenship Status prompt by status and country (Allsafe)", () => {
    const profile = emptyProfile();
    const entry = (country: string, status: string) => ({
      country,
      status,
      authorized: "yes" as const,
      requiresSponsorshipNow: "no" as const,
      requiresSponsorshipFuture: "no" as const,
      notes: "",
    });
    profile.workAuthorization.entries = [entry("Canada", "Citizen")];
    const ask = (over: Partial<FieldDescriptor>) =>
      localDecisions({
        fields: [field("a", { label: "Citizenship Status", kind: "typeahead", optionsKnown: false, ...over })],
        profile,
        documents: [],
        job: null,
      }).get("a");
    const want = { intendedAnswer: "Citizen (Canada)", searchQuery: "Citizen (Canada)" };
    expect(ask({})).toMatchObject(want);
    expect(ask({ kind: "dropdown", options: ["Canada", "Chile"], optionsKnown: true })).toMatchObject(want);
    expect(ask({ kind: "dropdown", options: ["Citizen", "Permanent resident"], optionsKnown: true })).toBeUndefined();
    expect(ask({ kind: "text" })).toBeUndefined();
    // A plain "Citizenship" list, unread: finds the country or its people, not every "… Citizen" (Oracle).
    const plain = { intendedAnswer: "Canada", searchQuery: "Canad" };
    expect(ask({ label: "Citizenship" })).toMatchObject(plain);
    expect(ask({ label: "Country of Citizenship", kind: "dropdown" })).toMatchObject(plain);
    expect(ask({ label: "Citizenship", options: ["Canadian", "Vatican Citizen"] })).toBeUndefined();
    profile.workAuthorization.entries = [entry("France", "Citizen")];
    expect(ask({ label: "Citizenship" })).toBeUndefined();
    profile.workAuthorization.entries = [entry("Canada", "Work permit")];
    expect(ask({})).toBeUndefined();
    expect(ask({ label: "Citizenship" })).toBeUndefined();
  });

  it("never gives the desired pay as the pay already earned (Ono-Sendai)", () => {
    const labels = [
      "What is your current or most recent salary? Please also list other compensation (i.e. bonus, stock)",
      "Previous compensation",
      "Current salary and expected salary",
      "Salary for your current application",
      "Salary expectations",
    ];
    const out = validateDecisions(
      labels.map((label, i) => field(`p${i}`, { label, kind: "textarea" })),
      labels.map((_, i) => ({
        fieldId: `p${i}`,
        action: "fill",
        text: "20 CAD per hour",
        confidence: "high",
        sources: ["profile.preferences.desiredCompensation"],
      })),
    );
    expect(out.map((d) => d.action)).toEqual(["flag", "flag", "fill", "fill", "fill"]);
  });

  it("low confidence becomes a flag with the suggestion kept", () => {
    const out = validateDecisions(fields, [{ fieldId: "f2", action: "fill", optionIndexes: [0], confidence: "low" }]);
    expect(out[1]).toMatchObject({ action: "flag", suggestion: "Yes" });
  });

  it("chooseOptions validation nulls low-confidence / out-of-range choices", () => {
    const items = [
      { fieldId: "a", question: "q", intendedAnswer: "BC", options: ["Alberta", "British Columbia"], multiple: false },
      { fieldId: "b", question: "q", intendedAnswer: "x", options: ["1"], multiple: false },
      { fieldId: "c", question: "q", intendedAnswer: "x", options: ["1"], multiple: false },
    ];
    const out = validateChoices(items, [
      { fieldId: "a", optionIndexes: [1, 0], confidence: "high" },
      { fieldId: "b", optionIndexes: [5], confidence: "high" },
      { fieldId: "c", optionIndexes: [0], confidence: "low" },
      { fieldId: "zzz", optionIndexes: [0], confidence: "high" },
    ]);
    expect(out).toEqual([
      { fieldId: "a", optionIndexes: [1], confidence: "high" },
      { fieldId: "b", optionIndexes: null, confidence: "low" },
      { fieldId: "c", optionIndexes: null, confidence: "low" },
    ]);
  });
});

describe("mapFields chunking and splitting (§10.7)", () => {
  it("splits a chunk in half when the output is truncated, then flags a single failing field", async () => {
    const sizes: number[] = [];
    const gemini = {
      call: async (s: { payload: { fields: FieldDescriptor[] } }) => {
        const fs = s.payload.fields;
        sizes.push(fs.length);
        if (fs.some((f) => f.id === "bad")) throw new BadOutputError("MAX_TOKENS", true);
        return {
          data: {
            decisions: fs.map((f) => ({
              fieldId: f.id,
              action: "fill",
              text: "x",
              confidence: "high",
              sources: ["personal"],
            })),
          },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const fields = ["a", "b", "bad", "d"].map((id) => field(id));
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile: emptyProfile(), documents: [], job: null },
    );
    expect(r.decisions.map((d) => d.action)).toEqual(["fill", "fill", "flag", "fill"]);
    expect(sizes[0]).toBe(4);
  });

  it("splits fields into even chunks and audits each chunk's own fills", async () => {
    const mapped: number[] = [];
    const audited: number[] = [];
    const gemini = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[]; items?: unknown[] } }) => {
        if (s.system.startsWith("You audit")) {
          audited.push(s.payload.items!.length);
          return { data: { verdicts: [] }, usedModel: "m", keyLabel: "k" };
        }
        mapped.push(s.payload.fields!.length);
        const decisions = s.payload.fields!.map((f) => ({
          fieldId: f.id,
          action: "fill",
          text: "x",
          confidence: "high",
          sources: ["profile.education"],
        }));
        return { data: { decisions }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: { ...defaultSettings(), maxFieldsPerRequest: 6 }, model: "m", fallback: null },
      {
        fields: Array.from({ length: 20 }, (_, i) => field(`q${i}`)),
        profile: emptyProfile(),
        documents: [],
        job: null,
      },
    );
    expect(mapped).toEqual([5, 5, 5, 5]);
    expect(audited).toEqual([5, 5, 5, 5]);
    expect(r.decisions.map((d) => d.fieldId)).toEqual(Array.from({ length: 20 }, (_, i) => `q${i}`));

    mapped.length = 0;
    const fields = Array.from({ length: 20 }, (_, i) =>
      field(`q${i}`, i === 5 ? { hint: 'Follow-up to the previous question: "q4"' } : {}),
    );
    await mapFields(
      { ai: gemini, settings: { ...defaultSettings(), maxFieldsPerRequest: 6 }, model: "m", fallback: null },
      { fields, profile: emptyProfile(), documents: [], job: null },
    );
    expect(mapped).toEqual([6, 5, 5, 4]);
  });

  it("audits the AI's fills: an answer the candidate's data does not support is left blank", async () => {
    const audited: string[][] = [];
    const gemini = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => {
        if (s.system.startsWith("You audit")) {
          audited.push(s.payload.items!.map((i) => i.fieldId));
          return { data: { verdicts: [{ fieldId: "funding", supported: false }] }, usedModel: "m", keyLabel: "k" };
        }
        const decisions = s.payload.fields!.map((f) => ({
          fieldId: f.id,
          action: "fill",
          text: f.id === "heard" ? "Other" : f.id === "status" ? "I require sponsorship" : "No",
          checked: f.id !== "decline",
          confidence: "high",
          sources: ["profile.education"],
        }));
        return { data: { decisions }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const fields = [
      field("school"),
      field("funding", { label: "Do you receive active funding?" }),
      field("terms", { kind: "checkbox", label: "I agree to the terms" }),
      field("auth", { label: "Are you authorized to work in the country where you are applying?" }),
      field("heard", { label: "Where did you first hear about this job?" }),
      field("status", { label: "Your work authorization status in the United States" }),
      field("decline", { kind: "checkbox", label: "I decline to answer the following questions." }),
    ];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile: emptyProfile(), documents: [], job: null },
    );
    expect(audited).toEqual([["school", "funding"]]);
    expect(r.decisions.map((d) => [d.fieldId, d.action])).toEqual([
      ["school", "fill"],
      ["funding", "flag"],
      ["terms", "fill"],
      ["auth", "fill"],
      ["heard", "fill"],
      ["status", "fill"],
      ["decline", "fill"],
    ]);
    expect(r.decisions[1]).toMatchObject({ note: "Not in your profile" });
  });

  it("tells the model the answer given here to the question a follow-up follows", async () => {
    const hints: (string | undefined)[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        hints.push(...(s.payload.fields ?? []).map((f) => f.hint));
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "skip", confidence: "high" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const asked = "May we contact your current employer?";
    const hint = `Follow-up to the previous question: "${asked}"`;
    const profile = emptyProfile();
    profile.background.contactCurrentEmployer = "yes";
    await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label: asked, kind: "select", options: ["Yes", "No"] }),
          field("b", { label: "If yes, who should we contact?", hint }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(hints).toEqual([`${hint}. The candidate answered it: "Yes".`]);
  });

  it("explains a work authorization status answered 'Other' in its follow-up", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "skip", confidence: "high" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.workAuthorization.entries = [
      { ...emptyProfile().workAuthorization.entries[0], country: "Canada", authorized: "yes", status: "Citizen" },
    ];
    const asked = "What is your work authorization status in the United States?";
    const ask = async () => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [
            field("s", {
              label: asked,
              kind: "radio_group",
              options: ["US Citizen or Permanent Resident", "H1B", "TN", "Other (please explain below)"],
            }),
            field("o", { label: "If you answered other:", hint: `Follow-up to the previous question: "${asked}"` }),
          ],
          profile,
          documents: [],
          job: null,
        },
      );
      return r.decisions.map((d) => d.intendedAnswer ?? d.text);
    };
    expect(await ask()).toEqual([
      "Other (please explain below)",
      "Citizen of Canada. I would need employer sponsorship to work in the United States.",
    ]);
    // "None" is no status to name.
    profile.workAuthorization.entries[0].status = "None";
    expect(await ask()).toEqual([
      "Other (please explain below)",
      "Authorized to work in Canada. I would need employer sponsorship to work in the United States.",
    ]);
  });

  it("answers a current immigration status asked after a sponsorship lead-in", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    profile.workAuthorization.entries = [
      { ...emptyProfile().workAuthorization.entries[0], country: "Canada", authorized: "yes", status: "Citizen" },
    ];
    const label =
      "If you answered “Yes” above to requiring visa sponsorship now or in the future for work authorization, please respond to the following questions. What is your current immigration status/basis of your current work authorization?";
    const ask = async (options?: string[], asked = label) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("s", {
                label: asked,
                hint: `Follow-up to the previous question: "Will you require visa sponsorship to work in the United States?"`,
                kind: "dropdown",
                options,
                optionsKnown: !!options,
              }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(
      await ask(["N/A (I do not require work authorization)", "F-1 OPT", "TN", "No Current Work Authorization"]),
    ).toBe("No Current Work Authorization");
    expect(await ask()).toBe("No current work authorization");
    // Omni Consumer's: the model picked "F1 or OPT/CPT" for a Canadian with no US visa.
    const visas = [
      "H1B visa",
      "F1 or OPT/CPT",
      "TN visa",
      "Other",
      "N/A - I am a US citizen, legal permanent resident",
    ];
    expect(await ask(visas, "If you answered no to the above question, what type of visa are you on")).toBe("Other");
  });

  it("answers which country the role is in from the job's location", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ask = async (location: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("r", { label: "Are you applying to a role in:", kind: "select", options: ["Poland", "Other"] }),
            ],
            profile: emptyProfile(),
            documents: [],
            job: { company: "Tricell", title: "", jobTitle: "Intern", url: "", location, text: "", capturedAt: 0 },
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(await ask("Warsaw, Poland")).toBe("Poland");
    expect(await ask("Mountain View, CA")).toBe("Other");
  });

  it("picks the office the job's location names", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const options = ["San Francisco", "Toronto", "Vienna"];
    const profile = emptyProfile();
    const ask = async (location: string, label = "Which office are you applying to?", listed = options) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("o", { label, kind: "radio_group", options: listed })],
            profile,
            documents: [],
            job: { company: "Sentry", title: "", jobTitle: "Intern", url: "", location, text: "", capturedAt: 0 },
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(await ask("Vienna, Austria; Remote (Austria)")).toBe("Vienna");
    expect(await ask("Toronto, ON; San Francisco, CA")).toBe("flag");
    const provinces = ["Alberta", "British Columbia", "Manitoba", "Ontario"];
    expect(await ask("Winnipeg, MB, CA", "Preferred Location", provinces)).toBe("flag");
    profile.preferences = { ...profile.preferences, willingToRelocate: "yes", preferredLocations: ["Any"] };
    expect(await ask("Toronto, ON; San Francisco, CA")).toBe("San Francisco");
    expect(await ask("Winnipeg, MB, CA", "Preferred Location", provinces)).toBe("Manitoba");
    expect(await ask("Vienna, Austria", "What is your preferred work location?")).toBe("Vienna");
    expect(await ask("Remote", "Preferred Location", provinces)).toBe("flag");
  });

  it("ticks the terms inside the availability window", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.availableUntil = "2028-05-01";
    const ask = async (options: string[]) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("t", {
                label: "Which term(s) would you like to be considered for?",
                kind: "checkbox_group",
                options,
                multiple: true,
              }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    profile.coop.availableMonths = ["All"];
    expect(await ask(["Winter (January - May)", "Summer (May - August)"])).toBe(
      "Winter (January - May), Summer (May - August)",
    );
    expect(await ask(["Fall 2026", "Summer 2027", "Fall 2028"])).toBe("Summer 2027");
    expect(await ask(["Summer 2027", "Flexible dates"])).toBe("flag");
    // "Other" is no term (Rippling: the AI ticked all of them); a combined one starts with its first season.
    expect(await ask(["Fall 2026", "Summer 2027", "Other"])).toBe("Summer 2027");
    expect(await ask(["Fall 2026", "Other"])).toBe("flag");
    profile.preferences.earliestStartDate = "2027-09-01";
    expect(
      await ask(["Spring 2027", "Summer 2027", "Fall 2027", "Spring/Summer 2027", "Summer/Fall 2027", "Other"]),
    ).toBe("Fall 2027");
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.coop.availableMonths = ["May", "June", "July", "August"];
    expect(await ask(["Winter (January - May)", "Summer (May - August)"])).toBe("Summer (May - August)");
    profile.coop.availableMonths = ["All"];
    const one = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("o", {
            label: "Do you prefer a winter or summer internship?",
            kind: "select",
            options: ["Winter 2027", "Summer 2027"],
          }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(one.decisions[0].intendedAnswer).toBe("Winter 2027");
    // Asked for one season, the posting's own; a second choice depends on the first, so it isn't decided here (Amazon).
    const seasons = async (label: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("s", { label, kind: "dropdown", options: ["Winter", "Summer", "Fall"] })],
            profile,
            documents: [],
            job: {
              company: "Amazon",
              title: "",
              jobTitle: "Software Development Engineer Intern - Summer 2027 (CAN)",
              url: "",
              text: "",
              capturedAt: 0,
            },
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(await seasons("Please indicate your first choice for internship season.")).toBe("Summer");
    expect(await seasons("Please indicate your second choice for internship season.")).toBe("flag");
  });

  it("ticks the work term lengths the profile accepts", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const ask = async (
      options: string[],
      label = "Which work term lengths are you available for? (select all that apply)",
    ) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("l", {
                label,
                kind: "checkbox_group",
                options,
                multiple: true,
              }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(await ask(["4 months", "8 months"])).toBe("flag");
    profile.coop.acceptableTermLengths = ["All"];
    expect(await ask(["4 months", "8 months", "12 months"])).toBe("4 months, 8 months, 12 months");
    expect(await ask(["4 months", "Other"])).toBe("flag");
    // Bare lengths, whatever the wording.
    const lamna = ["4 months", "8 months", "12 months", "16 months"];
    expect(await ask(lamna, "Please indicate your availability for the internship.")).toBe(lamna.join(", "));
    expect(await ask(["4 months", "Other"], "Please indicate your availability.")).toBe("flag");
    profile.coop.acceptableTermLengths = ["4 months", "8 months"];
    expect(await ask(["4-month term", "8-month term", "12-month term"])).toBe("4-month term, 8-month term");
    // Asked for one: "Either" when two or more suit.
    const one = async (label: string, options: string[]) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          { fields: [field("o", { label, kind: "radio_group", options })], profile, documents: [], job: null },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    const terms = ["Jan - Apr 2027 (4 months)", "Jan - Aug 2027 (8 months)", "Either"];
    expect(await one("Which co-op term are you applying for?", terms)).toBe("Either");
    // Without one: the longest that suits, else the posting's own.
    expect(await one("Which co-op term are you applying for?", terms.slice(0, 2))).toBe("Jan - Aug 2027 (8 months)");
    const posting = {
      url: "",
      company: "",
      jobTitle: "",
      location: "",
      header: "",
      text: "This is a 4-month co-op term.",
    };
    const named = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("o", {
            label: "Which co-op term are you applying for?",
            kind: "radio_group",
            options: terms.slice(0, 2),
          }),
        ],
        profile,
        documents: [],
        job: posting as never,
      },
    );
    expect(named.decisions[0].intendedAnswer).toBe("Jan - Apr 2027 (4 months)");
    // Prestige Worldwide: only the title names the length.
    const titled = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("p", {
            label: "Please select the preferred term length you are available for",
            kind: "dropdown",
            options: ["4 months", "8 months"],
          }),
        ],
        profile,
        documents: [],
        job: { ...posting, title: "Software Developer (Co-op/Internship) - 4 Months", text: "" } as never,
      },
    );
    expect(titled.decisions[0].intendedAnswer).toBe("4 months");
    profile.coop.acceptableTermLengths = ["8 months"];
    expect(await one("Which co-op term are you applying for?", terms)).toBe("flag");
  });

  it("ticks the technologies the profile's skills and projects name", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.skills.technical = ["Python", "TypeScript", "Java", "C/C++", "React", "Node.js"];
    profile.projects = [{ name: "P", url: "", description: "", tech: ["Docker"] }];
    const ask = async (label: string, options: string[]) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("s", { label, kind: "checkbox_group", options, multiple: true })],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(
      await ask("Which languages are you proficient in?", ["Go", "Rust", "Python", "Java", "TypeScript", "C++"]),
    ).toBe("Python, Java, TypeScript, C++");
    expect(await ask("Which frameworks or tools have you used?", ["ReactJS", "NodeJS", "Docker", "Kubernetes"])).toBe(
      "ReactJS, NodeJS, Docker",
    );
    expect(await ask("Select up to 2 languages you know best", ["Java", "Go", "Python", "TypeScript"])).toBe(
      "Python, TypeScript",
    );
    expect(await ask("Which languages do you speak?", ["English", "French"])).toBe("flag");
    expect(await ask("Which languages have you not used?", ["Python", "Go"])).toBe("flag");
  });

  it("keeps an office or term pick from a list the profile accepts all of", async () => {
    const gemini = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => {
        if (s.system.startsWith("You audit")) {
          const verdicts = s.payload.items!.map((i) => ({ fieldId: i.fieldId, supported: false }));
          return { data: { verdicts }, usedModel: "m", keyLabel: "k" };
        }
        const decisions = s.payload.fields!.map((f) => ({
          fieldId: f.id,
          action: "fill",
          optionIndexes: [1],
          confidence: "medium",
          sources: ["preferences"],
        }));
        return { data: { decisions }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences = {
      ...profile.preferences,
      willingToRelocate: "yes",
      relocationNotes: "Anywhere",
      preferredLocations: ["Any"],
      earliestStartDate: "2027-01-01",
      availableUntil: "2028-05-01",
    };
    profile.coop.availableMonths = ["All"];
    const sel = (id: string, label: string, options: string[]) => field(id, { label, kind: "select", options });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          sel("o", "Which of the following locations are you open to living and working in?", [
            "New York, NY",
            "Austin, TX",
          ]),
          sel("t", "Do you prefer a winter or summer internship?", ["Winter 2027", "Summer 2027"]),
          sel("x", "Which team do you prefer?", ["Infra", "Product"]),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.action)).toEqual(["fill", "fill", "flag"]);
  });

  it("leaves the check of AI answers to the page's review, and audits them when there was none", async () => {
    const systems: string[] = [];
    const ai = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => {
        systems.push(s.system.slice(0, 9));
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          text: "Example University",
          confidence: "high",
          sources: ["education"],
        }));
        const verdicts = (s.payload.items ?? []).map((i) => ({ fieldId: i.fieldId, supported: i.fieldId === "a" }));
        return { data: { decisions, verdicts }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ctx = { ai, settings: defaultSettings(), model: "m", fallback: null };
    const input = {
      fields: [field("a", { label: "Campus attended" }), field("b", { label: "Club sponsor" })],
      profile: emptyProfile(),
      documents: [],
      job: null,
    };
    const { decisions } = await mapFields(ctx, { ...input, reviewed: true });
    expect(systems).toEqual(["You fill "]);
    expect(decisions).toMatchObject([
      { action: "fill", unchecked: true },
      { action: "fill", unchecked: true },
    ]);
    expect(await auditAnswers(ctx, input, decisions)).toEqual(["b"]);
    // Without a review, audited at once, as before.
    const plain = await mapFields(ctx, input);
    expect(plain.decisions.map((d) => d.action)).toEqual(["fill", "flag"]);
    expect(plain.decisions.some((d) => d.unchecked)).toBe(false);
  });

  it("shows the audit the hint a question points at", async () => {
    const questions: string[] = [];
    const gemini = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[]; items?: { question: string }[] } }) => {
        if (s.system.startsWith("You audit")) {
          questions.push(...s.payload.items!.map((i) => i.question));
          return { data: { verdicts: [] }, usedModel: "m", keyLabel: "k" };
        }
        const decisions = s.payload.fields!.map((f) => ({
          fieldId: f.id,
          action: "fill",
          text: "No",
          confidence: "high",
          sources: ["profile.workAuthorization"],
        }));
        return { data: { decisions }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const label = "Would you require an export license under the circumstances described below?";
    const fields = [
      field("a", { label, hint: "Needed by citizens of Cuba or Iran." }),
      field("b", { label: "Do you receive active funding?", hint: "Select..." }),
    ];
    await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile: emptyProfile(), documents: [], job: null },
    );
    expect(questions).toEqual([`${label} Needed by citizens of Cuba or Iran.`, "Do you receive active funding?"]);
  });

  it("tells the model which country each work authorization question is about", async () => {
    const sent: Record<string, unknown>[] = [];
    const gemini = {
      call: async (s: { system: string; payload: { fields?: Record<string, unknown>[] } }) => {
        const fields = s.payload.fields ?? [];
        sent.push(...fields);
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    const ask = (location: string, ...labels: string[]) =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: labels.map((l, i) => field(`f${i}`, { label: l, kind: "contenteditable" })),
          profile,
          documents: [],
          job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
        },
      );
    await ask(
      "Dublin, Ireland",
      "Are you legally authorized to work in the country you reside?",
      "Will you now or in the future require Visa Sponsorship?",
      "Are you authorized to work in the U.S.?",
      "Do you require us to sponsor a visa?",
      "First name",
      "Do you currently receive any active funding (e.g., grants, sponsorships)?",
      "Will you now or in the future require sponsorship for a visa to remain in your current location?",
      "Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa status)?",
    );
    expect(sent.map((f) => f.workCountry)).toEqual([
      "canada",
      "ireland",
      "united states",
      "ireland",
      undefined,
      undefined,
      "canada",
      "ireland",
    ]);
    sent.length = 0;
    await ask("San Francisco, CA; Toronto, ON", "Will you require sponsorship?");
    await ask("San Francisco, CA", "Will you require sponsorship?");
    await ask("Remote (Canada)", "Will you require sponsorship?");
    await ask("Toronto, ON, CA", "Will you require sponsorship?");
    await ask("Atlanta, Georgia", "Will you require sponsorship?");
    await ask("Hybrid - San Francisco", "Will you require sponsorship?");
    await ask("Vancouver, WA", "Will you require sponsorship?");
    await ask("Lisbon", "Will you require sponsorship?");
    await ask("", "Will you require sponsorship for employment visa status (e.g. H-1B visa status)?");
    // One question per job country (Yoyodyne): the job's of those named, else the candidate's.
    const either =
      "Are you legally authorized to work in Canada if the position is located in Canada OR Are you legally authorized to work in the USA if the position is located in the USA?";
    await ask("", either);
    await ask("San Francisco, CA", either);
    await ask("Lisbon", either);
    // Nothing says where the job is (Mishima's apply page), or one of its places is home: the candidate's own.
    // A place the code can't read, or only other countries: the model reads it.
    await ask("", "Are you legally authorized to work in the country in which the job is located?");
    await ask("Remote", "Will you require sponsorship?");
    await ask("London, UK; San Francisco, CA", "Will you require sponsorship?");
    expect(sent.map((f) => f.workCountry)).toEqual([
      "canada",
      "united states",
      "canada",
      "canada",
      "united states",
      "united states",
      "united states",
      "portugal",
      "united states",
      "canada",
      "united states",
      "canada",
      "canada",
      undefined,
      undefined,
    ]);
    // A description may say where ("based in Munich"): the model reads it.
    sent.length = 0;
    await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("f0", { label: "Will you require sponsorship?", kind: "contenteditable" })],
        profile,
        documents: [],
        job: { url: "", title: "", company: "", jobTitle: "", text: "This role is based in Munich.", capturedAt: 0 },
      },
    );
    expect(sent.map((f) => f.workCountry)).toEqual([undefined]);

    // Yes/no questions with a known country are answered from the profile, not asked.
    profile.workAuthorization.entries = [
      {
        country: "Canada",
        authorized: "yes",
        status: "",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
        notes: "",
      },
    ];
    sent.length = 0;
    const yn = (label: string, options = ["Yes", "No"]) => field(label, { label, kind: "select", options });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          yn("Are you legally authorized to work in the country you reside?"),
          yn("Will you now or in the future require Visa Sponsorship?", ["No, I will not", "Yes, I will"]),
          yn("Are you authorized to work in Canada without sponsorship?"),
          yn("Do you not require sponsorship?"),
          {
            ...yn("Do you require sponsorship in the United States?"),
            kind: "checkbox_group" as const,
            multiple: true,
          },
          { ...yn("Do you require sponsorship in Ireland?"), kind: "text" as const, options: undefined },
          { ...yn("Please describe your right to work in Ireland."), kind: "text" as const, options: undefined },
          {
            ...yn("Do you require visa sponsorship to work in Ireland? If yes, please share more details below"),
            kind: "textarea" as const,
            options: undefined,
          },
          yn("If offered employment, would you be legally eligible to begin employment immediately?"),
          yn("Will you now or in the future require sponsorship?", [
            "Yes, I will require sponsorship now.",
            "Yes, I will require sponsorship in the future.",
            "No, I will not require sponsorship.",
          ]),
          yn("Will you require sponsorship to work here?", ["No", "Yes", "Yes (I have OPT / CPT)"]),
          yn("Are you authorized to work in the United States now and in the future without requiring sponsorship?"),
          yn("Do you have the right to live and work in Singapore?"),
        ],
        profile,
        documents: [],
        job: { url: "", title: "", company: "", jobTitle: "", text: "", location: "Dublin, Ireland", capturedAt: 0 },
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action)).toEqual([
      "Yes",
      "Yes, I will",
      "Yes",
      "flag",
      "Yes",
      "Yes",
      "flag",
      "Yes",
      "No",
      "Yes, I will require sponsorship now.",
      "Yes",
      "No",
      "No",
    ]);
    expect(sent.map((f) => f.id)).toEqual([
      "Do you not require sponsorship?",
      "Please describe your right to work in Ireland.",
    ]);

    // The employer's terms, then the question: the terms' "sponsorship" isn't what is asked (Fabrikam).
    const terms = async (location: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              yn(
                "Fabrikam will only employ those who are legally eligible to immediately work in the Canada without current or future sponsorship. Do you currently have permanent authorization to work for any employer in the Canada?",
              ),
              yn("We are unable to sponsor work visas. Do you have authorization to work here?"),
              yn("Do you have authorization to work in this location?"),
            ],
            profile,
            documents: [],
            job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    expect(await terms("Whitby, Ontario, Canada")).toEqual(["Yes", "Yes", "Yes"]);
    expect((await terms("Dublin, Ireland")).slice(1, 3)).toEqual(["No", "No"]);

    // Mishima's Phenom apply page names no location: the candidate's own country, not the "/us/en/" site's.
    const zb = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          yn("Are you legally authorized to work in the country in which the job is located?"),
          yn("Do you currently hold a Visa or Work Permit for the country where this position is located?"),
          yn(
            "Will you now or in the future require sponsorship from Mishima to continue to work in the country in which the job is located?",
          ),
          // The same question in other words.
          yn("Are you legally permitted to work in the country where this job is located?"),
          yn("Are you legally entitled to work in the country where the role is based?"),
          yn("Can you work in this country without restrictions?"),
          yn("Are you able to provide proof of eligibility to work?"),
          yn("Are you a citizen or permanent resident of the country where this job is located?"),
          // A green card is American; working weekends is no authorization question.
          yn("Do you have a green card?"),
          yn("Are you able to work weekends?"),
          yn("Are you allowed to work overtime?"),
        ],
        profile: {
          ...profile,
          workAuthorization: {
            ...profile.workAuthorization,
            entries: [{ ...profile.workAuthorization.entries[0], status: "Citizen" }],
          },
        },
        documents: [],
        job: {
          url: "https://careers.mishima.com/us/en/apply?jobSeqNo=X",
          title: "",
          company: "",
          jobTitle: "",
          text: "",
          header: "UNITED STATES",
          capturedAt: 0,
        },
      },
    );
    expect(zb.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual([
      "Yes",
      "No",
      "No",
      "Yes",
      "Yes",
      "Yes",
      "Yes",
      "Yes",
      "No",
      "flag",
      "flag",
    ]);
  });

  it("answers whether a visa or work permit is held from the status the right to work rests on", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ask = async (
      status: string,
      label: string,
      authorized: "yes" | "no" | "" = "yes",
      location = "Toronto, ON, Canada",
    ) => {
      const profile = emptyProfile();
      profile.workAuthorization.entries = [
        {
          country: "Canada",
          authorized,
          status,
          requiresSponsorshipNow: "no",
          requiresSponsorshipFuture: "no",
          notes: "",
        },
      ];
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [field("f", { label, kind: "select", options: ["Yes", "No"] })],
          profile,
          documents: [],
          job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
        },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    const zb = "Do you currently hold a Visa or Work Permit for the country where this position is located?";
    // A citizen or permanent resident holds neither.
    expect(await ask("Citizen", zb)).toBe("No");
    expect(await ask("Permanent resident", zb)).toBe("No");
    expect(await ask("Work permit", zb)).toBe("Yes");
    expect(await ask("Study permit (co-op eligible)", zb)).toBe("Yes");
    expect(await ask("Open work permit (spouse of a Canadian citizen)", zb)).toBe("Yes");
    // A blank or other status says nothing.
    expect(await ask("", zb)).toBe("flag");
    expect(await ask("Refugee claimant", zb)).toBe("flag");
    expect(await ask("", zb, "no")).toBe("No");
    // No entry for the job's country: not allowed to work there.
    expect(await ask("Citizen", zb, "yes", "Dublin, Ireland")).toBe("No");
    // Which visa, or whether they may work there at all: not this question.
    expect(await ask("Work permit", "Do you hold an H-1B visa?", "yes", "San Francisco, CA")).toBe("flag");
    // About a visa, not holding one.
    for (const label of [
      "Have you ever been denied a visa?",
      "Do you have any visa restrictions?",
      "Do you have a valid passport and visa to travel internationally?",
      "Do you have a visa sponsor?",
    ])
      expect(await ask("Work permit", label)).toBe("flag");
    expect(await ask("Work permit", "Do you hold a valid Canadian work permit?")).toBe("Yes");
    expect(await ask("Citizen", "Are you authorized to work in Canada, or do you hold a valid work permit?")).toBe(
      "Yes",
    );
  });

  it("picks the 'need sponsorship' status where the profile has no authorization", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.workAuthorization.entries = [
      {
        country: "Canada",
        authorized: "yes",
        status: "Citizen",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
        notes: "",
      },
    ];
    const options = [
      "I'm a UK or Irish National",
      "I have a visa that gives me temporary right to work in the UK, and might need sponsorship in the future",
      "I will need visa sponsorship to start this role",
    ];
    const label =
      "We consider sponsorship case by case. Could you please tell us what's your current right to work status?";
    const ask = async (location: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("a", { label, kind: "radio_group", options })],
            profile,
            documents: [],
            job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask("London (GB)")).toEqual(["I will need visa sponsorship to start this role"]);
    expect(await ask("Toronto, Canada")).toEqual(["flag"]);
    const vercel = [
      "I am authorized to work in the country due to my nationality",
      "I am authorized to work in the country based on a valid work permit and do not need a company to sponsor my visa",
      "I am not authorized to work in the country and need visa support",
      "Other",
    ];
    const live =
      "Your authorization to work in the country where you live. Please choose the option that describes it.";
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("v", { label: live, kind: "dropdown", options: vercel })],
        profile: {
          ...profile,
          personal: { ...profile.personal, address: { ...profile.personal.address, country: "Canada" } },
        },
        documents: [],
        job: { url: "", title: "", company: "", jobTitle: "", text: "", location: "San Francisco, CA", capturedAt: 0 },
      },
    );
    expect(r.decisions[0].intendedAnswer).toBe(vercel[0]);
  });

  it("reads a sponsorship answer that says itself what it admits", () => {
    const f = field("a", {
      label:
        "Do you currently have the right to work in the UK? Please confirm whether you would require visa sponsorship now or in the future.",
    });
    const denies = (answer: string) => deniesNeededSponsorship(f, answer, "united kingdom", []);
    expect(denies("No, I require sponsorship now or in the future")).toBe(false);
    expect(denies("Yes, I have the right to work and do not require sponsorship now or in the future")).toBe(true);
    expect(denies("No")).toBe(true);
    expect(denies("No, I don't need sponsorship")).toBe(true);
  });

  it('flags an AI "None" to sponsorship where the candidate needs it', async () => {
    const gemini = {
      call: async (s: { system: string; payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          optionIndexes: [2],
          confidence: "high",
          sources: ["workAuthorization"],
        }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    const label = "For this specific internship, will you require any of the below sponsorship for employment?";
    const ask = (location: string, l = label) =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [field("v", { label: l, kind: "radio_group", options: ["J1", "F1", "None", "Other"] })],
          profile,
          documents: [],
          job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
        },
      );
    expect((await ask("San Francisco, CA")).decisions[0]).toMatchObject({ action: "flag", suggestion: "None" });
    const visa =
      "Will you now or at any time in the future require sponsorship for employment visa status (e.g. H1B, OPT)?";
    expect((await ask("San Francisco, CA", visa)).decisions[0]).toMatchObject({ action: "flag", suggestion: "None" });
    // Sirocco: "None" is right when the question is about a visa held now.
    const held = "If you are currently on a VISA sponsorship, what type of VISA? (H-1B, J1, F1, OPT, etc.)";
    expect((await ask("San Francisco, CA", held)).decisions[0]).toMatchObject({ action: "fill" });
    profile.workAuthorization.entries = [
      {
        country: "Canada",
        authorized: "yes",
        status: "",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
        notes: "",
      },
    ];
    expect((await ask("Toronto, ON")).decisions[0]).toMatchObject({ action: "fill" });
  });

  it("flags a link for a different site than the field names", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          text: /username/.test(f.id) ? "ada" : "https://github.com/ada",
          confidence: "high",
          sources: ["personal.links.github"],
        }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("Replit Profile URL"),
          field("GitHub profile"),
          field("GitHub or personal website"),
          field("Link to your Kaggle"),
          field("What is your GitLab username?"),
          field("X"),
        ],
        profile: emptyProfile(),
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.action)).toEqual(["flag", "fill", "fill", "flag", "flag", "flag"]);
  });

  it("answers interview-recording opt-ins from the profile", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const label = "As part of our interview process, we may use AI notetakers to transcribe conversations.";
    const fields = [
      field("a", { label, kind: "radio_group", options: ["Yes, I consent", "No, I do not consent"] }),
      field("b", { label: "If you are invited to an interview, it may be recorded.", kind: "checkbox" }),
      field("c", { label: "Undergraduate transcript", kind: "file" }),
    ];
    const run = () =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );
    profile.background.consentToInterviewRecording = "no";
    const r = await run();
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.checked ?? d.action)).toEqual([
      "No, I do not consent",
      false,
      "flag",
    ]);
    profile.background.consentToInterviewRecording = "";
    await run();
    expect(asked).toEqual(["c", "c"]);
  });

  it("answers AI-review consents from the profile", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const label =
      "To support an efficient recruitment process, LexCorp may use artificial intelligence (AI) tools to assess how your " +
      "candidate information aligns with the role requirements. These tools do not make decisions about a " +
      "candidate’s status. By selecting “Yes,” you consent to the use of AI tools to evaluate your candidate information.";
    const fields = [
      field("a", { label, kind: "radio_group", options: ["Yes", "No"] }),
      field("b", { label: "I consent to AI tools reviewing my application.", kind: "checkbox" }),
      field("c", {
        label: "Have you used AI tools to screen candidates?",
        kind: "radio_group",
        options: ["Yes", "No"],
      }),
    ];
    const run = () =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );
    profile.background.consentToAiReview = "yes";
    expect((await run()).decisions.map((d) => d.intendedAnswer ?? d.checked ?? d.action)).toEqual([
      "Yes",
      true,
      "flag",
    ]);
    profile.background.consentToAiReview = "no";
    expect((await run()).decisions.map((d) => d.intendedAnswer ?? d.checked ?? d.action)).toEqual([
      "No",
      false,
      "flag",
    ]);
    profile.background.consentToAiReview = "";
    await run();
    // Only the candidate fact: Profile decides both consents, even unset.
    expect(asked).toEqual(["c", "c", "c"]);
  });

  it("answers required and optional communication opt-ins from Profile and flags Unset without AI", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const fields = [
      field("a", { label: "Receive job alerts for new roles?", kind: "radio_group", options: ["Opt in", "Opt out"] }),
      field("b", { label: "I agree to receive marketing communications.", kind: "checkbox" }),
      // Required: Profile still wins.
      field("c", { label: "I agree to receive marketing communications.", kind: "checkbox", required: true }),
      field("d", {
        label: "Do you have experience in marketing communications?",
        kind: "radio_group",
        options: ["Yes", "No"],
      }),
    ];
    const run = () =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );
    profile.background.consentToJobOpportunities = "yes";
    profile.background.consentToMarketing = "no";
    expect((await run()).decisions.slice(0, 2).map((d) => d.intendedAnswer ?? d.checked)).toEqual(["Opt in", false]);
    expect(asked).toEqual(["d"]);
    expect((await run()).decisions[2]).toMatchObject({ action: "fill", checked: false });
    profile.background.consentToJobOpportunities = "no";
    profile.background.consentToMarketing = "yes";
    expect((await run()).decisions.slice(0, 2).map((d) => d.intendedAnswer ?? d.checked)).toEqual(["Opt out", true]);
    asked.length = 0;
    profile.background.consentToJobOpportunities = "";
    profile.background.consentToMarketing = "";
    const unset = await run();
    expect(unset.decisions.slice(0, 3).every((d) => d.action === "flag")).toBe(true);
    expect(asked).toEqual(["d"]);
  });

  it("keeps ordinary experience brackets but meets explicit screening minimums", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.experienceRoundUp = "any";
    profile.experience = [
      {
        title: "",
        company: "",
        location: "",
        employmentType: "",
        startDate: "2025-02",
        endDate: "2025-09",
        current: false,
        reasonForLeaving: "",
        description: "",
      },
      {
        title: "",
        company: "",
        location: "",
        employmentType: "",
        startDate: "2022-05",
        endDate: "2022-07",
        current: false,
        reasonForLeaving: "",
        description: "",
      },
    ];
    const label = "How Many Years of work experience do you have in your chosen engineering field";
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label, kind: "select", options: ["Less than 2", "2,4", "4,6", "12+"] }),
          field("b", { label, kind: "select", options: ["None", "1-2 years", "3-5 years"] }),
          field("c", { label, kind: "select", options: ["0-0.5", "0.5-1", "1-3"] }),
          field("d", {
            label: "Do you have at least one year of experience as a software engineer?",
            kind: "select",
            options: ["Yes", "No"],
          }),
          field("e", {
            label: "Do you have 4.5+ years of experience as a backend engineer?",
            kind: "radio_group",
            options: ["Yes", "No"],
          }),
          field("f", { label: "Do you have at least 6 months of experience?", kind: "select", options: ["Yes", "No"] }),
          field("g", { label, kind: "radio_group", options: ["1-2 years", "3-5 years", "6-8 years", "8+"] }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    // Ordinary brackets still use 11 months; explicit minimums pass without a dedicated contrary profile value.
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual([
      "Less than 2",
      "flag",
      "flag",
      "Yes",
      "Yes",
      "Yes",
      "1-2 years",
    ]);
    expect(asked).toEqual(["b", "c"]);
  });

  it("matches the graduation date to an option by year and month or season", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.education = [
      { ...profile.education[0], school: "MIT", expectedGraduation: "2028-04", major: "Computer Science" },
    ];
    profile.highSchool.graduationYear = "2023";
    const label = "What is your anticipated graduation month and year?";
    const ask = (options: string[]) => field(options.join(), { label, kind: "select", options });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          ask(["December 2027", "Spring/Summer 2028", "Other"]),
          ask(["April 2028", "Dec 2028"]),
          ask(["2027", "2028", "2029+"]),
          ask(["Fall 2028", "Winter 2028"]),
          ask(["Fall (September-December)", "Spring (January-June)", "Summer (July-August)"]),
          ask(["Fall", "Spring", "Summer"]),
          field("hs", {
            label: "Please confirm the month and year of your high school graduation",
            kind: "select",
            options: ["Spring/Summer 2024", "Spring/Summer 2023", "Earlier than the above options"],
          }),
          field("ms", {
            label: "If considering a master's degree, when is your potential master's graduation date?",
            kind: "select",
            options: ["Spring/Summer 2028", "Spring/Summer 2029"],
          }),
          field("d", { label: "Expected Graduation Date", kind: "date" }),
          field("t", { label: "When do you expect to graduate?", kind: "text" }),
          field("y", { label: "Graduation year", kind: "text" }),
          field("gy", { label: "Graduation Date Year", kind: "text", maxLength: 4, section: "Education 1" }),
          field("c", { label: "When do you expect to complete your degree program?", kind: "date" }),
          field("w", { label: "Why did you choose to graduate early?", kind: "textarea" }),
          field("m", {
            label:
              "For your anticipated degree, please indicate your major AND your anticipated graduation date (month/year)",
            kind: "text",
          }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action)).toEqual([
      "Spring/Summer 2028",
      "April 2028",
      "2028",
      "flag",
      "Spring (January-June)",
      "Spring",
      "Spring/Summer 2023",
      "flag",
      "April 2028",
      "April 2028",
      "2028",
      "2028",
      "April 2028",
      "flag",
      "Computer Science, April 2028",
    ]);
  });

  it("leaves internships out of years of experience when the question excludes them", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const job = (title: string, startDate: string, endDate: string) => ({
      ...emptyProfile().experience[0],
      title,
      startDate,
      endDate,
    });
    profile.experience = [job("Software Engineer Intern", "2025-01", "2026-08")];
    const options = ["Less than 1 Year", "Between 1 and 2 Years", "Between 3 and 5 Years"];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("x", { label: "Years of experience (excluding internships)", kind: "select", options }),
          field("t", { label: "How many years of experience do you have?", kind: "select", options }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual(["Less than 1 Year", "flag"]);
  });

  it("answers yes/no graduation-timing questions from the graduation month", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const [y, m] = todayIso().split("-").map(Number);
    const grad = new Date(Date.UTC(y, m - 1 + 18)); // 18 months away
    const gy = grad.getUTCFullYear();
    const profile = emptyProfile();
    profile.education = [
      {
        ...profile.education[0],
        school: "MIT",
        expectedGraduation: `${gy}-${String(grad.getUTCMonth() + 1).padStart(2, "0")}`,
      },
    ];
    const yn = (id: string, label: string) => field(id, { label, kind: "radio_group", options: ["Yes", "No"] });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          yn("a", "Are you a graduating Senior in the next 6-12 months or recently graduated?"),
          yn("b", "Will you graduate within the next 2 years?"),
          yn("c", `Are you graduating in ${gy}?`),
          yn("d", `Will you have graduated by June ${gy - 1}?`),
          yn("e", "Have you graduated?"),
          // An education entry's own question (iCIMS), answered from that entry.
          { ...yn("f", "Did You Graduate?"), section: "Education (1)" },
          { ...yn("g", "Did You Graduate?"), section: "Education 1" },
          yn("h", "Did You Graduate?"),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual([
      "No",
      "Yes",
      "Yes",
      "No",
      "flag",
      "No",
      "No",
      "flag",
    ]);
  });

  it("picks the company's site for how they heard when the profile says company website", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.referral.howDidYouHearDefault = "Company website";
    const ask = (options: string[], required = true) =>
      field(options.join(), { label: "How did you hear about Character AI?", kind: "radio_group", options, required });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          ask(["Linkedin", "Indeed", "Referral", "Character Careers Page", "Other"]),
          ask(["Job board website", "Company blog", "Other website", "Riot Games Website"]),
          ask(["LinkedIn", "Company Website"]),
          ask(["Social (e.g. Twitter, LinkedIn)", "External Job Board", "Employee Referral"]),
          ask(["Campus", "Career Platform (LinkedIn, Glassdoor, BuiltIn, etc.)", "Bubba Gump Blog", "Other"]),
          ask(["Supabase platform / Newsletter", "Supabase Employee Referral", "Other online job boards"]),
          ask(["Linkedin", "Other online job boards"], false),
        ],
        profile,
        documents: [],
        job: { url: "", title: "", company: "Supabase", jobTitle: "", text: "", capturedAt: 0 },
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual([
      "Character Careers Page",
      "Riot Games Website",
      "Company Website",
      "External Job Board",
      "Other",
      "Supabase platform / Newsletter",
      "skip",
    ]);
  });

  it("searches a custom list's categories for the job board the profile heard from", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.referral.howDidYouHearDefault = "LinkedIn";
    const options = ["Company Website", "Job Board", "University Co-op / Career Office", "Referral"];
    const ask = (kind: FieldDescriptor["kind"]) =>
      field(kind, { label: "How Did You Hear About Us?", kind, options, required: true });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: [ask("dropdown"), ask("select")], profile, documents: [], job: null },
    );
    expect(r.decisions[0]).toMatchObject({ action: "fill", intendedAnswer: "LinkedIn", searchQuery: "LinkedIn" });
    expect(r.decisions[0].optionIndexes).toBeUndefined();
    // A native select has no hidden levels: the plain category, unflagged.
    expect(r.decisions[1]).toMatchObject({ action: "fill", intendedAnswer: "Job Board" });
    // "Other" beside its own box says the source itself (Vault-Tec); alone, a plain option as before.
    const vaulttec = { ...ask("select"), options: ["Career Fair", "Coop Office", "Employee Reference", "Other"] };
    const answers = async (fields: FieldDescriptor[]) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          { fields, profile, documents: [], job: null },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    expect(await answers([vaulttec, field("o", { label: "Other" })])).toEqual(["Other", "LinkedIn"]);
    expect(await answers([vaulttec, field("o", { label: "City" })])).toEqual(["Coop Office", "flag"]);
    // Asked as a question of its own: blank beside a named source, unless it must be answered (Roxxon).
    const asked = 'If you selected "Other," please specify how you heard about us';
    const listed = { ...ask("select"), options: ["LinkedIn", "Career Fair", "Other"] };
    expect(await answers([listed, field("o", { label: asked })])).toEqual(["LinkedIn", "skip"]);
    expect(await answers([listed, field("o", { label: asked, required: true })])).toEqual(["LinkedIn", "LinkedIn"]);
    expect(await answers([vaulttec, field("o", { label: asked })])).toEqual(["Coop Office", "skip"]);
    // No plain source at all (Prestige Worldwide): never a membership or an acquaintance the candidate doesn't have.
    const claims = [
      "Agency: Staffing Firm",
      "Association: Diversity Association",
      "Diversity: Networking Event",
      "Networking: I know someone at this company",
      "Networking: Professional Group",
      "Rehire: I am a former employee",
    ];
    const prestigeworldwide = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: [{ ...ask("dropdown"), options: claims }], profile, documents: [], job: null },
    );
    expect(prestigeworldwide.decisions[0]).toMatchObject({
      action: "fill",
      intendedAnswer: "Networking: Professional Group",
    });
  });

  it("answers a yes/no referral question No when the profile names no referrer, in YOLO too", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => {
          asked.push(f.id);
          return { fieldId: f.id, action: "fill", intendedAnswer: "Yes", optionIndexes: [0], confidence: "high" };
        });
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const yn = ["Yes", "No"];
    const ask = (id: string, label: string, options = yn, kind: FieldDescriptor["kind"] = "radio_group") =>
      field(id, { label, kind, options, required: true });
    const fields = [
      ask("a", "Were you referred by a current employee?"),
      ask("b", "Have you been referred to this position?", ["Yes", "No, I applied directly"], "select"),
      ask("c", "Did an employee refer you?", yn, "dropdown"),
      ask("d", "Is this an employee referral?"),
      ask("e", "Did you hear about this role from one of our employees?"),
      ask("f", "Referral"),
      // Not asking whether they were referred, or not plain yes/no.
      ask("g", "Have you previously applied or been referred?"),
      ask("h", "Would you like to learn about our employee referral program?"),
      ask("i", "May we refer you to other open positions?"),
      ask("j", "Were you referred?", ["Yes", "No", "No, but I know someone here"]),
      ask("k", "Were you referred by a current employee?", ["Employee", "Job board"]),
      ask("l", "If you were referred, did the referrer work with you?"),
      // A box to leave blank unless referred.
      field("m", {
        label:
          "Were you referred by a Hyperion Arms employee? If yes, please provide their name below. Leave blank if not applicable",
      }),
    ];
    const run = async (referrer: string, yolo = false) => {
      const profile = emptyProfile();
      profile.referral.referrerName = referrer;
      asked.length = 0;
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null, yolo },
      );
      return Object.fromEntries(r.decisions.map((d) => [d.fieldId, d.intendedAnswer ?? d.action]));
    };
    const no = { a: "No", b: "No, I applied directly", c: "No", d: "No", e: "No", f: "No", m: "skip" };
    expect(await run("")).toMatchObject(no);
    expect(asked).toEqual(["g", "h", "i", "j", "k", "l"]);
    expect(await run("", true)).toMatchObject(no);
    // A named referrer: the model decides, as before.
    await run("Jane Doe");
    expect(asked).toEqual(fields.map((f) => f.id));
  });

  it("leaves an optional yes/no 'from an employee?' blank for a company-website source, as before", async () => {
    const gemini = { call: async () => ({}) } as unknown as Gemini;
    const profile = emptyProfile();
    profile.referral.howDidYouHearDefault = "Company website";
    const label = "Did you hear about this role from an employee?";
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("e", { label, kind: "radio_group", options: ["Yes", "No"], required: false })],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions[0].action).toBe("skip");
  });

  it("picks a common plain option for how they heard when none is the profile's", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => {
          asked.push(f.id);
          return { fieldId: f.id, action: "flag", confidence: "low" };
        });
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ask = (id: string, options: string[], label = "How did you hear about us?") =>
      field(id, { label, kind: "radio_group", options, required: true });
    const fields = [
      ask("site", ["Employee referral", "Company website", "Online job board", "Other"]),
      ask("named", ["Friend", "LinkedIn Jobs", "Indeed"]),
      ask("board", ["Career fair", "Social media", "Indeed", "Job board"]),
      ask("plain", ["Recruiter", "Podcast", "Other (please specify)"]),
      ask("odd", ["Employee referral", "Career fair", "Other"]),
      ask("yesno", ["Yes", "No"], "Did you hear about this role from an employee?"),
      // Nova Scotia's: "Internal" says they work there.
      ask("internal", ["Internal Career Site", "Newspaper", "External Career Site"]),
    ];
    const run = (heard: string) => {
      const profile = emptyProfile();
      profile.referral.howDidYouHearDefault = heard;
      asked.length = 0;
      return mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );
    };
    const answers = async (heard: string) => (await run(heard)).decisions.map((d) => d.intendedAnswer ?? d.action);
    // The yes/no one is a referral question: "No" with no referrer (see referredDecision).
    expect(await answers("LinkedIn")).toEqual([
      "Online job board",
      "LinkedIn Jobs",
      "Job board",
      "Podcast",
      "flag",
      "No",
      "External Career Site",
    ]);
    expect(asked).toEqual(["odd"]);
    expect((await answers("")).slice(0, 6)).toEqual([
      "Company website",
      "LinkedIn Jobs",
      "Job board",
      "Podcast",
      "flag",
      "No",
    ]);
  });

  it("answers in-office questions from the profile's work arrangement and relocation", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.willingToRelocate = "yes";
    profile.preferences.workArrangement = ["hybrid", "remote"];
    const yn = (label: string, options = ["Yes", "No"]) => field(label, { label, kind: "radio_group", options });
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              yn("Are you able to work from our office Monday, Tuesday, and Thursday?"),
              yn("Are you open to working 5 days a week onsite in San Francisco?"),
              yn("Please confirm you live near our New York office and understand the in-office expectation."),
              yn("Are you willing to come into our SF office 3 days per week?", [
                "Yes",
                "Yes but I would relocate",
                "No",
              ]),
              yn("Do you have availability for on-site work at the Campinas office every day?", [
                "Yes, I live in Campinas",
                "No",
              ]),
              yn("Are you able to work within the NY office (located at 441 9th Avenue) on Tuesdays?"),
              yn("Are you currently located near our office and able to come in?"),
              yn("Are you local to Kitchener and willing to work onsite?"),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask()).toEqual(["Yes", "flag", "flag", "flag", "flag", "Yes", "flag", "flag"]);
    profile.preferences.workArrangement = ["onsite"];
    expect((await ask())[1]).toBe("Yes");
    profile.preferences.willingToRelocate = "no";
    expect(await ask()).toEqual(["flag", "flag", "flag", "flag", "flag", "flag", "flag", "flag"]);
  });

  it("answers relocation to another country from the relocation preference", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    profile.preferences.willingToRelocate = "yes";
    profile.preferences.relocationNotes = "Anywhere";
    const three = [
      "Yes, I live in the UK.",
      "No, but I am willing to relocate.",
      "No, and I am not willing to relocate.",
    ];
    const sel = (label: string, options = ["Yes", "No"]) => field(label, { label, kind: "select", options });
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              sel("Are you located in or willing to relocate to the United Kingdom?", three),
              sel("Are you willing to relocate to London?"),
              sel("Are you willing to relocate to Toronto?"),
              sel("Are you willing to relocate?"),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask()).toEqual(["No, but I am willing to relocate.", "Yes", "flag", "flag"]);
    profile.preferences.willingToRelocate = "no";
    expect(await ask()).toEqual(["No, and I am not willing to relocate.", "No", "flag", "flag"]);
    profile.preferences.relocationNotes = "Only within BC";
    expect(await ask()).toEqual(["flag", "flag", "flag", "flag"]);
  });

  it("leaves living somewhere without relocating, and time as a site's user, to the AI", () => {
    const profile = emptyProfile();
    profile.personal.address = { ...profile.personal.address, city: "Vancouver", region: "BC", country: "Canada" };
    profile.preferences.willingToRelocate = "yes";
    profile.preferences.relocationNotes = "Anywhere";
    const ask = (label: string, options = ["Yes", "No"]) => {
      const f = { id: "f", label, kind: "select" as const, required: true, options, optionsKnown: true };
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("f")?.intendedAnswer;
    };
    expect(
      ask("Will you be residing in the Netherlands for the whole internship, without the need for relocation?"),
    ).toBe(undefined);
    expect(ask("Are you willing to relocate to the Netherlands?")).toBe("Yes");
    const years = ["Less than 6 months", "6 months - 1 year", "1-2 years"];
    expect(ask("How many years have you been active on the platform?", years)).toBeUndefined();
  });

  it("never claims a right to work the profile denies, whatever the option opens with", () => {
    const options = [
      "No, I can work for any employer in the offer location without sponsorship",
      "Yes, I require sponsorship for work authorization in the offer location",
    ];
    const ask = (country: string, label: string, opts = options) => {
      const profile = emptyProfile();
      profile.workAuthorization.entries = [
        WorkAuthEntrySchema.parse({
          country: "Canada",
          authorized: "yes",
          status: "Citizen",
          requiresSponsorshipNow: "no",
          requiresSponsorshipFuture: "no",
        }),
      ];
      const f = { id: "f", label, kind: "select" as const, required: true, options: opts, optionsKnown: true };
      const job = {
        company: "",
        jobTitle: "",
        location: country,
        text: "",
        url: "",
        header: "",
      } as unknown as JobContext;
      return localDecisions({ fields: [f], profile, documents: [], job }).get("f")?.intendedAnswer;
    };
    const authorized = "Are you currently authorized to work for any employer in the country outlined for this role?";
    expect(ask("Mexico City, Mexico", authorized)).toBe(options[1]);
    expect(ask("Toronto, Canada", authorized)).toBe(options[0]);
    const sponsor = "Will you now or in the future require sponsorship to work in the country outlined for this role?";
    expect(ask("Mexico City, Mexico", sponsor)).toBe(options[1]);
    expect(ask("Toronto, Canada", sponsor)).toBe(options[0]);
    const plain = ["Yes, I am authorized to work there", "No, I am not authorized to work there"];
    expect(ask("Mexico City, Mexico", authorized, plain)).toBe(plain[1]);
    expect(ask("Toronto, Canada", authorized, plain)).toBe(plain[0]);
  });

  it("answers relocating to a hub in another province of the candidate's country", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address = { ...profile.personal.address, country: "Canada", region: "British Columbia" };
    profile.preferences.willingToRelocate = "yes";
    const label =
      "This position is required to work out of a Munson Office in Toronto, if you do not reside within the country and within commutable proximity to the office, are you open to relocating?";
    const options = [
      "I am willing to relocate before starting employment.",
      "I am not willing to relocate before starting employment.",
      "I already reside within commutable distance to Toronto and am able to work at an On-site Office.",
    ];
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          { fields: [field(label, { label, kind: "select", options })], profile, documents: [], job: null },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    expect(await ask()).toBe(options[0]);
    profile.personal.address.region = "Ontario";
    expect(await ask()).toBe("flag");
  });

  it("answers the time zone from a Canadian or US address", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.region = "British Columbia";
    profile.personal.address.country = "Canada";
    const zones = ["Central European Time (CET)", "Eastern Time (ET)", "Central Time (CT)", "Pacific Time (PT)"];
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("a", { label: "What time zone are you based in?", kind: "dropdown", options: zones }),
              field("b", { label: "Which time zone do you work in?", kind: "text" }),
              field("c", { label: "What country and time zone are you based in?", kind: "text" }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    expect(await ask()).toEqual(["Pacific Time (PT)", "Pacific Time", "Canada, Pacific Time"]);
    profile.personal.address.region = "Saskatchewan";
    expect(await ask()).toEqual(["Central Time (CT)", "Central Time", "Canada, Central Time"]);
    profile.personal.address.region = "Bavaria";
    expect(await ask()).toEqual(["flag", "flag", "flag"]);
  });

  it("answers the highest education obtained as high school while no degree is finished", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.highSchool.graduationYear = "2023";
    profile.education = [
      { ...emptyProfile().education[0], school: "MIT", endDate: "2099-05", currentlyEnrolled: "yes" },
    ];
    const levels = ["High School Diploma/GED", "Associate’s Degree", "Bachelor’s Degree", "Master’s Degree"];
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("a", {
                label: "What is the highest level of education you have obtained?",
                kind: "select",
                options: levels,
              }),
              field("b", { label: "Highest level of education", kind: "select", options: levels }),
              field("c", {
                label: "What is the highest level of education you have completed or are pursuing?",
                kind: "select",
                options: levels,
              }),
              field("d", { label: "What is the highest level of education you have completed?", kind: "typeahead" }),
              field("e", { label: "Highest Degree Achieved", kind: "typeahead", section: "Education" }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask()).toEqual(["High School Diploma/GED", "flag", "flag", "High School", "flag"]);
    profile.education[0] = { ...profile.education[0], endDate: "2020-05", currentlyEnrolled: "no" };
    expect(await ask()).toEqual(["flag", "flag", "flag", "flag", "flag"]);
    // A list with "Some College", for a student partway through (Contoso's BambooHR); not before they start.
    const bamboo = ["GED or Equivalent", "High School", "Some College", "College - Bachelor of Science"];
    const some = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("a", { label: "Highest Education Obtained", kind: "dropdown", options: bamboo })],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    profile.education[0] = { ...profile.education[0], endDate: "2099-05", currentlyEnrolled: "yes" };
    expect(await some()).toEqual(["Some College"]);
    profile.education[0] = { ...profile.education[0], startDate: "2099-01", currentlyEnrolled: "no" };
    expect(await some()).toEqual(["flag"]);
  });

  it("answers a job entry's Current Employer from that entry", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.experience = [
      { ...emptyProfile().experience[0], company: "Acme Labs", endDate: "2026-08", current: false },
      { ...emptyProfile().experience[0], company: "Acme", startDate: "2026-09", current: true },
    ];
    const fields = [
      field("a", {
        label: "Current Employer",
        kind: "select",
        options: ["Yes", "No"],
        section: "Previous Employment 1",
      }),
      field("b", { label: "Current Employer", kind: "typeahead", section: "Previous Employment 2" }),
      field("c", { label: "I currently work here", kind: "checkbox", section: "Work Experience 2" }),
      // Not an entry's: the profile step's own "Current Employer" box (a company name).
      field("d", { label: "Current Employer", kind: "text" }),
    ];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile, documents: [], job: null },
    );
    const got = r.decisions.map((d) => d.intendedAnswer ?? d.checked ?? d.text ?? d.action);
    expect(got.slice(0, 3)).toEqual(["No", "Yes", true]);
    expect(["Yes", "No"]).not.toContain(got[3]);
  });

  it("answers a native language row's Years of Experience as Native", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.skills.languages = [
      { language: "English", proficiency: "Native" },
      { language: "French", proficiency: "Basic" },
    ];
    const years = ["Native", "1 year", "3 years", "5+ years"];
    const fields = [
      field("a", { label: "Years of Experience", kind: "dropdown", options: years, section: "1. Language Skills" }),
      field("b", { label: "Years of Experience", kind: "dropdown", options: years, section: "2. Language Skills" }),
      field("c", { label: "Years of Experience", kind: "dropdown", options: years, section: "Work Experience 1" }),
    ];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile, documents: [], job: null },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.action)).toEqual(["Native", "flag", "flag"]);
  });

  it("fills language rows only with the profile's languages their list offers (Ryan's Workday)", async () => {
    let asked: FieldDescriptor[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        asked = s.payload.fields ?? asked;
        const decisions = asked.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.skills.languages = [
      { language: "English", proficiency: "Native" },
      { language: "Mandarin", proficiency: "Fluent" },
    ];
    const row = (id: string, label: string, n: number, options: string[]) =>
      field(id, { label, kind: "dropdown", options, section: `Languages ${n}`, required: true });
    const map = async (list: string[]) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [row("a", "Language*", 1, list), row("b", "Read", 1, ["Basic"]), row("c", "Language*", 2, list)],
            profile,
            documents: [],
            job: null,
            yolo: true,
          },
        )
      ).decisions;
    const [a, , c] = await map(["Select One", "Chinese", "French"]);
    expect([a.intendedAnswer, c.action, c.note]).toEqual(["Chinese", "flag", "Not among its options"]);
    expect(asked.find((f) => f.id === "b")?.hint).toContain("Mandarin");
    // Every language offered: the rows stay the AI's.
    expect((await map(["English", "Chinese"]))[0].action).toBe("flag");
  });

  it("answers a highest degree completed or not with the degree in progress", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.highSchool.graduationYear = "2023";
    profile.education = [
      {
        ...emptyProfile().education[0],
        school: "MIT",
        degree: "Bachelor of Science",
        expectedGraduation: "2099-05",
        currentlyEnrolled: "yes",
      },
    ];
    const levels = ["High School", "Associate's Degree", "Bachelor's Degree", "Master's Degree", "Doctorate"];
    const ask = async (label: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          { fields: [field("a", { label, kind: "select", options: levels })], profile, documents: [], job: null },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    // Oscorp's iCIMS got "High School" for a bachelor's student.
    expect(await ask("Highest Degree (Completed or Not Completed)")).toEqual(["Bachelor's Degree"]);
    expect(await ask("What is the highest level of education you have completed or are pursuing?")).toEqual([
      "Bachelor's Degree",
    ]);
    expect(await ask("What is the highest level of education you have obtained?")).toEqual(["High School"]);
  });

  it("matches currently enrolled education to current-attendance checkboxes", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        return {
          data: { decisions: fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" })) },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.education = [{ ...profile.education[0], currentlyEnrolled: "yes" }];
    const fields = [
      field("attend", { label: "I currently attend", kind: "checkbox" }),
      field("student", { label: "I am a current student", kind: "checkbox" }),
      field("enrolled", {
        label: "Are you currently enrolled in school?",
        kind: "radio_group",
        options: ["Yes", "No"],
      }),
    ];
    const run = () =>
      mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );

    expect((await run()).decisions.map((d) => d.intendedAnswer ?? d.checked)).toEqual([true, true, "Yes"]);
    profile.education[0].currentlyEnrolled = "no";
    expect((await run()).decisions.map((d) => d.intendedAnswer ?? d.checked)).toEqual([false, false, "No"]);
    expect(asked).toEqual([]);
    // In an exchange program or on a student visa is not "enrolled": the profile doesn't say (Amazon).
    const other = [
      "Are you currently a part of a study abroad or student exchange program with your current university?",
      "Are you currently on a student visa?",
    ].map((label, i) => field(`o${i}`, { label, kind: "dropdown", options: ["Yes", "No"] }));
    const others = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: other,
        profile: { ...profile, education: [{ ...profile.education[0], currentlyEnrolled: "yes" }] },
        documents: [],
        job: null,
      },
    );
    expect(others.decisions.map((d) => d.action)).toEqual(["flag", "flag"]);
    asked.length = 0;
    // Asked about graduate programs only: a bachelor's student is not in one (Entertainment 720).
    profile.education[0] = { ...profile.education[0], currentlyEnrolled: "yes", degree: "Bachelor of Science" };
    fields.splice(0, 3, {
      ...field("grad", {
        label:
          "Are you currently enrolled in a PhD or master's program, or have you graduated from a PhD or master's program within the past 12 months?",
        kind: "dropdown",
      }),
      options: [
        "No, I have not attended graduate school",
        "Yes, I have graduated with an MS or PhD",
        "Yes, I'm currently enrolled in an MS or PhD program",
      ],
    });
    expect((await run()).decisions.map((d) => d.intendedAnswer)).toEqual(["No, I have not attended graduate school"]);
    profile.education[0].degree = "Master of Science";
    expect((await run()).decisions.map((d) => d.action)).toEqual(["flag"]);
    // The degree level alone marks a graduate program when the degree name doesn't say it.
    profile.education[0] = { ...profile.education[0], degree: "Computer Science", degreeLevel: "doctorate" };
    expect((await run()).decisions.map((d) => d.action)).toEqual(["flag"]);
  });

  it("answers degree status from the education entry's dates and enrollment", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        return {
          data: { decisions: fields.map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" })) },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const y = new Date().getFullYear();
    const profile = emptyProfile();
    const school = { ...profile.education[0], startDate: `${y - 2}-09`, expectedGraduation: `${y + 2}-05` };
    const fields = [
      field("a", { label: "Degree Status", kind: "radio_group", options: ["Completed", "uncompleted", "In-Progress"] }),
      field("b", {
        label: "What is the status of your degree?",
        kind: "dropdown",
        options: ["Graduated", "Did not complete", "Currently enrolled", "Not yet started"],
      }),
      {
        ...field("c", {
          label: "Status",
          kind: "dropdown",
          options: ["Complete", "Expected to complete", "Incomplete"],
        }),
        section: "Education 1",
      },
      // Not completion options, a named degree, or a bare "Status" outside an education entry: the model decides.
      field("d", { label: "Education status", kind: "dropdown", options: ["Full-time", "Part-time"] }),
      field("e", { label: "Master's degree status", kind: "dropdown", options: ["Completed", "In progress"] }),
      field("f", { label: "Status", kind: "dropdown", options: ["Completed", "In progress"] }),
    ];
    const run = async () => {
      asked.length = 0;
      const { decisions } = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields, profile, documents: [], job: null },
      );
      return decisions.map((d) => (d.action === "fill" ? d.intendedAnswer : d.action));
    };

    profile.education = [{ ...school, currentlyEnrolled: "yes" }];
    expect(await run()).toEqual(["In-Progress", "Currently enrolled", "Expected to complete", "flag", "flag", "flag"]);
    expect(asked).toEqual(["d", "e", "f"]);
    // Not enrolled, but graduating later: still in progress.
    profile.education = [{ ...school, currentlyEnrolled: "" }];
    expect((await run()).slice(0, 3)).toEqual(["In-Progress", "Currently enrolled", "Expected to complete"]);
    // Finished.
    profile.education = [{ ...school, endDate: `${y - 1}-04`, currentlyEnrolled: "no" }];
    expect((await run()).slice(0, 3)).toEqual(["Completed", "Graduated", "Complete"]);
    // Starts later (admitted, not begun), or a past end while still enrolled: the model decides.
    profile.education = [{ ...school, startDate: `${y + 1}-09`, currentlyEnrolled: "yes" }];
    expect((await run()).slice(0, 3)).toEqual(["flag", "flag", "flag"]);
    profile.education = [{ ...school, endDate: `${y - 1}-04`, currentlyEnrolled: "yes" }];
    expect((await run()).slice(0, 3)).toEqual(["flag", "flag", "flag"]);
    // Schools that disagree leave an unnumbered question to the model; a numbered entry answers from its own.
    profile.education = [
      { ...school, currentlyEnrolled: "yes" },
      { ...school, endDate: `${y - 1}-04`, currentlyEnrolled: "no" },
    ];
    expect((await run()).slice(0, 3)).toEqual(["flag", "flag", "Expected to complete"]);
  });

  it("answers remote-work basics and English fluency", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const yn = (id: string, label: string) => field(id, { label, kind: "radio_group", options: ["Yes", "No"] });
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              yn("a", "Do you have consistent internet access?"),
              yn("b", "Do you have consistent access to power/electricity?"),
              yn("c", "Are you fluent and able to conduct business in the English Language (both spoken and written)?"),
              yn("d", "Do you have experience with Kubernetes?"),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask()).toEqual(["Yes", "Yes", "flag", "flag"]);
    // An English résumé doesn't say it.
    profile.resumeText = "Built the app and the API with tests for the team of five. ".repeat(5);
    expect((await ask())[2]).toBe("flag");
    profile.skills.languages = [{ language: "English", proficiency: "Fluent" }];
    expect((await ask())[2]).toBe("Yes");
    profile.skills.languages = [{ language: "English", proficiency: "Basic" }];
    expect((await ask())[2]).toBe("flag");
  });

  it("ticks the profile's languages, once English is among them", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.skills.languages = [{ language: "Mandarin", proficiency: "Native" }];
    profile.resumeText = "Built the app and the API with tests for the team of five. ".repeat(5);
    const options = ["English (ENG)", "Spanish (SPA)", "Cantonese (CANT)", "Mandarin (MAN)", "Other"];
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("a", { label: "Language Skill(s) (Check all that apply)", kind: "checkbox_group", options }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask()).toEqual(["flag"]);
    const english = { language: "English", proficiency: "Native" };
    profile.skills.languages.push(english);
    expect(await ask()).toEqual(["Mandarin (MAN), English (ENG)"]);
    profile.skills.languages = [{ language: "Chinese", proficiency: "Native" }, english];
    expect(await ask()).toEqual(["flag"]);
  });

  it("gives the Profile's prior internships, work terms and name pronunciation", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "fill", text: "x" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    Object.assign(profile.personal, { firstName: "Augusta", preferredName: "Ada" });
    const ask = async () => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [
            field("a", { label: "How many prior internships have you had?" }),
            field("b", {
              label: "How many internships have you completed?",
              kind: "select",
              options: ["0", "1", "2-3", "4+"],
            }),
            field("w", {
              label: "How many previous work-term experiences have you had? [Co-op / Internships only]",
              kind: "select",
              options: ["0", "1", "2", "3", "4+"],
            }),
            field("m", { label: "How many months are you available to participate in an internship?" }),
            field("c", { label: "Name pronounciation", required: true }),
            field("d", { label: "How do you pronounce your name?" }),
            field("e", { label: "Please write out how your name is pronounced phonetically." }),
            field("p", { label: "Preferred name and pronunciation", kind: "textarea" }),
          ],
          profile,
          documents: [],
          job: null,
        },
      );
      return r.decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    };
    expect(await ask()).toEqual([...Array(7).fill("flag"), "Ada"]);
    Object.assign(profile.coop, { internshipsCompleted: "2", workTermsCompleted: "3" });
    profile.personal.namePronunciation = "AY-duh";
    expect(await ask()).toEqual(["2", "2-3", "3", "flag", "AY-duh", "AY-duh", "AY-duh", "Ada (AY-duh)"]);
  });

  it("ticks the cohorts inside the availability window and every relocation option for anywhere", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    Object.assign(profile.preferences, {
      earliestStartDate: "2027-01-01",
      availableUntil: "2027-08-31",
      willingToRelocate: "yes",
      relocationNotes: "Anywhere",
      preferredLocations: ["Any"],
    });
    const cohorts = [
      "Winter 2027 (TOR, 16 weeks): January 5, 2027 - April 23, 2027",
      "Summer 2027 (NY/SF, 12 weeks): May 25, 2027 – August, 13, 2027",
      "Summer 2027 (NY/SF, 12 weeks): June 22, 2027 – September 10, 2027",
    ];
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              field("a", {
                label: "Please indicate all cohort dates you would be able to work for this position.",
                kind: "checkbox_group",
                options: cohorts,
              }),
              field("b", {
                label: "Please indicate all locations that you would be interested in relocating to for this position.",
                kind: "checkbox_group",
                options: ["New York, NY", "San Francisco, CA", "None of these"],
              }),
              field("c", {
                label: "What are your preferred office location(s) to work from? Select 1-2 from below.",
                kind: "checkbox_group",
                options: ["New York, NY", "Seattle, WA", "Denver, CO"],
              }),
              field("d", { label: "Insert other preferred location(s) and/or further context on preference." }),
              field("e", {
                label: "Which of the following locations are you open to living and working in Summer 2027?",
                kind: "checkbox_group",
                options: ["New York, NY", "Austin, TX", "San Francisco, CA"],
              }),
            ],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    expect(await ask()).toEqual([
      cohorts.slice(0, 2).join(", "),
      "New York, NY, San Francisco, CA",
      "New York, NY, Seattle, WA",
      "Open to any location; willing to relocate.",
      "New York, NY, Austin, TX, San Francisco, CA",
    ]);
    profile.preferences.relocationNotes = "Only New York";
    profile.preferences.earliestStartDate = "2027-09-01";
    expect(await ask()).toEqual(["flag", "flag", "flag", "flag", "flag"]);
    // A search box, list unread (Queen Consol's Oracle: only "CAN Toronto (121 Bloor Street East)"): the posting's city.
    const office = async (location: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("f", { label: "Preferred Location", kind: "typeahead", section: "Preferred Locations" })],
            profile,
            documents: [],
            job: { company: "Queen Consol", title: "", jobTitle: "Intern", url: "", location, text: "", capturedAt: 0 },
          },
        )
      ).decisions.map((d) => (d.intendedAnswer ? `${d.intendedAnswer}|${d.searchQuery}` : d.action));
    profile.preferences.relocationNotes = "Anywhere";
    expect(await office("Toronto, ON, Canada")).toEqual(["Toronto|Toronto"]);
    // Oracle names the office with its address; its search finds nothing for the whole name.
    expect(await office("CAN Toronto (121 Bloor Street East)")).toEqual([
      "CAN Toronto (121 Bloor Street East)|CAN Toronto",
    ]);
    const listed = (
      await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [
            field("g", {
              label: "Preferred Location",
              kind: "dropdown",
              options: ["CAN Toronto (121 Bloor Street East)", "USA New York"],
            }),
          ],
          profile,
          documents: [],
          job: {
            company: "Queen Consol",
            title: "",
            jobTitle: "",
            url: "",
            location: "Toronto, ON",
            text: "",
            capturedAt: 0,
          },
        },
      )
    ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(listed).toEqual(["CAN Toronto (121 Bloor Street East)"]);
    expect(await office("")).toEqual(["flag"]);
    profile.preferences.willingToRelocate = "no";
    expect(await office("Toronto, ON, Canada")).toEqual(["flag"]);
  });

  it("picks the undergraduate GPA option on a 4.0 scale", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const outOf = ["Not applicable", "4.0 out of 4.0", "3.9 out of 4.0", "3.8 out of 4.0", "Below 3.0 out of 4.0"];
    const ranges = ["3.5 - 4.0", "3.0 - 3.49", "Below 3.0"];
    const ask = async (gpa: string, scale: string) => {
      profile.education = [{ ...profile.education[0], gpa, gpaScale: scale }];
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [
            field("a", { label: "GPA (Undergraduate)", kind: "select", options: outOf }),
            field("b", { label: "GPA (Graduate)", kind: "select", options: outOf }),
            field("c", { label: "Undergraduate GPA", kind: "select", options: ranges }),
            field("d", { label: "What is your GPA?", kind: "select", options: ["<2.0", "3.8", "3.9", "4.0", ">4.0"] }),
            field("e", { label: "Cumulative GPA (Bachelor's Degree, 5.0 scale)", kind: "number" }),
            field("f", { label: "GPA (Undergraduate)", hint: "Please convert your GPA to a 4.0 scale." }),
          ],
          profile,
          documents: [],
          job: null,
        },
      );
      return r.decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action);
    };
    expect(await ask("4.3", "4.3")).toEqual(["4.0 out of 4.0", "flag", "3.5 - 4.0", "4.0", "5", "4"]);
    expect(await ask("3.85", "4.0")).toEqual(["3.8 out of 4.0", "flag", "3.5 - 4.0", "3.8", "4.81", "3.85"]);
    expect(await ask("3.2", "4.33")).toEqual(["flag", "flag", "3.0 - 3.49", "flag", "3.7", "2.96"]);
  });

  it("gives a GPA as a percentage from its own Profile field alone", () => {
    const profile = emptyProfile();
    profile.resumeText = "2nd year B.A. Economics (GPA: 88% / 4.3)";
    const ask = (label: string, gpaPercent: string) => {
      profile.education = [{ ...profile.education[0], gpa: "4.3", gpaScale: "4.3", gpaPercent }];
      return localDecisions({ fields: [field("g", { label })], profile, documents: [], job: null }).get("g");
    };
    expect(ask("Please provide your undergraduate GPA (out of 100)", "91")?.text).toBe("91");
    expect(ask("What is your Grade Point Average (GPA) as a percentage (%)?", "91")?.text).toBe("91");
    expect(ask("Cumulative GPA (5.0 scale)", "91")?.text).toBe("5");
    // Left unset: neither the résumé's nor one worked out from the grade points.
    expect(ask("Undergraduate GPA (out of 100)", "")?.action).toBe("flag");
  });

  it("takes either country's work right for a question naming both", () => {
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    profile.workAuthorization.entries = [
      {
        country: "Canada",
        status: "Citizen",
        authorized: "yes",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
        notes: "",
      },
      {
        country: "United States",
        status: "",
        authorized: "no",
        requiresSponsorshipNow: "yes",
        requiresSponsorshipFuture: "yes",
        notes: "",
      },
    ];
    const ask = (label: string) => {
      const f = field("q", { label, kind: "radio_group", options: ["Yes", "No"] });
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("q")?.intendedAnswer;
    };
    expect(ask("Are you currently eligible to work in the United States or Canada?")).toBe("Yes");
    expect(ask("Are you authorized to work in both the United States and Canada?")).toBe("No");
    expect(ask("Will you require visa sponsorship to work in the United States or Canada?")).toBe("Yes");
  });

  it("reads a window whose year is said once", () => {
    const profile = emptyProfile();
    Object.assign(profile.preferences, { earliestStartDate: "2027-08-15", availableUntil: "2028-12-01" });
    const ask = (label: string) => {
      const f = field("q", { label, kind: "radio_group", options: ["Yes", "No"] });
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("q")?.intendedAnswer;
    };
    expect(ask("It runs from late May to early August 2027. Are you available during this timeframe?")).toBe("No");
    expect(ask("The program runs from September to December 2027. Are you available for it?")).toBe("Yes");
    expect(ask("It runs from November 1st to April 30th, 2028. Are you available for this period?")).toBe("Yes");
  });

  it("says honestly whether the candidate is local to a place", () => {
    const profile = emptyProfile();
    Object.assign(profile.personal.address, { city: "Nelson", region: "British Columbia", country: "Canada" });
    Object.assign(profile.preferences, { willingToRelocate: "yes", workArrangement: ["onsite"] });
    const ask = (label: string) => {
      const f = field("l", { label, kind: "radio_group", options: ["Yes", "No"] });
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("l")?.intendedAnswer;
    };
    expect(ask("Are you local to Kitchener and willing to work onsite?")).toBe("No");
    expect(ask("Are you local to Nelson and willing to work onsite?")).toBe("Yes");
    expect(ask("Are you local to Vancouver and able to come into the office?")).toBeUndefined();
    expect(ask("Are you local to New Jersey and able to work on-site in Glen Rock, NJ? (Required)")).toBe("No");
    expect(ask("Are you local to British Columbia?")).toBe("Yes");
  });

  it("types the home country where a list shows only the site's own default", () => {
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    const ask = (label: string, over: Partial<FieldDescriptor>) => {
      const f = field("c", { label, ...over });
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("c");
    };
    expect(ask("Country/Territory", { kind: "typeahead", options: ["United States"] })).toMatchObject({
      intendedAnswer: "Canada",
      searchQuery: "Canada",
    });
    expect(ask("Country/Region", { kind: "select", options: ["United States", "Canada"] })?.optionIndexes).toEqual([1]);
    expect(ask("Country/Region", { kind: "select", options: ["United States"] })).toBeUndefined();
    expect(ask("Country/Territory code", { kind: "typeahead", options: ["+1"] })).toBeUndefined();
  });

  it("isn't a student of another school the question names", () => {
    const profile = emptyProfile();
    const ask = (label: string, school = "Massachusetts Institute of Technology") => {
      profile.education = [{ ...profile.education[0], school, currentlyEnrolled: "yes" }];
      const f = field("s", { label, kind: "radio_group", options: ["Yes", "No"] });
      return localDecisions({ fields: [f], profile, documents: [], job: null }).get("s")?.intendedAnswer;
    };
    const waterloo = "Are you currently enrolled at the University of Waterloo and eligible for its co-op work term?";
    expect(ask(waterloo)).toBe("No");
    expect(ask(waterloo, "University of Waterloo")).toBe("Yes");
    expect(ask("Are you currently enrolled at the Massachusetts Institute of Technology?")).toBe("Yes");
    expect(ask("Are you currently enrolled at the University of Toronto?", "UT")).toBe("Yes");
    expect(ask("Are you currently enrolled at the University of Waterloo or another Canadian university?")).toBe("Yes");
    expect(ask("Are you currently enrolled in a University Co-op program?")).toBe("Yes");
    // Named the other way round, it could be the candidate's under a former name: left to the model, never "Yes".
    const northeastern = "Are you currently enrolled at Northeastern University?";
    expect(ask(northeastern)).toBeUndefined();
    expect(ask(northeastern, "Northeastern University")).toBe("Yes");
    expect(ask("Are you currently enrolled at Dalhousie University or NSCC?")).toBeUndefined();
    expect(ask("Are you currently a Dalhousie University student?")).toBeUndefined();
    expect(ask("Are you currently enrolled at a Canadian University or College?")).toBe("Yes");
    expect(ask("Are You Currently Enrolled In An Accredited University?")).toBe("Yes");
  });

  it("checks a picked year or month against the profile date the model cites", async () => {
    const picks: Record<string, [number, string]> = {
      y1: [2, "education.0.endDate"],
      y2: [0, "profile.education[0].startDate"],
      y3: [1, "education.0.endDate"],
      m1: [0, "education.0.endDate"],
      m2: [1, "preferences.earliestStartDate"],
    };
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          optionIndexes: [picks[f.id][0]],
          confidence: "high",
          sources: [picks[f.id][1]],
        }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.education = [{ ...profile.education[0], school: "MIT", startDate: "2023-09", endDate: "2028-04" }];
    profile.preferences.earliestStartDate = "2027-01-01";
    const sel = (id: string, options: string[]) => field(id, { label: "", kind: "select", options });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          sel("y1", ["2027", "2026", "2025", "2024"]),
          sel("y2", ["2024", "2023", "2022"]),
          sel("y3", ["2029", "2028", "2027"]),
          sel("m1", ["January", "April"]),
          sel("m2", ["June", "April", "May"]),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => (d.action === "flag" ? d.note : d.intendedAnswer))).toEqual([
      "No option for 2028",
      "2023",
      undefined,
      "April",
      "April",
    ]);
  });

  it("picks the age bracket from the date of birth", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const [y, m, d] = todayIso().split("-");
    const options = ["17 or younger", "18-20", "21-29", "30-39", "60 or older", "Prefer not to say"];
    const ask = async (dob: string) => {
      profile.personal.dateOfBirth = dob;
      const f = field("a", { label: "What is your age range?", kind: "radio_group", options });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask(`${Number(y) - 21}-${m}-${d}`)).toBe("21-29"); // 21 today
    expect(await ask(`${Number(y) - 21}-12-31`)).toBe(m === "12" && d === "31" ? "21-29" : "18-20");
    expect(await ask(`${Number(y) - 70}-01-01`)).toBe("60 or older");
    expect(await ask("")).toBe("flag");
  });

  it("picks a bare 'Country' option from the profile, past a dial code (Greenhouse phone)", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    const options = ["United States +1", "Cambodia +855", "Canada +1", "Cape Verde +238"];
    const ask = async (label: string) => {
      const f = field("a", { label, kind: "dropdown", options });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask("Country")).toBe("Canada +1");
    expect(await ask("Country of citizenship")).toBe("flag");
  });

  it("fills résumé-section dates and locations from the section's entry", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "skip", confidence: "high" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const job = {
      title: "",
      company: "A",
      location: "",
      employmentType: "",
      description: "",
      current: false,
      reasonForLeaving: "",
    };
    profile.experience = [
      { ...job, startDate: "2025-02", endDate: "2025-09" },
      { ...job, startDate: "2022-05", endDate: "2022-07", location: "Nelson, BC" },
    ];
    profile.education = [{ ...emptyProfile().education[0], startDate: "2023-09", expectedGraduation: "2028-04" }];
    profile.personal.address.country = "Canada";
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September"];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label: "Start date month", section: "Employment", kind: "dropdown", options: months }),
          field("b", { label: "End date year", section: "Employment" }),
          field("c", { label: "Start date month", section: "Work Experience 2", kind: "dropdown", options: months }),
          field("d", { label: "End date month", section: "Education", kind: "dropdown", options: months }),
          field("e", { label: "Start date month", section: "Employment" }),
          field("f", { label: "Start Date", section: "Work Experience 1", kind: "date" }),
          field("g", { label: "To", section: "Previous Employment 2", kind: "text" }),
          field("h", { label: "End Date", section: "Education", kind: "month" }),
          field("i", { label: "Start Date", section: "Employment", kind: "dropdown", options: months }),
          // Aperture' Workday entry "Location" got the home address.
          field("j", { label: "Location", section: "Work Experience 2" }),
          field("k", { label: "Location", section: "Work Experience 1" }),
          field("l", { label: "Country", section: "Employment", kind: "dropdown", options: ["Canada", "Mexico"] }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.intendedAnswer ?? d.text ?? d.action)).toEqual([
      "February",
      "2025",
      "May",
      "April",
      "skip",
      "February 2025",
      "July 2022",
      "April 2028",
      "skip",
      "Nelson, BC",
      "skip",
      "skip",
    ]);
  });

  it("picks a country status from citizen / permanent resident / other lists", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const options = [
      "A United States Citizen",
      "A lawful permanent resident (Greencard holder)",
      "A protected individual",
      "Other",
    ];
    const ask = async (label = "Are you any of the following?", choices = options) => {
      const f = field("a", { label, kind: "dropdown", options: choices });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask()).toBe("Other");
    const entry = {
      authorized: "yes",
      requiresSponsorshipNow: "no",
      requiresSponsorshipFuture: "no",
      notes: "",
    } as const;
    profile.workAuthorization.entries = [{ ...entry, country: "United States", status: "Green card" }];
    expect(await ask()).toBe("A lawful permanent resident (Greencard holder)");
    profile.workAuthorization.entries = [{ ...entry, country: "USA", status: "Citizen" }];
    expect(await ask()).toBe("A United States Citizen");
    // "None" is an answer; blank isn't.
    for (const [status, listed, yesNo] of [
      ["None", "Other", "No"],
      ["", "flag", "flag"],
    ]) {
      profile.workAuthorization.entries = [
        { ...entry, country: "United States", authorized: "no", requiresSponsorshipNow: "yes", status },
      ];
      expect(await ask()).toBe(listed);
      expect(await ask("Are you a U.S. citizen or permanent resident?", ["Yes", "No"])).toBe(yesNo);
      expect(unsetFields(profile).has("workAuthorization.entries.0.status")).toBe(!status);
    }
    const other = "Other (e.g. PEP, ONE Pass or other)";
    options.splice(0, options.length, "Singapore Citizen", "Singapore Permanent Resident", other);
    expect(await ask()).toBe(other);
    const mx = ["Individual born or naturalized in Mexico", "Permanent Resident", "Temporary Resident", "Other"];
    options.splice(0, options.length, ...mx);
    expect(await ask()).toBe("Other");
  });

  it("answers 'current company' from a current role only", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const job = (company: string, endDate: string) => ({
      ...emptyProfile().experience[0],
      company,
      title: "Engineer",
      startDate: "2020-01",
      endDate,
      current: false,
    });
    const ask = async (label: string, required: boolean) => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [field("a", { label, required })], profile, documents: [], job: null },
      );
      return r.decisions[0].text ?? r.decisions[0].action;
    };
    profile.experience = [job("Past Co", "2021-01")];
    expect(await ask("Current Company", true)).toBe("N/A");
    expect(await ask("Current company", false)).toBe("skip");
    expect(await ask("Current or most recent employer", true)).toBe("flag");
    profile.experience = [job("Past Co", "2021-01"), job("Now Co", "")];
    expect(await ask("What is your current employer?", true)).toBe("Now Co");
    expect(await ask("What is the name of your current employer?", true)).toBe("Now Co");
    expect(await ask("What is your current job title?", true)).toBe("Engineer");
    profile.experience = [job("Past Co", "2021-01")];
    expect(await ask("What is your current job title?", false)).toBe("skip");
  });

  it("answers 'do you currently work at …?' No without a current role", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const role = (endDate: string) => ({
      ...emptyProfile().experience[0],
      company: "Co",
      startDate: "2020-01",
      endDate,
    });
    const label = "Do you currently work at a company or partner that uses or sells Trey Research products?";
    const ask = async () =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("a", { label, kind: "select", options: ["Yes", "No"] })],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    profile.experience = [role("2021-01")];
    expect(await ask()).toBe("No");
    profile.experience = [role("")];
    expect(await ask()).toBe("flag");
  });

  it("answers 'may we contact your employer?' from the Profile", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const role = (endDate: string) => ({
      ...emptyProfile().experience[0],
      company: "Co",
      startDate: "2020-01",
      endDate,
    });
    const ask = async (options: string[], label = "May we contact your current employer?", section?: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [field("a", { label, kind: "select", options, section })],
            profile,
            documents: [],
            job: null,
          },
        )
      ).decisions[0].intendedAnswer ?? "flag";
    profile.experience = [role("2021-01")];
    expect(await ask(["Yes", "No"])).toBe("flag");
    expect(await ask(["Yes", "No", "Not applicable"])).toBe("Not applicable");
    Object.assign(profile.background, { contactCurrentEmployer: "no", contactPastEmployers: "yes" });
    expect(await ask(["Yes", "No"])).toBe("No");
    expect(await ask(["Yes", "No"], "May we contact your previous employers?")).toBe("Yes");
    expect(await ask(["Yes", "No"], "May we contact this employer?", "Work Experience 1")).toBe("Yes");
    profile.experience = [{ ...role(""), current: true }, role("2021-01")];
    expect(await ask(["Yes", "No"], "May we contact this employer?", "Work Experience 1")).toBe("No");
    expect(await ask(["Yes", "No"], "May we contact this employer?", "Work Experience 2")).toBe("Yes");
    expect(await ask(["Yes", "No"], "May we contact your current and past employers?")).toBe("No");
  });

  it("picks the race option naming the profile's", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.demographics.raceEthnicity = ["East Asian"];
    const ask = async (options: string[]) => {
      const f = field("a", { label: "Which ethnicity(ies) do you identify with?", kind: "checkbox_group", options });
      f.multiple = true;
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(
      await ask(["Asian or Asian American", "Black or African American", "White", "Two or more races (Asian, White)"]),
    ).toBe("Asian or Asian American");
    expect(await ask(["South Asian", "East Asian", "White"])).toBe("East Asian");
    expect(await ask(["South Asian", "Southeast Asian", "White"])).toBe("flag");
    // Initech: never "Mixed" for one race, whatever joins the others' words.
    const uk = ["Asian/Asian British - Chinese", "Asian/Asian British - Other", "Mixed - White and Asian", "Other"];
    expect(await ask(uk)).toBe("flag");
    expect(await ask(["Asian/Asian British", "White and Asian", "White British"])).toBe("Asian/Asian British");
    expect(await ask(["Asian (Not Hispanic or Latino)", "White", "Multiracial"])).toBe(
      "Asian (Not Hispanic or Latino)",
    );
  });

  it('names the profile\'s school in an "Other School" box', async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "skip", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.education = [{ ...profile.education[0], school: "Massachusetts Institute of Technology" }];
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("a", { label: "Other School (if not in school picklist)" }), field("b", { label: "Other" })],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.text ?? d.action)).toEqual(["Massachusetts Institute of Technology", "skip"]);
  });

  it("picks the gender option for the profile's male/female", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.demographics.gender = "Male";
    const ask = async (label: string, options: string[]) => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [field("a", { label, kind: "dropdown", options })], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    const identity = ["Woman", "Man", "Non Binary", "I want to self describe", "I don't wish to answer"];
    expect(await ask("Gender Identity", identity)).toBe("Man");
    expect(await ask("Gender", ["Female", "Male", "Decline to self identify"])).toBe("Male");
    expect(await ask("Do you identify as transgender?", ["Yes", "No"])).toBe("flag");
    expect(await ask("Is your gender identity the same as the sex assigned at birth?", ["Yes", "No"])).toBe("flag");
    profile.demographics.gender = "decline";
    expect(await ask("Gender Identity", identity)).toBe("flag");
  });

  it("says a document wasn't attached when the page had nowhere to upload it", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ask = async (f: FieldDescriptor, uploads?: string[], documents: DocumentMeta[] = []) => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile: emptyProfile(), documents, job: null, uploads },
      );
      return r.decisions[0].text ?? r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    // Consolidated Messenger: the résumé was the only upload box.
    const deere = field("a", {
      label:
        "Your application is incomplete if you have NOT attached your unofficial transcript. Have you attached the required documents?",
    });
    expect(await ask(deere, ["Resume"])).toBe(
      "No: this application has no place to upload my transcript. I can send it on request.",
    );
    const yn = field("b", { label: "Have you uploaded your transcript?", kind: "radio_group", options: ["Yes", "No"] });
    expect(await ask(yn, ["Resume"])).toBe("No");
    expect(await ask(yn, ["Resume", "Transcript"])).toBe("flag");
    expect(await ask(yn, ["Resume", "Additional Documents"])).toBe("flag");
    expect(await ask(yn)).toBe("flag");
    // Vehement: the transcript goes in the page's "Additional Document".
    const transcript = { id: "t", kind: "transcript", fileName: "t.pdf" } as DocumentMeta;
    expect(await ask(yn, ["Resume", "Additional Document (transcript)"], [transcript])).toBe("Yes");
  });

  it("picks 'Not Applicable' from another country's state list", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    profile.personal.address.region = "British Columbia";
    const states = ["Alaska", "Alabama", "Arizona", "California", "Colorado", "Texas"];
    const ask = async (options: string[], label = "State") => {
      const f = field("a", { label, kind: "select", options });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask(["Not Applicable", ...states])).toBe("Not Applicable");
    expect(await ask(states)).toBe("flag");
    const provinces = ["Not Applicable", "British Columbia", "Ontario", "Alberta", "Quebec", "Manitoba"];
    expect(await ask(provinces)).toBe("British Columbia");
    // UKG's name for its provinces: the model gave the job's (Benthic).
    expect(await ask(provinces, "County")).toBe("British Columbia");
    expect(await ask(["Simcoe", "Halton", "British Columbia"], "County")).toBe("flag");
    // A home-address region list that loads as you type gets the profile's, not a guess.
    const home = field("h", {
      label: "State/Province",
      kind: "dropdown",
      optionsKnown: false,
      autocomplete: "address-level1",
    });
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: [home], profile, documents: [], job: null },
    );
    expect(r.decisions[0]).toMatchObject({ intendedAnswer: "British Columbia", searchQuery: "British Columbia" });
    const bare = field("b", { label: "State / Province", kind: "typeahead", optionsKnown: false });
    const r2 = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: [bare], profile, documents: [], job: null },
    );
    expect(r2.decisions[0]).toMatchObject({ intendedAnswer: "British Columbia" });
  });

  it("answers 'are you a <country> citizen?' from the profile's status there", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.workAuthorization.entries = [
      {
        country: "Canada",
        authorized: "yes",
        status: "Citizen",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
        notes: "",
      },
    ];
    const ask = async (label: string) => {
      const f = field("a", { label, kind: "dropdown", options: ["Yes", "No"] });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask("Can you confirm that you meet the requirements, specifically being a U.S. Citizen?")).toBe("No");
    expect(await ask("Are you a citizen of Canada?")).toBe("Yes");
    expect(await ask("Are you a citizen of Cuba, Iran, Canada, or Syria?")).toBe("Yes");
    expect(await ask("Are you a citizen of Cuba, Iran, North Korea, or Syria?")).toBe("flag");
    profile.workAuthorization.noOtherCitizenship = "yes";
    expect(await ask("Are you a citizen of Cuba, Iran, North Korea, or Syria?")).toBe("No");
    expect(await ask("Is your most recent country of citizenship one of the following: Cuba?")).toBe("No");
    expect(await ask("Do you hold citizenship in Cuba or Syria?")).toBe("No");
    expect(await ask("Do you hold citizenship in any country other than Canada?")).toBe("No");
    expect(await ask("Do you hold Legal Permanent Resident Status in a country outside the US?")).toBe("Yes");
    expect(await ask("Do you hold citizenship in a country other than the US?")).toBe("Yes");
    // A group defined whatever its members' citizenship, not a citizenship question.
    expect(
      await ask(
        "Members of visible minorities are persons in Canada, other than Indigenous peoples, who are non-white in colour, regardless of their place of birth, citizenship or religion. Are you a member of a visible minority group?",
      ),
    ).toBe("flag");
    expect(await ask("Regardless of where you live, do you hold citizenship in Canada?")).toBe("Yes");
    expect(await ask("Do you hold permanent resident status in a country outside Canada?")).toBe("flag");
  });

  it("answers 'do you have a valid SIN?' from the profile, never the number or a temporary SIN", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const ask = async (
      label: string,
      kind: FieldKind = "radio_group",
      options: string[] | undefined = ["Yes", "No"],
    ) => {
      const f = field("a", { label, kind, options });
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [f], profile, documents: [], job: null },
      );
      const d = r.decisions[0];
      return d.checked !== undefined ? d.checked : (d.intendedAnswer ?? d.action);
    };
    const q = "Do you have a valid SIN?";
    const sinAnswerFor = (label: string, kind: FieldKind = "radio_group") =>
      sinAnswer({ label, kind }, profile.workAuthorization.hasSin);
    expect(await ask(q)).toBe("flag");
    expect(sinAnswerFor(q)).toBeNull();
    profile.workAuthorization.hasSin = "yes";
    expect(await ask(q)).toBe("Yes");
    expect(await ask("Are you in possession of a valid Social Insurance Number (SIN)?", "dropdown", undefined)).toBe(
      "Yes",
    );
    expect(
      await ask("Do you currently hold a valid Canadian Social Insurance Number?", "select", ["Select", "Yes", "No"]),
    ).toBe("Yes");
    expect(await ask("Valid SIN", "radio_group", ["Yes", "No"])).toBe("Yes");
    expect(await ask("I confirm that I have a valid SIN", "checkbox", undefined)).toBe(true);
    expect(await ask("Do you have a valid SIN or SSN?")).toBe("Yes");
    expect(sinAnswerFor("Do you have a valid SIN and a work permit?")).toBeNull();
    expect(sinAnswerFor("Social Insurance Number", "text")).toBeNull();
    expect(sinAnswerFor("Do you have a valid SIN? Please enter it.", "text")).toBeNull();
    expect(sinAnswerFor("Do you have a SIN that starts with 9?")).toBeNull();
    expect(sinAnswerFor("Do you have a temporary SIN?")).toBeNull();
    expect(sinAnswerFor("What is your SIN?")).toBeNull();
    expect(sinAnswerFor("Do you have a Bachelor's degree?")).toBeNull();
    // A Canadian citizen or permanent resident holds no work permit, but needs none.
    const entry = (country: string, status: string, authorized: "yes" | "no" = "yes") => ({
      country,
      authorized,
      status,
      requiresSponsorshipNow: "no" as const,
      requiresSponsorshipFuture: "no" as const,
      notes: "",
    });
    const permit = [
      "Do you have a valid SIN and a work permit?",
      "Do you have a valid Social Insurance Number and Work Permit/Authorization?",
      "Do you have a valid SIN, and are you legally entitled to work in Canada?",
      "I confirm that I have a valid SIN and am eligible to work in Canada",
    ];
    for (const status of ["Citizen", "Permanent resident"]) {
      profile.workAuthorization.entries = [entry("Canada", status)];
      for (const l of permit.slice(0, 3)) expect(await ask(l)).toBe("Yes");
      expect(await ask(permit[3], "checkbox", undefined)).toBe(true);
    }
    expect(await ask("Do you have a valid SIN and US work authorization?")).toBe("flag");
    expect(await ask("Do you have a valid SIN, work permit, and driver's licence?")).toBe("flag");
    for (const e of [
      entry("Canada", "Work permit"),
      entry("Canada", "Citizen", "no"),
      entry("United States", "Citizen"),
    ]) {
      profile.workAuthorization.entries = [e];
      expect(await ask(permit[0])).toBe("flag");
    }
    profile.workAuthorization.entries = [entry("Canada", "Citizen")];
    profile.workAuthorization.hasSin = "no";
    expect(await ask(permit[0])).toBe("No");
    expect(await ask(q)).toBe("No");
    expect(await ask("Do you hold a Social Insurance Number?", "dropdown", ["No", "Yes"])).toBe("No");
    expect(sinAnswerFor("I have a valid SIN", "checkbox")).toBeNull();
    expect(sinAnswerFor("Do you have a valid SIN or SSN?")).toBeNull();
    expect(sinAnswerFor("Do you have a valid SIN? If not, can you obtain one before your start date?")).toBeNull();
  });

  it("picks how soon the candidate can start from the earliest start date", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const options = [
      "I am able to start immediately",
      "I would be able to start in 2 weeks or less",
      "I would be able to start in 3 weeks",
      "I would be able to start in 4 - 8 weeks",
      "I would be able to start in 8 - 12 weeks",
      "I would be able to start in more than 12 weeks",
    ];
    const ask = async (daysAway: number) => {
      profile.preferences.earliestStartDate = new Date(Date.parse(todayIso()) + daysAway * 864e5)
        .toISOString()
        .slice(0, 10);
      const label = "Once an offer is accepted, how soon would you be able to begin working with us?";
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [field("s", { label, kind: "select", options })], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].action;
    };
    expect(await ask(70)).toBe("I would be able to start in 8 - 12 weeks");
    expect(await ask(-30)).toBe("I am able to start immediately");
    expect(await ask(200)).toBe("I would be able to start in more than 12 weeks");
    expect(await ask(21)).toBe("I would be able to start in 3 weeks");
    options.splice(0, options.length, "Available immediately", "1 week", "1 month", "2 months", "3 months or more");
    expect(await ask(66)).toBe("2 months");
    expect(await ask(100)).toBe("3 months or more");
  });

  it("answers start-on-a-date and return-offer start questions from the profile", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.availableUntil = "2028-05-01";
    profile.education = [{ ...emptyProfile().education[0], expectedGraduation: "2028-04" }];
    const ask = async (
      label: string,
      kind: FieldKind = "select",
      options = kind === "select" ? ["Yes", "No"] : undefined,
    ) => {
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        { fields: [field("s", { label, kind, options })], profile, documents: [], job: null },
      );
      return r.decisions[0].intendedAnswer ?? r.decisions[0].text ?? r.decisions[0].action;
    };
    const either = "Are you available to start on either Tuesday, May 25th, 2026 or Tuesday, June 8th, 2027?";
    expect(await ask(either)).toBe("Yes");
    expect(await ask("Are you available to start on May 25th, 2026?")).toBe("No");
    expect(await ask("Are you available to start between May 3, 2027 and May 10, 2027?")).toBe("flag");
    const offer = "If given a return offer (not guaranteed), what year would you be able to start?";
    const months = ["April", "May", "June", "July", "Other"];
    const fullTime = "If you were offered full-time employment with Jakobs, when would you be able to start?";
    expect(await ask(offer, "text")).toBe("flag");
    profile.preferences.fullTimeStart = "graduation";
    expect(await ask(offer, "text")).toBe("2028");
    expect(await ask(fullTime, "select", months)).toBe("May");
    // Named beside the graduation: its own date, not that one's.
    const after = "After graduation and if hired, when would you be able to start in a full-time role?";
    expect(await ask(after, "date")).toBe("2028-05-01");
    profile.preferences.fullTimeStart = "2029-07-02";
    expect(await ask(offer, "text")).toBe("2029");
    expect(await ask(fullTime, "select", months)).toBe("July");
    expect(await ask(fullTime, "text")).toBe("July 2, 2029");
    // Nor any earlier, though graduated by then.
    const by = (when: string) => `Would you be able to start working full-time in ${when}?`;
    expect(await ask(by("July 2028"))).toBe("No");
    expect(await ask(by("August 2029"))).toBe("Yes");
    profile.preferences.fullTimeStart = "graduation";
    expect(await ask(by("July 2028"))).toBe("Yes");
  });

  it("keeps every availability answer inside the selected months", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 12) });
    onTestFinished(() => void vi.useRealTimers());
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.availableUntil = "2028-12-31";
    profile.coop.acceptableTermLengths = ["All"];
    const ask = async (label: string, kind: FieldKind = "select", options = ["Yes", "No"]) => {
      const choice = kind !== "text" && kind !== "checkbox";
      const r = await mapFields(
        { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
        {
          fields: [field("a", { label, kind, options: choice ? options : undefined })],
          profile,
          documents: [],
          job: null,
        },
      );
      const d = r.decisions[0];
      return d.checked ?? d.intendedAnswer ?? d.text ?? d.action;
    };
    const whole = (dates: string) => `Can you work full-time for the whole internship, ${dates}?`;
    const terms = "Which term(s) would you like to be considered for?";
    const lengths = "Which work term lengths are you available for? (select all that apply)";
    const ranges = ["Jan 11 - Apr 30, 2027", "May 10 - Jul 30, 2027"];
    // [question, kind, options, any month, May to August]
    const cases: [string, FieldKind, string[] | undefined, unknown, unknown][] = [
      [whole("May 4 to August 31, 2027"), "select", undefined, "Yes", "Yes"],
      [whole("January 4 to April 30, 2027"), "select", undefined, "Yes", "No"],
      [whole("May 4 to December 17, 2027"), "select", undefined, "Yes", "No"],
      [whole("January to April 2027"), "text", undefined, "Yes", "No"],
      [whole("May to August 2027"), "text", undefined, "Yes", "Yes"],
      [whole("January to April 2027"), "checkbox", undefined, true, false],
      ["Can you work full-time for the whole 8-month co-op?", "select", undefined, "Yes", "No"],
      ["Can you work full-time for the whole 12-week internship?", "select", undefined, "Yes", "Yes"],
      ["Can you commit full-time for the winter internship?", "select", undefined, "Yes", "No"],
      ["Can you commit full-time for the winter or summer internship?", "select", undefined, "Yes", "Yes"],
      ["Are you available to start on January 11, 2027?", "select", undefined, "Yes", "No"],
      ["Are you available to start on May 10, 2027?", "select", undefined, "Yes", "Yes"],
      [
        "The term starts in May 2027 and will end in December 2027. Are you available?",
        "select",
        undefined,
        "Yes",
        "No",
      ],
      [
        terms,
        "checkbox_group",
        ["Winter 2027", "Summer 2027", "Fall 2027"],
        "Winter 2027, Summer 2027, Fall 2027",
        "Summer 2027",
      ],
      [
        terms,
        "checkbox_group",
        ["Summer (May - August)", "Summer (May - September)"],
        "Summer (May - August), Summer (May - September)",
        "Summer (May - August)",
      ],
      ["Indicate all cohort dates you would be able to work", "checkbox_group", ranges, ranges.join(", "), ranges[1]],
      [
        lengths,
        "checkbox_group",
        ["3 months", "4 months", "8 months"],
        "3 months, 4 months, 8 months",
        "3 months, 4 months",
      ],
      [
        "Which co-op term length do you want?",
        "radio_group",
        ["Jan - Apr 2027 (4 months)", "May - Aug 2027 (4 months)"],
        "Jan - Apr 2027 (4 months)",
        "May - Aug 2027 (4 months)",
      ],
      [
        "How many months are you available?",
        "text",
        undefined,
        "24 months – January 2027 to December 2028",
        "4 months – May 2027 to August 2027",
      ],
    ];
    for (const months of [[], ["All"], ["May", "June", "July", "August"]]) {
      profile.coop.availableMonths = months;
      for (const [q, kind, options, any, summer] of cases)
        expect(await ask(q, kind, options), `${months}: ${q}`).toBe(months.length > 1 ? summer : any);
    }
    // The months alone, with no end date.
    profile.preferences.availableUntil = "";
    expect(await ask(whole("January 4 to April 30, 2027"))).toBe("No");
    expect(await ask("Can you work full-time for the whole 8-month co-op?")).toBe("No");
    expect(await ask("The term starts in May 2027 and will end in December 2027. Are you available?")).toBe("No");
  });

  it("answers an internship window by the profile's availability dates, by month", async () => {
    // The model says No to everything: each answer below is the local rule's.
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          intendedAnswer: "No",
          optionIndexes: [1],
          confidence: "high",
          sources: ["preferences"],
        }));
        const choices = (s.payload.items ?? []).map((i) => ({
          fieldId: i.fieldId,
          optionIndexes: [1],
          confidence: "high",
        }));
        return { data: { decisions, choices }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.availableUntil = "2028-05-01";
    profile.education = [{ ...emptyProfile().education[0], currentlyEnrolled: "yes", expectedGraduation: "2028-04" }];
    // Dharma's: at least 2 years of study is not a 24-month commitment.
    const job = {
      text: "Must have completed at least 2 years of study and be enrolled in a co-op or internship program.",
    } as JobContext;
    const ask = async (label: string, kind: FieldKind = "select", options?: string[]) => {
      const opts = options ?? (kind === "select" || kind === "radio_group" ? ["Yes", "No"] : undefined);
      const r = await mapFields(ctx, {
        fields: [field("w", { label, kind, options: opts })],
        profile,
        documents: [],
        job,
      });
      const d = r.decisions[0];
      return d.checked ?? d.intendedAnswer ?? d.text ?? d.action;
    };
    const dharma =
      "The internship start date will be in May 2027 and will end in May 2028. (Ending in Aug 2028 if 16 months) Are you available for work within this timeframe?";
    expect(await ask(dharma)).toBe("Yes");
    expect(await ask(dharma, "radio_group")).toBe("Yes");
    expect(await ask(dharma, "text")).toBe("Yes");
    expect(await ask(dharma, "checkbox")).toBe(true);
    expect(await ask(dharma, "select", ["Yes, I am available", "No, I am not available"])).toBe("Yes, I am available");
    expect(await ask(`${dharma.replace("Are you", "I am").replace("?", ".")}`, "checkbox")).toBe(true);
    // Only the 16-month window, past the available-until month.
    const late =
      "The internship will start in May 2027 and end in August 2028. Are you available for work within this timeframe?";
    expect(await ask(late)).toBe("No");
    expect(await ask("Are you available to work from January 2027 to April 2027?")).toBe("Yes");
    expect(await ask("Are you available to work from September 2026 to April 2027?")).toBe("No");
    expect(await ask("Can you work full-time for the whole internship, May 4 to August 31, 2027", "radio_group")).toBe(
      "Yes",
    );
    expect(await ask("Can you work full-time for the whole internship, May 1 to May 2, 2028?")).toBe("No");
    // A job after the internship stays with the full-time rule: No, as the candidate returns to school.
    expect(
      await ask(
        "Are you available to work full-time after your internship ends in August 2027, starting September 2027?",
      ),
    ).toBe("No");
    // Options read late, with no job text.
    const [c] = await chooseOptions(
      ctx,
      [{ fieldId: "w", question: dharma, intendedAnswer: "No", options: ["Yes", "No"], multiple: false }],
      profile,
    );
    expect(c.optionIndexes).toEqual([0]);
  });

  it("answers whether the candidate can work full-time for the whole internship from the profile, not the model", async () => {
    // The model says No to everything: every Yes below, and every No citing the profile, is the local rule's.
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => ({
        data: {
          decisions: (s.payload.fields ?? []).map((f) => ({
            fieldId: f.id,
            action: "fill",
            intendedAnswer: "No",
            optionIndexes: [1],
            confidence: "high",
            sources: ["model"],
          })),
          choices: (s.payload.items ?? []).map((i) => ({ fieldId: i.fieldId, optionIndexes: [1], confidence: "high" })),
        },
        usedModel: "m",
        keyLabel: "k",
      }),
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.availableUntil = "2028-05-01";
    profile.education = [{ ...emptyProfile().education[0], currentlyEnrolled: "yes", expectedGraduation: "2028-04" }];
    const intern = { title: "Software Engineering Intern - Summer 2027", jobTitle: "", text: "" } as JobContext;
    const fullTimeJob = { title: "Software Engineer", jobTitle: "", text: "" } as JobContext;
    const ask = async (label: string, kind: FieldKind = "select", options?: string[], job = intern) => {
      const opts = options ?? (kind === "select" || kind === "radio_group" ? ["Yes", "No"] : undefined);
      const r = await mapFields(ctx, {
        fields: [field("w", { label, kind, options: opts })],
        profile,
        documents: [],
        job,
      });
      const d = r.decisions[0];
      const answer = d.checked ?? d.intendedAnswer ?? d.text ?? d.action;
      return d.sources?.includes("model") ? `model:${answer}` : (answer ?? JSON.stringify(d));
    };
    const yes = [
      "Can you work full-time for the whole internship, May 4 to August 31, 2027?",
      "Are you able to work full-time for the whole internship, May 4, 2027 – August 31, 2027?",
      "Can you work full-time for the entire internship starting May 2027?",
      "Can you commit to working full-time for the duration of the internship?",
      "Can you commit to working full-time (40 hrs/week) for the duration of the 12-week internship?",
      "Are you available full-time for the entire duration of the internship (May–August 2027)?",
      "Will you be available to work full time from May 2027 through August 2027?",
      "Are you able to work full-time for the whole Summer 2027 co-op term?",
      "Can you work full-time May 4 to Aug 31, 2027?",
      "Do you have availability to work full-time for the entire internship?",
      "The internship runs May 4 – August 31, 2027. Can you work full-time for the whole internship?",
      "Are you available to work full-time starting May 2027?",
    ];
    for (const q of yes) {
      expect(await ask(q), q).toBe("Yes");
      expect(await ask(q, "radio_group", ["Yes, I can", "No, I cannot"]), q).toBe("Yes, I can");
      expect(await ask(q, "text"), q).toBe("Yes");
    }
    expect(await ask("I am able to work full-time for the entire internship", "checkbox")).toBe(true);
    const statements = ["I can commit to the whole internship", "I cannot commit to the whole internship"];
    expect(await ask("Can you commit to the whole internship?", "radio_group", statements)).toBe(statements[0]);
    // Outside the profile's dates: an honest No, from the profile.
    for (const q of [
      "Can you work full-time for the whole internship, May 1 to May 2, 2028?",
      "Can you work full-time for the whole internship, December 1, 2026 to April 30, 2027?",
      "Are you available full-time for the entire internship (March–June 2028)?",
      "Can you work full-time for the entire internship starting December 2026?",
    ])
      expect(await ask(q), q).toBe("No");
    profile.preferences.availableUntil = "2027-04-30";
    expect(await ask("Can you work full-time for the whole 8-month co-op?")).toBe("No");
    expect(await ask("Can you work full-time for the whole 12-week internship?")).toBe("Yes");
    profile.preferences.availableUntil = "2028-05-01";
    profile.preferences.hoursPerWeek = "20";
    expect(await ask("Can you commit to working full-time for the duration of the internship?")).toBe("No");
    profile.preferences.hoursPerWeek = "";
    // A job after the internship, or on a full-time job's form, stays with the full-time rule.
    expect(await ask("Are you available to work full-time starting May 2027?", "select", undefined, fullTimeJob)).toBe(
      "No",
    );
    expect(
      await ask(
        "Would you be able to begin working full-time immediately following your internship (August 2027) should an offer be available to you?",
      ),
    ).toBe("No");
    expect(await ask("Are you available to start a full-time role in May 2027?")).toBe("No");
    // Other commitments are not this rule's.
    expect(await ask("Will you require visa sponsorship to work for the duration of the internship?")).not.toBe("Yes");
    expect(await ask("Can you work onsite for the whole internship?")).not.toBe("Yes");
    expect(await ask("Can you work part-time for the whole internship?")).not.toBe("Yes");
    // Options read late carry the job too.
    const [c] = await chooseOptions(
      ctx,
      [
        {
          fieldId: "w",
          question: "Are you available to work full-time starting May 2027?",
          intendedAnswer: "No",
          options: ["Yes", "No"],
          multiple: false,
        },
      ],
      profile,
      intern,
    );
    expect(c.optionIndexes).toEqual([0]);
  });

  it("never says a student can start full-time before graduating, as a return to school is expected", async () => {
    // The model says Yes to everything: each answer below is the local rule's.
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[]; items?: { fieldId: string }[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({
          fieldId: f.id,
          action: "fill",
          intendedAnswer: "Yes",
          optionIndexes: [0],
          confidence: "high",
          sources: ["preferences"],
        }));
        const choices = (s.payload.items ?? []).map((i) => ({
          fieldId: i.fieldId,
          optionIndexes: [0],
          confidence: "high",
        }));
        return { data: { decisions, choices, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const profile = emptyProfile();
    profile.education = [{ ...emptyProfile().education[0], expectedGraduation: "2028-04", currentlyEnrolled: "yes" }];
    const ask = async (label: string, options = ["Yes", "No"], p = profile) => {
      const r = await mapFields(ctx, {
        fields: [field("s", { label, kind: "radio_group", options })],
        profile: p,
        documents: [],
        job: null,
      });
      return r.decisions[0].intendedAnswer;
    };
    const gizmonic =
      "Internships at Gizmonic are a potential pathway to full time, permanent employment. Would you be able to begin " +
      "working full-time at Gizmonic immediately following your internship (August 2027) should an offer be available to you?";
    expect(await ask(gizmonic)).toBe("No");
    expect(await ask("Are you able to start full-time immediately after your internship?")).toBe("No");
    expect(await ask("Would you be available to convert to a full-time role upon completion of your co-op?")).toBe(
      "No",
    );
    expect(await ask("Can you work full-time following the internship?", ["Yes, I can", "No, I'll be in school"])).toBe(
      "No, I'll be in school",
    );
    expect(await ask("Will you be returning to school after your internship?")).toBe("Yes");
    expect(await ask("Do you plan to go back to university once the internship ends?")).toBe("Yes");
    expect(await ask("Will you have at least one semester remaining after the internship?")).toBe("Yes");
    // A named start: from a month before graduating.
    expect(await ask("Would you be able to start full-time in Summer 2028?")).toBe("Yes");
    expect(await ask("Are you available to begin full-time employment in March 2028?")).toBe("Yes");
    expect(await ask("Are you available to begin full-time employment in February 2028?")).toBe("No");
    expect(await ask("Could you start a full-time position by January 2028?")).toBe("No");
    expect(await ask("Could you join full-time in 2029?")).toBe("Yes");
    // Permanent, regular or long-term work, or a role, right after the internship.
    expect(await ask("Would you be able to start permanent employment immediately after your internship?")).toBe("No");
    expect(await ask("Could you begin a regular, permanent role right after your co-op?")).toBe("No");
    expect(
      await ask("Are you able to transition into a long-term position immediately following the internship?"),
    ).toBe("No");
    expect(await ask("Should an offer be extended, could you start a role immediately following your co-op?")).toBe(
      "No",
    );
    expect(await ask("Can you start full-time right after your 4-month internship?")).toBe("No");
    expect(await ask("Are you able to stay on full-time after the internship ends?")).toBe("No");
    // A full-time internship or studies, or a bounded term, is the internship itself (the model's Yes stands).
    const hyperionarms =
      "Are you currently enrolled in a post-secondary program and eligible for a full-time, 12-month co-op beginning January 2027? *";
    expect(await ask(hyperionarms)).toBe("Yes");
    expect(await ask("Are you eligible for a full-time co-op beginning January 2027?")).toBe("Yes");
    expect(await ask("Are you available for a 12-month co-op, full-time, starting January 2027?")).toBe("Yes");
    expect(await ask("Are you a full-time student available for a co-op starting January 2027?")).toBe("Yes");
    expect(await ask("Are you available for a full-time 8-month software internship starting in May 2027?")).toBe(
      "Yes",
    );
    expect(await ask("Can you commit to a full-time work term from January to April 2027?")).toBe("Yes");
    expect(await ask("Are you available to work full-time from January to April 2027?")).toBe("Yes");
    expect(await ask("Are you available for full-time employment Jan-Apr 2027?")).toBe("Yes");
    expect(await ask("Are you enrolled full-time and able to start a co-op in January 2027?")).toBe("Yes");
    expect(await ask("Are you a Canadian citizen or permanent resident able to begin in January 2027?")).toBe("Yes");
    expect(await ask("Can you start this co-op after your current internship ends in December 2026?")).toBe("Yes");
    expect(await ask("Are you available to start the position in January 2027?")).toBe("Yes");
    // Other questions stay with the model.
    expect(await ask("Are you able to work full-time (40 hours/week) during the internship?")).toBe("Yes");
    expect(await ask("Are you interested in full-time employment after your internship?")).toBe("Yes");
    expect(await ask("Would you be able to start full-time after your internship and graduation?")).toBe("Yes");
    const graduated = emptyProfile();
    graduated.education = [{ ...emptyProfile().education[0], expectedGraduation: "2025-05", currentlyEnrolled: "no" }];
    expect(
      await ask("Are you able to start full-time immediately after your internship?", ["Yes", "No"], graduated),
    ).toBe("Yes");
    // Statements instead of Yes/No, each read on its own.
    const can = "I can start working full-time immediately after the internship";
    const cannot = "I cannot start working full-time immediately after the internship";
    expect(await ask("Full-time availability after your internship", [can, cannot])).toBe(cannot);
    expect(await ask("Please select one regarding full-time employment", [cannot, can])).toBe(cannot);
    expect(await ask("Can you start full-time right after your co-op?", ["I can", "I can't"])).toBe("I can't");
    const back = ["I will return to school after the internship", "I will not return to school after the internship"];
    expect(await ask("What are your plans after the internship?", back)).toBe(back[0]);
    const summer = ["I can start full-time in Summer 2028", "I can start full-time in January 2028"];
    expect(await ask("When could you start full-time?", summer)).toBe(summer[0]);
    // Another question with such a statement among its options stays with the model.
    const status = ["Graduating in April 2028", "Returning to school in Fall 2027"];
    expect(await ask("What is your current academic status?", status)).not.toBe(status[1]);
    const decide = async (label: string, kind: FieldKind) =>
      (await mapFields(ctx, { fields: [field("s", { label, kind })], profile, documents: [], job: null })).decisions[0];
    expect((await decide(can, "checkbox")).checked).toBe(false);
    expect((await decide(cannot, "checkbox")).checked).toBe(true);
    expect((await decide(gizmonic, "textarea")).text).toBe(
      "No, I graduate in April 2028 and could start full-time then.",
    );
    expect((await decide("Will you return to school after your internship?", "text")).text).toBe(
      "Yes, I'll be returning to school to finish my degree, graduating in April 2028.",
    );
    expect((await decide("Can you start full-time in June 2028?", "text")).text).toBe("Yes, I graduate in April 2028.");
    // Options found late (a dropdown opened after the scan).
    const late = await chooseOptions(
      ctx,
      [
        {
          fieldId: "c",
          question: "Can you begin working full-time right after the internship?",
          intendedAnswer: "Yes",
          options: ["Yes", "No"],
          multiple: false,
        },
      ],
      profile,
    );
    expect(late[0].optionIndexes).toEqual([1]);
  });

  it("answers the profile's fixed answers in every form a field takes, not only its options", async () => {
    // The model flags everything: each answer below is a local rule's.
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.personal.address.country = "Canada";
    profile.personal.dateOfBirth = "2005-01-15";
    profile.workAuthorization.entries = [
      {
        ...emptyProfile().workAuthorization.entries[0],
        country: "Canada",
        authorized: "yes",
        status: "Citizen",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
      },
    ];
    profile.workAuthorization.noOtherCitizenship = "yes";
    profile.education = [
      {
        ...emptyProfile().education[0],
        degree: "BSc Computer Science",
        degreeLevel: "bachelor",
        startDate: "2023-09",
        expectedGraduation: "2028-04",
        currentlyEnrolled: "yes",
      },
    ];
    profile.highSchool.graduationYear = "2023";
    profile.referral.howDidYouHearDefault = "LinkedIn";
    profile.workAuthorization.securityClearance = "None";
    profile.preferences.earliestStartDate = "2027-01-01";
    profile.preferences.desiredCompensation = {
      amount: "85000",
      currency: "CAD",
      period: "year",
      strategy: "",
      notes: "",
    };
    const ids: string[] = [];
    const f = (label: string, kind: FieldKind, options?: string[]) => {
      ids.push(String(ids.length));
      return field(String(ids.length - 1), { label, kind, options });
    };
    const fields = [
      f("I was referred by a current employee", "checkbox"),
      f("Were you referred by a current employee?", "text"),
      f("Did an employee refer you?", "dropdown"),
      f("Are you a Canadian citizen?", "checkbox"),
      f("Are you a U.S. citizen?", "dropdown"),
      f("Are you legally authorized to work in Canada?", "checkbox"),
      f("Are you currently enrolled as a student?", "text"),
      f("Do you hold an active U.S. security clearance?", "text"),
      f("Are you available to start on May 25th, 2026?", "select", ["Yes, I can start then", "No, I cannot"]),
      f("Are you graduating in the next 12 months?", "text"),
      f("Are you graduating within the next 24 months?", "checkbox"),
      f("Are you graduating within 12 months?", "radio_group", ["Yes, I graduate within 12 months", "No, I do not"]),
      f("How did you hear about this job?", "text"),
      f("Highest level of education completed", "text"),
      f("Highest degree completed or in progress", "dropdown"),
      f("How old are you?", "number"),
      f("Desired hourly pay", "select", ["$30 - $40/hr", "$40 - $50/hr", "$50+/hr"]),
      f("Desired salary", "select", ["$60-80K", "$80-100K", "$100K+"]),
      f("Desired salary", "dropdown"),
      f("May we contact your current employer?", "text"),
      // A Yes the box asks more about, and a pay list that isn't an amount: the model's.
      f("Are you currently enrolled as a student? If so, where?", "text"),
      f("Pay frequency", "dropdown"),
      // A past job's own: never the desired pay, the home address or a made-up one (Paylocity).
      { ...f("Ending Salary", "text"), section: "Work Experience 1", required: true },
      { ...f("Address Line 1", "text"), section: "Work Experience 1", required: true },
      { ...f("Postal Code", "text"), section: "Work Experience 1", required: true },
      { ...f("Postal Code", "text"), section: "Work Experience 1", required: false },
      f("Country", "dropdown"), // read only as it is typed in: the home country, not the job's
    ];
    profile.personal.address.country = "Canada";
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields, profile, documents: [], job: null },
    );
    const got = r.decisions.map((d) => d.checked ?? d.text ?? d.intendedAnswer ?? d.action);
    expect(got).toEqual([
      false,
      "No",
      "No",
      true,
      "No",
      true,
      "Yes",
      "No",
      "No, I cannot",
      "No",
      true,
      "No, I do not",
      "LinkedIn",
      "High School",
      "Bachelor's Degree",
      "21",
      "$40 - $50/hr",
      "$80-100K",
      "85000",
      "N/A",
      "flag",
      "flag",
      "N/A",
      "N/A",
      "flag",
      "skip",
      "Canada",
    ]);
    expect(r.decisions[14].searchQuery).toBe("Bachelor");
  });

  it("answers start and availability text boxes from the profile's dates", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    profile.preferences.earliestStartDate = "2099-01-01";
    profile.preferences.availableUntil = "2100-05-01";
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label: "How soon are you able to join if selected?", kind: "textarea" }),
          field("b", { label: "How many months are you available? Please specify the duration", kind: "textarea" }),
          field("c", { label: "Notice period / availability" }),
          field("d", { label: "Available to Start", placeholder: "MM/DD/YYYY" }),
          field("e", { label: "Earliest start date", kind: "date" }),
          field("g", { label: "Start Date", kind: "date", section: "Work Experience 9" }),
        ],
        profile,
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.map((d) => d.text ?? d.action)).toEqual([
      "From January 1, 2099",
      "16 months – January 2099 to May 2100",
      "From January 1, 2099",
      "2099-01-01",
      "2099-01-01",
      "flag",
    ]);
  });

  it("picks the desired pay from the posting's range, never below the lowest pay", () => {
    const c = { amount: "30", currency: "CAD", period: "hour" as const, strategy: "mid" as const, notes: "" };
    const cad = { min: 25, max: 45, period: "hour" as const, currency: "CAD" };
    const usd = { min: 20, max: 22, period: "hour" as const, currency: "" };
    expect(payTarget(c, [cad])).toEqual({ amount: 35, period: "hour", currency: "CAD" });
    expect(payTarget({ ...c, strategy: "min" }, [cad])).toEqual({ amount: 30, period: "hour", currency: "CAD" });
    expect(payTarget({ ...c, strategy: "q3" }, [cad])?.amount).toBe(40);
    expect(payTarget({ ...c, strategy: "" }, [cad])?.amount).toBe(30);
    expect(payTarget(c, [])).toEqual({ amount: 30, period: "hour", currency: "CAD" });
    // The profile's currency first; a bare "$" is the job country's dollar.
    expect(payTarget(c, [usd, cad], "united states")?.amount).toBe(35);
    expect(payTarget({ ...c, amount: "" }, [usd], "united states")).toEqual({
      amount: 21,
      period: "hour",
      currency: "USD",
    });
    // Several ranges in one currency: the lowest.
    const zone = { min: 100000, max: 120000, period: "year" as const, currency: "CAD" };
    expect(
      payTarget({ ...c, amount: "", strategy: "max" }, [{ ...zone, min: 130000, max: 160000 }, zone])?.amount,
    ).toBe(120000);
    expect(payTarget({ ...c, amount: "" }, [])).toBeNull();
  });

  it("answers desired pay boxes in the period they ask for", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: {
        context?: { profile?: { preferences?: object } };
        payload: { fields?: FieldDescriptor[]; desiredCompensationForThisJob?: object };
      }) => {
        asked.push(JSON.stringify(s.context?.profile?.preferences));
        forJob.push(JSON.stringify(s.payload.desiredCompensationForThisJob));
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const forJob: string[] = [];
    const profile = emptyProfile();
    profile.preferences.desiredCompensation = {
      amount: "80000",
      currency: "CAD",
      period: "year",
      strategy: "mid",
      notes: "",
    };
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label: "What are your salary expectations?" }),
          field("b", { label: "Desired hourly pay rate" }),
          field("c", { label: "Expected compensation", kind: "number" }),
          field("d", { label: "Current salary" }),
          field("e", { label: "Desired salary", kind: "select", options: ["Under $90k", "$90k+"] }),
          field("f", {
            label: "Salary Requirements",
            hint: 'The form said: "Salary Requirements: Input should be numeric"',
          }),
          field("g", { label: "Wage Or Salary Required", inputType: "currency" }),
          field("h", { label: "Allowance / Bonus - % of Basic Salary" }),
          field("i", { label: "Expected Salary (per month)" }),
          field("j", {
            label: "Expected Salary (per month)",
            hint: 'The form said: "The field "Expected Salary (per month)" contains an invalid value."',
          }),
        ],
        profile,
        documents: [],
        job: null,
        pays: [{ min: 90000, max: 110000, period: "year", currency: "CAD" }],
      },
    );
    expect(r.decisions.map((d) => d.text ?? d.intendedAnswer ?? d.action)).toEqual([
      "$100,000 CAD per year",
      "$48.08 CAD per hour",
      "100000",
      "flag",
      "$90k+",
      "100000",
      "100000",
      "flag",
      "$8,333 CAD per month",
      "8333",
    ]);
    // The model sees the pay to answer for this job, not the rule; the cached profile keeps the lowest pay, so it is
    // the same for every job.
    expect(asked[0]).toContain('"amount":"80000"');
    expect(asked[0]).not.toContain("strategy");
    expect(forJob[0]).toContain('"amount":"100000"');
    expect(forJob[0]).not.toContain("strategy");
  });

  it("asks the Profile whether the candidate is neurodivergent, whatever its Disability says", () => {
    const profile = emptyProfile();
    profile.demographics.disability = "no";
    const decide = (label: string) =>
      localDecisions({
        fields: [field("a", { label, kind: "select", options: ["Yes", "No", "Prefer not to respond"] })],
        profile,
        documents: [],
        job: null,
      }).get("a");
    const label = "Do you identify yourself as a person who is neurodivergent?";
    expect(decide(label)).toMatchObject({ action: "flag" });
    expect(decide("Do you identify as a person with a disability (including neurodivergence)?")).toBeUndefined();
    profile.demographics.neurodivergent = "no";
    expect(decide(label)).toBeUndefined();
  });

  it("asks the Profile who the candidate's references are", () => {
    const profile = emptyProfile();
    profile.coop.advisorName = "Grace Hopper";
    const ask = (label: string, section = "", kind: FieldDescriptor["kind"] = "text") =>
      localDecisions({ fields: [field("a", { label, section, kind })], profile, documents: [], job: null }).get("a");
    // Petrochem's two: the advisor was named as one, whom the candidate never chose.
    const asked = () => [
      ...["Full Name", "Relationship To You", "Email", "Phone (XXX-XXX-XXXX)"].map((l) => ask(l, "Reference 1")),
      ask("Please provide two professional references", "", "textarea"),
    ];
    for (const d of asked()) expect(d).toMatchObject({ action: "flag", note: expect.stringContaining("References") });
    for (const d of [
      ask("Reference number"),
      ask("I consent to a reference check", "References", "checkbox"),
      ask("What is your favorite language?", "Reference 1"),
    ])
      expect(d?.action).not.toBe("flag");
    profile.referral.references = [ReferenceSchema.parse({})];
    for (const d of asked()) expect(d).toMatchObject({ action: "flag" });
    const alan = { name: "Alan Turing", relationship: "Former manager", title: "Lead", company: "Acme Labs", email: "alan@example.com", phone: "604-555-0142" }; // prettier-ignore
    profile.referral.references = [alan];
    for (const d of asked()) expect(d?.action).not.toBe("flag");
  });

  it("fills a numbered reference's boxes from that reference alone", () => {
    const profile = emptyProfile();
    const alan = { name: "Alan Turing", relationship: "Former manager", title: "Lead", company: "Acme Labs", email: "alan@example.com", phone: "604-555-0142" }; // prettier-ignore
    profile.referral.references = [alan, ReferenceSchema.parse({ name: "Grace Hopper", email: "grace@example.com" })];
    const ask = (label: string, section = "", more: Partial<FieldDescriptor> = {}) => {
      const fields = [field("a", { label, section, ...more })];
      return localDecisions({ fields, profile, documents: [], job: null }).get("a");
    };
    const labels = ["Full Name", "Relationship To You", "Job Title", "Company", "Email Address", "Phone Number"];
    expect(labels.map((l) => ask(l, "Internship | Reference 1")?.text)).toEqual(Object.values(alan));
    expect(ask("Email", "Professional Reference 2")?.text).toBe("grace@example.com");
    // The label's number over the section's.
    expect(ask("Reference #2 - Name (required)", "References 1")?.text).toBe("Grace Hopper");
    expect(ask("Reference 1's email")?.text).toBe("alan@example.com");
    for (const d of [ask("Phone", "Reference 2"), ask("Email", "Reference 3"), ask("First Name", "Reference 3")])
      expect(d).toMatchObject({ action: "flag", note: expect.stringMatching(/Reference [23]/) });
    // The AI's: no number, another kind of reference, part of a name, a phone in the form's own format, any other wording.
    for (const d of [
      ask("Email", "References"),
      ask("Please provide two professional references", "", { kind: "textarea" }),
      ask("Email", "Academic Reference 1"),
      ask("First Name", "Reference 1"),
      ask("Phone (XXX-XXX-XXXX)", "Reference 1"),
      ask("Phone", "Reference 1", { placeholder: "(###) ###-####" }),
      ask("Company phone", "Reference 1"),
      ask("Reference number"),
    ])
      expect(d).toBeUndefined();
  });

  it("never guesses a phone number that isn't in the data", async () => {
    const guess = async (text: string) => {
      const gemini = {
        call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
          const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "fill", text, confidence: "medium" })); // prettier-ignore
          return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
        },
      } as unknown as Gemini;
      const profile = emptyProfile();
      profile.personal.phone.number = "604-555-0142";
      const fields = [field("a", { label: "Supervisor's phone", required: true })];
      const input = { fields, profile, documents: [], job: null, yolo: true };
      return (await mapFields({ ai: gemini, settings: defaultSettings(), model: "m", fallback: null }, input)).decisions[0].text; // prettier-ignore
    };
    expect(await guess("604-555-0199")).toBe("N/A");
    expect(await guess("+1 (604) 555-0142")).toBe("+1 (604) 555-0142");
    expect(await guess("N/A")).toBe("N/A");
  });

  it("asks the Profile for facts its other answers don't state", () => {
    const profile = emptyProfile();
    profile.demographics.gender = "Female";
    profile.experience = [ExperienceSchema.parse({ title: "Developer Intern", company: "Acme Labs" })];
    const ask = (label: string, options?: string[]) =>
      localDecisions({
        fields: [field("a", { label, kind: options ? "select" : "text", ...(options && { options }) })],
        profile,
        documents: [],
        job: null,
      }).get("a")?.action;
    const all = () => [
      ask("Title", ["Mr.", "Ms.", "Mx."]),
      ask("Please indicate the name & email of your co-op advisor"),
      ask("Does your co-op program follow a rank/match process?", ["Yes", "No"]),
      ask("Reason for Leaving"),
    ];
    expect(all()).toEqual(["flag", "flag", "flag", "flag"]);
    // A job's title, and an advisor who isn't the program's.
    expect(ask("Title")).not.toBe("flag");
    expect(ask("Name of your financial advisor")).toBeUndefined();
    profile.personal.title = "Ms.";
    profile.coop.advisorName = "Grace Hopper";
    profile.coop.rankMatch = "no";
    profile.experience[0].reasonForLeaving = "My contract ended";
    expect(all()).not.toContain("flag");
  });

  it("fills a school email from its own field alone", async () => {
    const profile = emptyProfile();
    profile.personal.schoolEmail = "me@school.example";
    const local = localDecisions({
      fields: [
        field("a", { label: "University email address", kind: "email" }),
        field("b", { label: "I don't have a school email", kind: "checkbox" }),
        field("c", { label: "Email", kind: "email" }),
      ],
      profile,
      documents: [],
      job: null,
    });
    expect([local.get("a")?.text, local.get("b")?.checked, local.get("c")]).toEqual([
      "me@school.example",
      false,
      undefined,
    ]);
  });

  it("leaves school email fields to the user when it is unset", async () => {
    const asked: string[] = [];
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const fields = s.payload.fields ?? [];
        asked.push(...fields.map((f) => f.id));
        const decisions = fields.map((f) => ({ fieldId: f.id, action: "fill", text: "a@b.com", confidence: "high" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [
          field("a", { label: "Your primary college/university/school email", kind: "email" }),
          field("b", { label: "I don't have a school email", kind: "checkbox" }),
          field("c", { label: "Work email", kind: "email" }),
        ],
        profile: emptyProfile(),
        documents: [],
        job: null,
      },
    );
    expect(r.decisions.slice(0, 2).map((d) => d.action)).toEqual(["flag", "flag"]);
    expect(asked).toEqual(["c"]);
  });

  it("answers U.S. security clearance questions No without U.S. citizenship", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "flag", confidence: "low" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const profile = emptyProfile();
    const yn = (id: string, label: string) => field(id, { label, kind: "select", options: ["Yes", "No"] });
    const ask = async (location: string) =>
      (
        await mapFields(
          { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
          {
            fields: [
              yn("a", "Do you currently hold an active US security clearance?"),
              yn("b", "Are you eligible to obtain the security clearance specified in the job description?"),
            ],
            profile,
            documents: [],
            job: { url: "", title: "", company: "", jobTitle: "", text: "", location, capturedAt: 0 },
          },
        )
      ).decisions.map((d) => d.intendedAnswer ?? d.action);
    expect(await ask("Washington, DC")).toEqual(["flag", "flag"]);
    profile.workAuthorization.securityClearance = "None";
    expect(await ask("Washington, DC")).toEqual(["No", "No"]);
    expect(await ask("Toronto, ON")).toEqual(["No", "flag"]);
    profile.workAuthorization.securityClearance = "Secret";
    expect(await ask("Washington, DC")).toEqual(["flag", "flag"]);
  });

  it("leaves a take-home exercise submission to the user", async () => {
    const gemini = {
      call: async (s: { payload: { fields?: FieldDescriptor[] } }) => {
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "fill", text: "x" }));
        return { data: { decisions, verdicts: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      {
        fields: [field("a", { label: "Exercise Submission (Shared URL)", kind: "url", required: true })],
        profile: emptyProfile(),
        documents: [],
        job: null,
      },
    );
    expect(r.decisions[0].action).toBe("flag");
  });

  it("re-asks once for fields the model left out", async () => {
    const sent: string[][] = [];
    const gemini = {
      call: async (s: { payload: { fields: FieldDescriptor[] } }) => {
        const ids = s.payload.fields.map((f) => f.id);
        sent.push(ids);
        const answer = sent.length === 1 ? ids.filter((id) => id !== "b") : ids;
        return {
          data: {
            decisions: answer.map((fieldId) => ({
              fieldId,
              action: "fill",
              text: "x",
              confidence: "high",
              sources: ["personal"],
            })),
          },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: ["a", "b", "c"].map((id) => field(id)), profile: emptyProfile(), documents: [], job: null },
    );
    expect(sent).toEqual([["a", "b", "c"], ["b"]]);
    expect(r.decisions.map((d) => d.action)).toEqual(["fill", "fill", "fill"]);
  });

  it("a split retry does not earn its halves another retry", async () => {
    const sent: string[][] = [];
    const gemini = {
      call: async (s: { payload: { fields: FieldDescriptor[] } }) => {
        const ids = s.payload.fields.map((f) => f.id);
        sent.push(ids);
        if (sent.length === 2) throw new BadOutputError("Invalid JSON from model");
        const answer = sent.length === 1 ? ["a"] : [];
        return {
          data: {
            decisions: answer.map((fieldId) => ({
              fieldId,
              action: "fill",
              text: "x",
              confidence: "high",
              sources: ["personal"],
            })),
          },
          usedModel: "m",
          keyLabel: "k",
        };
      },
    } as unknown as Gemini;
    const r = await mapFields(
      { ai: gemini, settings: defaultSettings(), model: "m", fallback: null },
      { fields: ["a", "b", "c"].map((id) => field(id)), profile: emptyProfile(), documents: [], job: null },
    );
    expect(sent).toEqual([["a", "b", "c"], ["b", "c"], ["b"], ["c"]]);
    expect(r.decisions.map((d) => d.note)).toEqual([undefined, "No AI decision", "No AI decision"]);
  });

  it("sends options numbered so the model reads indexes instead of counting", async () => {
    const payloads: Record<string, unknown>[] = [];
    const gemini = {
      call: async (s: { payload: Record<string, unknown> }) => {
        payloads.push(s.payload);
        return { data: { decisions: [], choices: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const options = ["Canada +1", "Cape Verde +238"];
    await mapFields(ctx, { fields: [field("a", { options })], profile: emptyProfile(), documents: [], job: null });
    await chooseOptions(
      ctx,
      [{ fieldId: "b", question: "q", intendedAnswer: "Canada", options, multiple: false }],
      emptyProfile(),
    );
    const want = ["0: Canada +1", "1: Cape Verde +238"];
    expect((payloads[0].fields as FieldDescriptor[])[0].options).toEqual(want);
    expect((payloads.at(-1)!.items as { options: string[] }[])[0].options).toEqual(want);
  });

  it("leaves essay-only guidance out of mapping and option calls, keeping it for essays", async () => {
    const profiles: { essayGuidance?: object }[] = [];
    const gemini = {
      call: async (s: {
        context?: { profile?: { essayGuidance?: object } };
        payload: { fields?: FieldDescriptor[] };
      }) => {
        profiles.push(s.context?.profile ?? {});
        const decisions = (s.payload.fields ?? []).map((f) => ({ fieldId: f.id, action: "skip", confidence: "high" }));
        return { data: { decisions, choices: [], essays: [] }, usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    const ctx = { ai: gemini, settings: defaultSettings(), model: "m", fallback: null };
    const profile = emptyProfile();
    profile.essayGuidance = { ...profile.essayGuidance, aboutMe: "bio", tone: "warm", coverLetterTemplate: "Dear…" };
    await mapFields(ctx, { fields: [field("a")], profile, documents: [], job: null });
    const item = { fieldId: "b", question: "q", intendedAnswer: "x", options: ["x"], multiple: false };
    await chooseOptions(ctx, [item], profile);
    await draftEssays(ctx, [{ fieldId: "c", question: "Why us?", kind: "essay" }], profile, null);
    // The cover letter template only with cover letters, drafted apart from other essays.
    await draftEssays(
      ctx,
      [
        { fieldId: "d", question: "Why us?", kind: "essay" },
        { fieldId: "e", question: "Cover letter", kind: "cover_letter" },
      ],
      profile,
      null,
    );
    expect(profiles.map((p) => p.essayGuidance)).toEqual([
      { aboutMe: "bio" },
      { aboutMe: "bio" },
      { aboutMe: "bio", tone: "warm" },
      { aboutMe: "bio", tone: "warm", coverLetterTemplate: "Dear…" },
      { aboutMe: "bio", tone: "warm" },
    ]);
  });

  it("compactProfile drops empty values recursively", () => {
    expect(compactProfile({ a: "", b: [], c: {}, d: null, e: { f: "", g: "x" }, h: ["", "y"] })).toEqual({
      e: { g: "x" },
      h: ["y"],
    });
  });
});

describe("essay limits (§15)", () => {
  it("parses words and characters from label/hint and maxLength", () => {
    expect(parseEssayLimits("Why us? (max 200 words)")).toEqual({ maxWords: 200 });
    expect(parseEssayLimits("Tell us about you", "Up to 500 characters")).toEqual({ maxChars: 500 });
    expect(parseEssayLimits("Bio", "", 300)).toEqual({ maxChars: 300 });
    expect(parseEssayLimits("Bio 1000 chars", "", 300)).toEqual({ maxChars: 300 });
  });

  it("trims at the last sentence boundary within the limit", () => {
    const text = "One two three. Four five six seven. Eight nine ten eleven twelve.";
    expect(trimToLimits(text, { maxWords: 8 })).toBe("One two three. Four five six seven.");
    const t2 = trimToLimits(text, { maxChars: 40 });
    expect(t2).toBe("One two three. Four five six seven.");
    expect(t2.length).toBeLessThanOrEqual(40);
    expect(wordCount(trimToLimits(text, { maxWords: 3 }))).toBeLessThanOrEqual(3);
    expect(trimToLimits("short", { maxWords: 10, maxChars: 100 })).toBe("short");
  });

  it("strips markdown", () => {
    expect(stripMarkdown("## Title\n**Bold** and *it*\n- item\n[link](http://x)")).toBe(
      "Title\nBold and it\nitem\nlink",
    );
  });
});

describe("pickResume", () => {
  const doc = (id: string, label: string, extra: Partial<DocumentMeta> = {}): DocumentMeta => ({
    id,
    label,
    kind: "resume",
    fileName: `${id}.pdf`,
    mimeType: "application/pdf",
    size: 1,
    isPrimaryResume: false,
    uploadedAt: 0,
    ...extra,
  });
  const job = (jobTitle: string, text = ""): JobContext => ({
    url: "",
    title: "",
    company: "",
    jobTitle,
    text,
    capturedAt: 0,
  });
  const docs = [
    doc("swe", "Résumé - Software Engineer", { isPrimaryResume: true }),
    doc("data", "Data Science / ML"),
    doc("cl", "Data Science cover letter", { kind: "cover_letter" }),
  ];

  it("picks the label naming the job, else the primary résumé", () => {
    expect(pickResume(docs, job("Machine Learning Intern, Data Science"), {})).toBe("data");
    expect(pickResume(docs, job("Software Engineering Intern"), {})).toBe("swe");
    expect(pickResume(docs, job("Product Manager", "Own the roadmap with customers"), {})).toBe("swe");
    expect(pickResume(docs, null, {})).toBe("swe");
    expect(pickResume([docs[2]], job("Data Science"), {})).toBeNull();
  });

  it("tells same-title variants apart by what their contents don't share", () => {
    const shared =
      "Ada Lovelace. University of Waterloo, Computer Science. Git, Python, SQL. Software Engineer Intern.";
    const two = [
      doc("js", "Software Engineer - JavaScript", { isPrimaryResume: true }),
      doc("sys", "Software Engineer - Systems"),
    ];
    const texts = {
      js: `${shared} Built a React and TypeScript dashboard; Node.js APIs; CSS animations; Next.js.`,
      sys: `${shared} Wrote a Linux kernel driver in C++; lock-free queues; Rust; low-latency networking.`,
    };
    const swe = (text: string) => pickResume(two, job("Software Engineer", text), texts);
    expect(swe("Our frontend uses React, TypeScript and Node. Python and SQL a plus.")).toBe("js");
    expect(swe("Work on our storage engine in C++ on Linux; latency matters. Python and SQL a plus.")).toBe("sys");
    expect(swe("Python and SQL; you will work across the stack with a great team.")).toBe("js");
    // Without texts (a DOCX), the label still decides.
    expect(pickResume(two, job("Software Engineer", "Embedded systems, firmware"), {})).toBe("sys");
    // A label's one word used in passing doesn't outweigh the contents.
    expect(swe("React, TypeScript, CSS and Node. Design systems, payment systems, build systems.")).toBe("js");
  });

  it("lets a keyword label that clearly fits best outweigh incidental words in another résumé's text", () => {
    const four = [
      doc("product", "Product Manager, Product Owner, Product Strategy, Roadmap, Backlog, User Stories, Discovery, UX"),
      doc(
        "program",
        "Program Manager, Project Management, Governance, Risk, Milestones, Implementation, Deliverables",
        {
          isPrimaryResume: true,
        },
      ),
      doc("analyst", "Data Analyst, Business Intelligence, Reporting, Dashboards, SQL, Power BI, Tableau, Forecasting"),
      doc("people", "Operations Manager, Area Manager, Warehouse Manager, Logistics Manager, Workforce, Supervisor"),
    ];
    const shared =
      "Project management, program governance, risk, milestones, implementation, deliverables, operations.";
    const texts = {
      program: shared,
      analyst: shared,
      people: shared,
      product: `${shared} Employee groups, global retail customers, regional sales, technology solutions, quality, growth.`,
    };
    const pick = (title: string, text: string) => pickResume(four, job(title, text), texts);
    // Rapture's posting (#7), shortened.
    expect(
      pick(
        "Senior Operations Manager",
        "Responsible for the technical execution and project management of customer implementations across the region. " +
          "Oversee project plans, ensuring tasks, milestones, risks and issues are managed. Responsible for the " +
          "governance of the region and its deliverables. Work with sales on technology solutions for global retail " +
          "customers. Regional customers, quality, growth and every employee matter to our global retail business.",
      ),
    ).toBe("program");
    expect(pick("Product Manager", "Own the roadmap and backlog, run discovery, write user stories with UX.")).toBe(
      "product",
    );
    expect(pick("Data Analyst", "Build Tableau and Power BI dashboards, write SQL, own reporting.")).toBe("analyst");
    expect(pick("Warehouse Manager", "Lead supervisors, logistics and workforce planning.")).toBe("people");
    expect(pick("Nurse", "Care for patients.")).toBe("program");
  });
});

describe("Fill this field: the user's instruction", () => {
  const recorder = (reply: (s: { payload: Record<string, unknown> }) => unknown) => {
    const calls: { system: string; payload: Record<string, unknown> }[] = [];
    const gemini = {
      call: async (s: { system: string; payload: Record<string, unknown> }) => {
        calls.push(s);
        return { data: reply(s), usedModel: "m", keyLabel: "k" };
      },
    } as unknown as Gemini;
    return { calls, ctx: { ai: gemini, settings: defaultSettings(), model: "m", fallback: null } };
  };

  it("mapping: the AI answers as told, over local policies, the audit and profile checks", async () => {
    const f = field("y", { label: "How many years of experience do you have?", kind: "number" });
    const { calls, ctx } = recorder((s) => ({
      decisions: (s.payload.fields as FieldDescriptor[]).map((x) => ({
        fieldId: x.id,
        action: "fill",
        text: "5",
        confidence: "high",
      })),
    }));
    const input = { fields: [f], profile: emptyProfile(), documents: [], job: null };
    const told = await mapFields(ctx, { ...input, instruction: "Say 5 years" });
    expect(told.decisions[0]).toMatchObject({ action: "fill", text: "5" });
    expect(calls).toHaveLength(1); // no audit call
    expect(calls[0].system).toContain("CANDIDATE INSTRUCTION");
    expect(calls[0].payload.candidateInstruction).toBe("Say 5 years");
  });

  it("mapping: ordinary fills keep the prompt and payload unchanged", async () => {
    const { calls, ctx } = recorder(() => ({ decisions: [] }));
    await mapFields(ctx, { fields: [field("a")], profile: emptyProfile(), documents: [], job: null });
    expect(calls[0].system).not.toContain("CANDIDATE INSTRUCTION");
    expect(calls[0].payload).not.toHaveProperty("candidateInstruction");
  });

  it("essays: an instructed item is drafted alone, as told, with its current text", async () => {
    const { calls, ctx } = recorder((s) => ({
      essays: (s.payload.items as { fieldId: string }[]).map((i) => ({ fieldId: i.fieldId, text: "Short answer." })),
    }));
    const r = await draftEssays(
      ctx,
      [
        { fieldId: "a", question: "Why us?", kind: "essay" },
        { fieldId: "b", question: "Why this team?", kind: "essay", instruction: "Shorter", current: "Long draft." },
      ],
      emptyProfile(),
      null,
    );
    expect(r.map((e) => e.text)).toEqual(["Short answer.", "Short answer."]);
    expect(calls).toHaveLength(2);
    const plain = calls.find((c) => (c.payload.items as { fieldId: string }[])[0].fieldId === "a")!;
    const told = calls.find((c) => (c.payload.items as { fieldId: string }[])[0].fieldId === "b")!;
    expect(plain.system).not.toContain("CANDIDATE INSTRUCTION");
    expect(plain.payload.items).toEqual([expect.not.objectContaining({ candidateInstruction: expect.anything() })]);
    expect(told.system).toContain("CANDIDATE INSTRUCTION");
    expect(told.payload.items).toEqual([
      expect.objectContaining({ candidateInstruction: "Shorter", current: "Long draft." }),
    ]);
    expect(told.payload.items).toEqual([expect.not.objectContaining({ instruction: expect.anything() })]);
  });
});
