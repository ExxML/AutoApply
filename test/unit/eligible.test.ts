import { describe, expect, it } from "vitest";
import { doubtful, ineligible, questions, type Need, type Verdict } from "../../src/background/yolo/eligible";
import { NeedsZ } from "../../src/background/gemini/schemas";
import { ProfileSchema } from "../../src/shared/profileSchema";

const person = (o: { status?: string; other?: string; level?: string; grad?: string; clearance?: string } = {}) =>
  ProfileSchema.parse({
    workAuthorization: {
      entries: [
        { country: "Canada", authorized: "yes", status: "Citizen" },
        { country: "United States", authorized: "no", status: o.status ?? "None" },
      ],
      securityClearance: o.clearance ?? "None",
      noOtherCitizenship: o.other ?? "yes",
    },
    education: [{ degreeLevel: o.level ?? "bachelor", expectedGraduation: o.grad ?? "2038-05" }],
  });

/** What is decided when the AI reads the posting's one picked sentence as `need`. */
const skip = (text: string, need: Partial<Need> & Pick<Need, "kind">, p = person()) => {
  const q = questions(text, p, false);
  return q ? ineligible(q, { needs: [{ i: 0, firm: true, ...need }] }, text, p) : "";
};
const US = { kind: "citizenship" as const, countries: ["United States"] };

describe("eligibility", () => {
  it("skips a plain requirement the Profile doesn't meet, quoting it", () => {
    expect(skip("Build maps. Applicants must be U.S. citizens.", US)).toBe(
      "Needs a citizenship you don't have: “Applicants must be U.S. citizens.”",
    );
    expect(skip("U.S. persons only.", { ...US, residents: true })).toMatch(/^Needs a citizenship/);
    expect(skip("Active Secret clearance required.", { kind: "clearance", held: true })).toMatch(/^Needs a security/);
    expect(skip("Must be pursuing a PhD in Physics.", { kind: "degree", levels: ["doctorate"] })).toMatch(/^Needs a higher degree/); // prettier-ignore
    expect(skip("Must graduate by June 2037.", { kind: "graduation", from: "", to: "2037-06" })).toMatch(/^Your graduation date/); // prettier-ignore
  });

  it.each([
    // The user's own examples.
    "Applicants from Iran are not eligible to apply.",
    "This job could lead to a senior manager position in the future.",
    "We do not sponsor visas.",
    "You must be authorized to work in the United States without sponsorship.",
    "We hire regardless of race, religion, citizenship or disability.",
    "Contoso is an equal opportunity employer: citizenship status is never considered.",
    "U.S. citizenship is preferred.",
    "Must be able to obtain a security clearance.",
    "A Master's degree is a plus.",
    "Pursuing a Bachelor's, Master's or PhD in Computer Science.",
    "Graduating between December 2037 and June 2038.",
    "Experience with MS Office.",
  ])("asks nothing about “%s”", (s) => {
    const picked = questions(s, person(), false)?.sentences ?? [];
    // One rule may let the AI read it; then a reading that isn't a requirement of these kinds decides nothing.
    if (/Iran/.test(s)) expect(skip(s, { kind: "citizenship", countries: ["Iran"], firm: false })).toBe("");
    else expect(picked).toEqual([]);
  });

  it("applies whenever the reading leaves a doubt", () => {
    const s = "Applicants must be U.S. citizens.";
    for (const need of [
      { ...US, firm: false },
      { ...US, authorized: true },
      { ...US, countries: [] },
      { ...US, countries: ["Canada", "United States"] },
      { ...US, countries: undefined },
      { ...US, i: 7 },
      // Read as something its words don't say.
      { kind: "degree" as const, levels: ["doctorate"] },
    ])
      expect(skip(s, need)).toBe("");
    // The employer sponsors after all.
    expect(skip(`${s} Visa sponsorship is available for this role.`, US)).toBe("");
    expect(skip(`${s} Visa sponsorship is not available.`, US)).toMatch(/^Needs a citizenship/);
    // Its words name another way in, whatever the reading says.
    expect(skip("You are a US citizen, have your green card or a long-term visa.", US)).toBe("");
    expect(skip("Must be a U.S. person; we do not provide visa sponsorship.", { ...US, residents: true })).toMatch(/^Needs/); // prettier-ignore
    expect(skip("Master's students.", { kind: "degree", levels: ["graduate"] })).toBe("");
    // A few months off isn't a no.
    expect(skip("Must graduate by February 2038, class of 2037.", { kind: "graduation", to: "2038-02" })).toBe("");
  });

  it("believes another line of the posting that takes the candidate", () => {
    const degree = { kind: "degree" as const, levels: ["master", "doctorate"] };
    const s = "Pursuing a Master’s or PhD in Physics.";
    expect(skip(s, degree)).toMatch(/^Needs a higher degree/);
    for (const more of [
      "We welcome education levels from Bachelor’s to PhD.",
      "Undergrads with strong projects may apply.",
      "Pay: BS $40/hour, MS $50/hour.",
    ])
      // prettier-ignore
      expect([more, skip(`${s}\n${more}`, degree)]).toEqual([more, ""]);
    for (const more of ["International students on CPT are welcome.", "Relocation help, including visa sponsorship."])
      expect([more, skip(`Applicants must be U.S. citizens.\n${more}`, US)]).toEqual([more, ""]);
    // Only possible, or for some.
    expect(skip("You may be ineligible if you do not hold U.S. citizenship.", US)).toBe("");
    expect(skip("This position may require access to export-controlled data.\nOnly U.S. persons qualify.", US)).toBe(
      "",
    );
    expect(skip("Enrolled in or intent to enroll in a technical MS or PhD program.", degree)).toBe("");
    const by = { kind: "graduation" as const, to: "2037-06" };
    expect(skip("Must graduate by June 2037.\nFor the fall start, class of 2038.", by)).toBe("");
  });

  it("counts nothing under a heading for what is only wished for", () => {
    const phd = { kind: "degree" as const, levels: ["master", "doctorate"] };
    const s = "Advanced degree (Master’s, PhD) in computer engineering";
    for (const head of [
      "Nice to Have:",
      "Preferred Qualifications",
      "PREFERRED SKILLS AND EXPERIENCE:",
      "Bonus Points:",
      "What We’d Love:",
      "Even Better If...",
      "IDEAL ATTRIBUTES",
    ])
      // prettier-ignore
      expect([head, skip(`Basic Qualifications:\n• C++\n${head}\n• Rust\n• ${s}`, phd)]).toEqual([head, ""]);
    // Run together, as some pages' text comes.
    expect(skip(`Basic Qualifications: C++. Nice to Have: Rust. ${s}. Benefits: lunch.`, phd)).toBe("");
    // Until the next heading.
    expect(skip(`Nice to Have:\n• Rust\nRequirements:\n• ${s}`, phd)).toMatch(/^Needs a higher degree/);
  });

  it("reads a rule that names the U.S. whole, to its other way in", () => {
    const itar = "To conform to U.S. Government export regulations, applicant must be a U.S. citizen, lawful permanent resident of the U.S., or be eligible to obtain the required authorizations from the U.S. Department of State."; // prettier-ignore
    expect(questions(itar, person(), false)).toBeNull();
    expect(questions(itar.replace(", or be", "; or be"), person(), false)).toBeNull();
    expect(questions(itar.replace(/, or be eligible.*/, "."), person(), false)?.sentences).toEqual([
      itar.replace(/, or be eligible.*/, "."),
    ]);
  });

  it("never holds a blank Profile field, or one that fits, against the job", () => {
    const s = "Applicants must be U.S. citizens.";
    expect(skip(s, US, person({ status: "Citizen" }))).toBe("");
    expect(skip(s, US, person({ status: "", other: "" }))).toBe("");
    expect(skip(s, US, person({ status: "Permanent resident" }))).toMatch(/^Needs/);
    expect(skip(s, { ...US, residents: true }, person({ status: "Permanent resident" }))).toBe("");
    // Another country it doesn't list, with nothing said of other citizenships.
    const uk = { ...US, countries: ["United Kingdom"] };
    expect(skip("UK citizens only.", uk, person({ other: "" }))).toBe("");
    expect(skip("UK citizens only.", uk)).toMatch(/^Needs/);
    const held = { kind: "clearance" as const, held: true };
    expect(skip("Active Secret clearance required.", held, person({ clearance: "" }))).toBe("");
    expect(skip("Must be pursuing a PhD.", { kind: "degree", levels: ["doctorate"] }, person({ level: "" }))).toBe("");
    expect(skip("Must be pursuing a PhD.", { kind: "degree", levels: ["doctorate"] }, person({ level: "doctorate" }))).toBe(""); // prettier-ignore
    expect(skip("Must graduate by June 2037.", { kind: "graduation", to: "2037-06" }, person({ grad: "" }))).toBe("");
  });

  it("judges the role only of a job whose title was unsure, on words the posting has", () => {
    const text = "Engineering Intern\nYou will inspect bridges and draw reinforced concrete with our civil team.";
    const say = (v: Partial<Verdict>, maybe = true) => {
      const q = questions(text, person(), maybe);
      return q ? ineligible(q, { needs: [], role: "field", ...v }, text, person(), "Engineering Intern") : null;
    };
    expect(say({ quote: "inspect bridges and draw reinforced concrete" })).toMatch(/^Another kind of job/);
    expect(say({ quote: "sell insurance to customers" })).toBe("");
    expect(say({ quote: "" })).toBe("");
    // An internship by its title isn't another level, and software in the proof isn't another field.
    expect(say({ role: "level", quote: "inspect bridges and draw reinforced concrete" })).toBe("");
    expect(say({ role: "unsure", quote: "inspect bridges and draw reinforced concrete" })).toBe("");
    // A clear title: nothing to ask, so no AI call.
    expect(say({ quote: "inspect bridges" }, false)).toBeNull();
  });

  it("gives the AI the whole posting of a job whose title was unsure, however late its duties come", () => {
    const text = `${"We are a company with a long history. ".repeat(150)}You will inspect bridges.`;
    expect(questions(text, person(), true)?.posting).toBe(text);
    expect(questions(`${text} Applicants must be U.S. citizens.`, person(), false)?.posting).toBe("");
  });

  it("is in doubt only of a maybe the AI answered for, with a posting to read", () => {
    const text = "You will join one of our many teams and learn how we work. ".repeat(5);
    const doubt = (role?: Verdict["role"], maybe = true, t = text) =>
      doubtful(questions(`Applicants must be U.S. citizens. ${t}`, person(), maybe)!, { needs: [], role }, t);
    expect((["unsure", "field", "level"] as const).map((r) => doubt(r))).toEqual([true, true, true]);
    expect(doubt("same")).toBe(false);
    expect(doubt(undefined)).toBe(false);
    expect(doubt("unsure", false)).toBe(false);
    expect(doubt("unsure", true, "Loading…")).toBe(false);
  });

  it("reads the AI's reply with parts left out or null", () => {
    expect(NeedsZ.parse({ needs: [{ i: 0, kind: "citizenship", firm: true, countries: null }] })).toEqual({
      needs: [{ i: 0, kind: "citizenship", firm: true, countries: null }],
      quote: "",
    });
    // No answer, or none we know, isn't "unsure", which can skip a job.
    expect(NeedsZ.parse({ needs: [], role: "maybe" }).role).toBeUndefined();
  });
});
