import { beforeAll, describe, expect, it } from "vitest";
import { localMatch, localMatchAll } from "../../src/content/match/localMatch";
import {
  deterministicValue,
  formatPhone,
  inEntry,
  matchLearned,
  misparsed,
  shoutedName,
} from "../../src/content/match/deterministic";
import { byExample, byPattern, fillText, fitLength, formatDateFor } from "../../src/content/fill/native";
import { sameValue } from "../../src/content/fill/verify";
import { emptyProfile } from "../../src/shared/profileSchema";
import type { FieldDescriptor } from "../../src/shared/types";
import type { FieldHandle } from "../../src/content/scan/fields";
import { stubLayout } from "./dom";

beforeAll(stubLayout);

describe("localMatch (§13.3)", () => {
  it("matches a language its option qualifies, and a proficiency level the scale doesn't word", () => {
    // SuccessFactors (Primatech): "Mandarin" is listed as "Chinese (Mandarin)"; Level runs Basic … Fluent, no "Native".
    expect(localMatch("Mandarin", ["Chinese (Cantonese)", "Chinese (Mandarin)", "English"])).toBe(1);
    expect(localMatch("Mandarin", ["Chinese (Mandarin)", "Mandarin (Simplified)"])).toBe(0);
    const level = ["Basic", "Lower Intermediate", "Intermediate", "Advanced", "Fluent"];
    expect(localMatch("Native", level)).toBe(4);
    expect(localMatch("Conversational", level)).toBe(2);
    expect(localMatch("Advanced", ["Native or bilingual", "Full professional", "Limited working"])).toBe(1);
    // The highest offered at or below the level, never above it.
    expect(localMatch("Native", ["Beginner", "Intermediate"])).toBe(1);
    expect(localMatch("Basic", ["Intermediate", "Fluent"])).toBeNull();
    // Not a scale, or not a level: unchanged.
    expect(localMatch("Native", ["Native", "1 year", "3 years"])).toBe(0);
    expect(localMatch("Fluent", ["Yes", "No"])).toBeNull();
  });
  it("matches a degree to its level on a list of bare levels (SuccessFactors' Degree)", () => {
    const levels = ["No Selection", "Associates", "Bachelors", "Doctorate", "GED", "High School Diploma", "Masters"];
    expect(localMatch("Bachelor of Science", levels)).toBe(2);
    expect(localMatch("Master of Engineering", levels)).toBe(6);
    expect(localMatch("Bachelor of Science", ["Associates", "Associates", "Bachelors", "Bachelors", "Masters"])).toBe(
      2,
    );
    expect(localMatch("Bachelor of Science", ["Associates", "Bachelors", "Bachelor's Degree"])).toBeNull();
    expect(localMatch("Bachelor of Science", ["Associate Degree", "Bachelor's Degree", "Master's Degree"])).toBe(1);
    // Named degrees, or no scale: the AI's to choose.
    expect(localMatch("Bachelor of Science", ["Bachelor of Arts", "Master of Science"])).toBeNull();
    expect(localMatch("Bachelor of Science", ["Bachelors", "Other"])).toBeNull();
  });
  it("matches Yes to a list offering only an assent (SuccessFactors' acknowledgement)", () => {
    expect(localMatch("Yes", ["I Understand", "I Understand"])).toBe(0);
    expect(localMatch("Yes", ["I agree"])).toBe(0);
    expect(localMatch("No", ["I Understand"])).toBeNull();
    expect(localMatch("Yes", ["I agree", "I do not agree"])).toBeNull();
  });
  it("matches a bare Yes or No to the one option starting so, never a country", () => {
    expect(localMatch("No", ["Yes, I was referred", "No, I applied directly"])).toBe(1);
    expect(localMatch("Yes", ["Yes, I am authorized", "No"])).toBe(0);
    expect(localMatch("No", ["Yes", "No", "No, but I know someone here"])).toBe(1);
    expect(localMatch("No", ["Yes", "No, not yet", "No, never"])).toBeNull();
    expect(localMatch("No", ["Norway", "Sweden"])).toBeNull();
    expect(localMatch("No", ["None", "Not sure"])).toBeNull();
  });
  it("matches an option worded with a leading 'The' (Humongous's Workday schools)", () => {
    const schools = ["The Massachusetts Institute of Technology", "Massachusetts Northern Institute of Technology"];
    expect(localMatch("Massachusetts Institute of Technology", schools)).toBe(0);
    expect(localMatch("The Massachusetts Institute of Technology", ["Massachusetts Institute of Technology"])).toBe(0);
    // Both wordings listed: the exact one; two bare matches: none.
    expect(localMatch("University of Toronto", ["The University of Toronto", "University of Toronto"])).toBe(1);
    expect(localMatch("Other", ["The Other", "the other"])).toBeNull();
  });
  it("returns null for the relocation trap — that goes to the AI", () => {
    expect(localMatch("yes", ["I am willing to relocate", "I am not willing to relocate"])).toBeNull();
    expect(localMatch("Yes", ["I will not require sponsorship", "I will require sponsorship"])).toBeNull();
  });
  it("matches exact normalized text, only when unique", () => {
    expect(localMatch("yes", ["Yes", "No"])).toBe(0);
    expect(localMatch("  NO!", ["Yes", "No"])).toBe(1);
    expect(localMatch("Yes", ["Yes", "yes"])).toBeNull();
  });
  it("matches country and region aliases", () => {
    expect(localMatch("USA", ["Canada", "United States", "Mexico"])).toBe(1);
    expect(localMatch("BC", ["Alberta", "British Columbia", "Ontario"])).toBe(1);
    expect(localMatch("Canada", ["CA", "US"])).toBe(0);
  });
  it("never resolves yes/no to a country code", () => {
    expect(localMatch("No", ["Norway", "Sweden"])).toBeNull();
  });
  it("matches numeric and date equivalents", () => {
    expect(localMatch("2027", ["2026", "2027", "2028"])).toBe(1);
    expect(localMatch("May 2027", ["2027-04", "2027-05"])).toBe(1);
    expect(localMatch("2027-05", ["April 2027", "May 2027"])).toBe(1);
  });
  it("matches a number to the one range holding it (Oracle's salary expectations)", () => {
    const pay = ["$30,000 - $40,000", "$40,001 - $50,000", "$50,001 - $60,000", ">$200,000"];
    expect(localMatch("41600", pay)).toBe(1);
    expect(localMatch("$50,000", pay)).toBe(1);
    expect(localMatch("250000", pay)).toBeNull();
    expect(localMatch("5", ["0-5 years", "5-10 years"])).toBeNull();
    expect(localMatch("Python 3", ["1 - 5"])).toBeNull();
  });
  it("never does substring or fuzzy matching", () => {
    expect(localMatch("relocate", ["I am willing to relocate"])).toBeNull();
    expect(localMatch("Python", ["Python 3", "Java"])).toBeNull();
  });
  it("multi-value answers need every part to match", () => {
    expect(localMatchAll("Python | Go", ["Go", "Python", "Rust"])).toEqual([1, 0]);
    expect(localMatchAll("Python | Zig", ["Go", "Python"])).toBeNull();
  });
});

const f = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  id: "f1",
  kind: "text",
  label,
  required: false,
  optionsKnown: true,
  ...extra,
});

describe("phone verification", () => {
  it("accepts a phone shown without the country code a picker took over (Workable)", () => {
    expect(sameValue("+1 6045550142", "604-555-0142", "digits")).toBe(true);
    expect(sameValue("+1 6045550142", "(604) 555-0142", "digits")).toBe(true);
    expect(sameValue("+1 6045550142", "555-0142", "digits")).toBe(false);
    expect(sameValue("+1 6045550142", "+1 6045550143", "digits")).toBe(false);
  });
});

describe("deterministic matching (§13.2)", () => {
  const p = emptyProfile().personal;
  Object.assign(p, { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
  p.phone = { countryCode: "+1", number: "6045551234", type: "mobile" };
  p.address.region = "British Columbia";
  p.address.regionCode = "BC";
  p.links.linkedin = "https://linkedin.com/in/ada";

  it("knows a contact box a résumé parser got wrong (Paylocity), not one worded another way or a job's own", () => {
    const address = { ...p.address, city: "London" };
    const wrong = (label: string, currentValue: string, section?: string) =>
      misparsed(f(label, { currentValue, section }), { ...p, address });
    expect(wrong("Email Address", `other-${p.email}`)).toBe(true);
    expect(wrong("Email Address", p.email)).toBe(false);
    expect(wrong("Locality", "Elsewhere")).toBe(true);
    expect(wrong("Locality", address.city)).toBe(false);
    expect(wrong("Administrative Area", address.regionCode)).toBe(false);
    expect(wrong("City", "Elsewhere", "Work Experience 1")).toBe(false);
    expect(wrong("First Name", "Someone")).toBe(false);
  });

  it("recognizes the profile's name in the capitals a résumé parser wrote (Workday)", () => {
    const shout = (label: string, currentValue: string) => shoutedName(f(label, { currentValue }), p);
    expect(shout("Given Name(s)", "ADA")).toBe(true);
    expect(shout("Family Name", " LOVELACE ")).toBe(true);
    expect(shout("Full name", "ADA LOVELACE")).toBe(true);
    // Already fine, someone else's name, or not a name.
    expect(shout("Given Name(s)", "Ada")).toBe(false);
    expect(shout("Given Name(s)", "AUGUSTA")).toBe(false);
    expect(shout("City", "ADA")).toBe(false);
    // A profile in capitals is what the person chose.
    const caps = { ...p, firstName: "ADA" };
    expect(shoutedName(f("First name", { currentValue: "ADA" }), caps)).toBe(false);
  });

  it("maps autocomplete tokens", () => {
    expect(deterministicValue(f("Given", { autocomplete: "given-name" }), p)?.value).toBe("Ada");
    // Someone else's.
    expect(deterministicValue(f("Supervisor's Phone Number"), p)).toBeNull();
    expect(deterministicValue(f("What's their name or email address?"), p)).toBeNull();
    expect(deterministicValue(f("x", { autocomplete: "section-a shipping family-name" }), p)?.value).toBe("Lovelace");
    expect(deterministicValue(f("x", { autocomplete: "address-level1", maxLength: 2 }), p)?.value).toBe("BC");
    expect(deterministicValue(f("x", { autocomplete: "tel", kind: "tel" }), p)?.value).toBe("6045551234");
  });
  it("reads which link a url box asks from its label", () => {
    const links = { linkedin: "https://linkedin.com/in/ada", github: "https://github.com/ada", other: [] };
    const q = { ...p, links: { ...p.links, ...links, portfolio: "", website: "" } };
    const url = (label: string) => deterministicValue(f(label, { autocomplete: "url" }), q)?.value;
    // Ewing's got the LinkedIn address.
    expect(url("Github Profile Link")).toBe("https://github.com/ada");
    expect(url("LinkedIn")).toBe("https://linkedin.com/in/ada");
    expect(url("Link")).toBe("https://linkedin.com/in/ada");
    expect(url("Twitter URL")).toBeUndefined();
  });
  it("reads a bare Address as the street when the form asks the city apart", () => {
    const q = structuredClone(p);
    q.address.line1 = "1234 56 Street";
    expect(deterministicValue(f("Address"), q, true)?.value).toBe("1234 56 Street");
    expect(deterministicValue(f("Address"), q)).toBeNull();
  });
  it("leaves a work or education entry's own place to its entry", () => {
    const q = structuredClone(p);
    q.address.city = "Nelson";
    expect(deterministicValue(f("City"), q)?.value).toBe("Nelson");
    expect(deterministicValue(f("Location", { section: "Work Experience 1" }), q)).toBeNull();
    expect(deterministicValue(f("City", { section: "Education 1" }), q)).toBeNull();
    // Under a heading only so worded, with no school or job beside it: the candidate's own (Nova Scotia's form).
    const street = f("Street and House Number", { section: "Education" });
    const school = f("School", { section: "Education" });
    expect(inEntry(street, [street, f("Postal/Zip Code", { section: "Education" })])).toBe(false);
    expect(inEntry(street, [street, school])).toBe(true);
    expect(inEntry(f("City", { section: "Education 1" }), [])).toBe(true);
    const home = { ...q, address: { ...q.address, line1: "1 Main Street" } };
    expect(deterministicValue(street, home, true, false)?.value).toBe("1 Main Street");
    expect(deterministicValue(street, home, true, true)).toBeNull();
    expect(deterministicValue(f("First Name", { section: "Work Experience 1" }), q)?.value).toBe("Ada");
  });
  it("adds the country code only when the phone box shows one", () => {
    const tel = (extra: Partial<FieldDescriptor>) =>
      deterministicValue(f("Phone", { kind: "tel", ...extra }), p)?.value;
    expect(tel({})).toBe("6045551234");
    expect(tel({ placeholder: "+47 40 61 23 45" })).toBe("+1 6045551234"); // Teamtailor
    expect(tel({ currentValue: "+31" })).toBe("+1 6045551234"); // Recruitee seeds the dial code
  });
  it("signs a signature box with the full name, not the surname it mentions (Uroboros)", () => {
    const sig = "Electronic Signature : Please sign with your full name (first name and last name or surname)";
    expect(deterministicValue(f(sig), p)?.value).toBe("Ada Lovelace");
    expect(deterministicValue(f("Surname"), p)?.value).toBe("Lovelace");
    expect(deterministicValue(f("Signature Date"), p)).toBeNull();
  });
  it("leaves a phone extension empty, not the phone number", () => {
    for (const label of ["Phone Extension", "Phone ext.", "Extension"])
      expect(deterministicValue(f(label), p)?.value).toBe("");
    expect(deterministicValue(f("x", { autocomplete: "tel-extension", kind: "tel" }), p)?.value).toBe("");
    expect(deterministicValue(f("Mobile phone"), p)?.value).toBe("6045551234");
  });
  it("maps unambiguous label regexes", () => {
    expect(deterministicValue(f("First name"), p)).toEqual({ value: "Ada", path: "personal.firstName" });
    expect(deterministicValue(f("Full name"), p)?.value).toBe("Ada Lovelace");
    expect(deterministicValue(f("First and Last Name"), { ...p, middleName: "King" })?.value).toBe("Ada Lovelace");
    // Cloudflare: a required "Legal Name (if different than above)" got skipped by the AI.
    expect(deterministicValue(f("Legal Name (if different than above)"), { ...p, middleName: "King" })?.value).toBe(
      "Ada King Lovelace",
    );
    expect(deterministicValue(f("Legal First and Last Name"), { ...p, middleName: "King" })?.value).toBe(
      "Ada Lovelace",
    );
    // Asked whole: with the middle name, and the preferred one with the last name.
    expect(deterministicValue(f("Legal Full Name"), { ...p, middleName: "King" })?.value).toBe("Ada King Lovelace");
    expect(deterministicValue(f("Preferred Full Name"), { ...p, preferredName: "Addie" })?.value).toBe(
      "Addie Lovelace",
    );
    expect(deterministicValue(f("Preferred Name"), { ...p, preferredName: "Addie" })?.value).toBe("Addie");
    expect(deterministicValue(f("Legal First Name"), p)?.value).toBe("Ada");
    expect(deterministicValue(f("Legal Last Name"), p)?.value).toBe("Lovelace");
    expect(deterministicValue(f("Email address", { kind: "email" }), p)?.value).toBe("ada@example.com");
    expect(deterministicValue(f("university email", { kind: "email" }), p)).toBeNull();
    // Zetatech: an "Alternate Email" got the same address again; nor is a contact's email or phone the applicant's.
    for (const label of ["Alternate Email", "Secondary phone number", "Emergency contact phone", "Referrer's email"])
      expect(deterministicValue(f(label), p)).toBeNull();
    expect(deterministicValue(f("ESignature"), p)?.value).toBe("Ada Lovelace"); // Neo Umbrella: got a made-up password
    // Nor are those under a heading about someone else (Petrochem's two references).
    for (const section of ["Internship | Reference 1", "References", "Emergency Contact"])
      for (const label of ["Full Name", "Email", "Phone (XXX-XXX-XXXX)"])
        expect(deterministicValue(f(label, { section, autocomplete: "email" }), p), section + label).toBeNull();
    expect(deterministicValue(f("Email", { section: "Reference number: 12345" }), p)?.value).toBe("ada@example.com");
    // Nor when the box's autocomplete says "tel" (UKG); an optional home line isn't the mobile's (Alpine Ski).
    const tel = (label: string, extra = {}) => f(label, { kind: "tel", autocomplete: "tel", ...extra });
    const mobile = { ...p, phone: { ...p.phone, type: "mobile" as const } };
    expect(deterministicValue(tel("Primary telephone"), mobile)).not.toBeNull();
    expect(deterministicValue(tel("Secondary telephone"), mobile)).toBeNull();
    expect(deterministicValue(tel("Home phone number"), mobile)).toBeNull();
    expect(deterministicValue(tel("Home phone number", { required: true }), mobile)).not.toBeNull();
    expect(deterministicValue(tel("Home or mobile phone"), mobile)).not.toBeNull();
    expect(deterministicValue(f("Email Address (Primary)"), p)?.value).toBe("ada@example.com");
    expect(deterministicValue(f("LinkedIn profile"), p)?.value).toBe("https://linkedin.com/in/ada");
    expect(deterministicValue(f("Province / State"), p)?.value).toBe("British Columbia");
    expect(deterministicValue(f("What state do you live in?"), p)?.value).toBe("British Columbia");
    expect(deterministicValue(f("Please state your expected salary"), p)).toBeNull();
    expect(deterministicValue(f("Please state your full legal name"), { ...p, middleName: "King" })?.value).toBe(
      "Ada King Lovelace",
    );
    // Lever: "Name Pronunciation | How do you pronounce your name?" is not a pronouns question.
    expect(deterministicValue(f("Name Pronunciation | How do you pronounce your name?"), p)).toBeNull();
    expect(deterministicValue(f("Please write out how your name is pronounced phonetically."), p)).toBeNull();
    // Stripe: a Canadian resident must not answer a US-only question with their province.
    expect(deterministicValue(f("If located in the US, in what city and state do you reside?"), p)).toBeNull();
    const zip = 'Zip Code / Postal Code (Non-U.S. based candidates, please enter "00000")';
    expect(deterministicValue(f(zip), p)).toBeNull();
    expect(deterministicValue(f("Zip Code / Postal Code"), p)?.path).toBe("personal.address.postalCode");
  });
  it("answers city and location typeaheads with the full place, searched by city", () => {
    const q = { ...p, address: { ...p.address, city: "Nelson", region: "British Columbia", country: "Canada" } };
    const loc = { value: "Nelson, British Columbia, Canada", path: "personal.address.city + region + country" };
    expect(deterministicValue(f("Current Location", { kind: "typeahead" }), q)).toEqual({ ...loc, query: "Nelson" });
    expect(deterministicValue(f("City", { kind: "typeahead" }), q)).toEqual({ ...loc, query: "Nelson" });
    expect(deterministicValue(f("Location (City)"), q)?.value).toBe(loc.value);
    const confirm =
      "Can you please confirm your current location? Note: the successful individual must be based in Poland.";
    expect(deterministicValue(f(confirm), q)?.value).toBe(loc.value);
    expect(deterministicValue(f("Is your current location in the US?"), q)).toBeNull();
    const search = { kind: "dropdown" as const, optionsKnown: false };
    expect(deterministicValue(f("Location (City)", search), q)).toEqual({ ...loc, query: "Nelson" });
    expect(deterministicValue(f("Location", { kind: "dropdown", options: ["Vancouver"] }), q)).toBeNull();
    const bc = { value: "British Columbia", path: "personal.address.region", query: "British Columbia" };
    expect(deterministicValue(f("County / State", { kind: "typeahead" }), q)).toEqual(bc);
    expect(deterministicValue(f("Which province do you want to work in?", { kind: "typeahead" }), q)).toBeNull();
    expect(deterministicValue(f("Office location", { kind: "typeahead" }), q)).toBeNull();
    expect(deterministicValue(f("School", { kind: "typeahead" }), q)).toBeNull();
    // A job's own location (Aperture' Workday "Work Experience 1") is not the home address.
    expect(deterministicValue(f("Location", { section: "Work Experience 1" }), q)).toBeNull();
    expect(deterministicValue(f("City", { section: "Education", autocomplete: "address-level2" }), q)).toBeNull();
  });
  it("answers a location asked by its parts with the home address", () => {
    const q = { ...p, address: { ...p.address, city: "Nelson", region: "British Columbia", country: "Canada" } };
    const path = "personal.address.city + region + country";
    const whole = "Nelson, British Columbia, Canada";
    const list = { kind: "typeahead" as const };
    for (const label of [
      "Location (City, State, Country)",
      "Current Location (City, Province/State, Country)",
      "Location (City, State, and Country)",
    ]) {
      expect(deterministicValue(f(label, list), q), label).toEqual({ value: whole, path, query: "Nelson" });
      expect(deterministicValue(f(label), q), label).toEqual({ value: whole, path });
    }
    // No country asked: none typed in a box, though a list is still searched for the whole place.
    expect(deterministicValue(f("Location (City/State)"), q)?.value).toBe("Nelson, British Columbia");
    expect(deterministicValue(f("Location (City/State)", list), q)?.value).toBe(whole);
    expect(deterministicValue(f("Location (City, Country)"), q)?.value).toBe("Nelson, Canada");
    // A job's or school's own place, a wanted one, and a list already read are not this question.
    for (const section of ["Work Experience 1", "Education 1"])
      expect(deterministicValue(f("Location (City, State)", { section }), q), section).toBeNull();
    for (const label of [
      "Preferred Location (City, State)",
      "Office Location (City, State, Country)",
      "Location Desired (City, State)",
      "Job Location (City, State)",
      "Is your location (city, state) in the US?",
    ])
      expect(deterministicValue(f(label), q), label).toBeNull();
    const read = { kind: "dropdown" as const, optionsKnown: true, options: ["Nelson"] };
    expect(deterministicValue(f("Location (City, State)", read), q)).toBeNull();
  });
  it("returns empty values for recognized fields unset in the profile", () => {
    expect(deterministicValue(f("GitHub"), p)).toEqual({ value: "", path: "personal.links.github" });
    expect(deterministicValue(f("Address 1"), p)).toEqual({ value: "", path: "personal.address.line1" });
    expect(deterministicValue(f("Phone", { kind: "tel" }), { ...p, phone: { ...p.phone, number: "" } })?.value).toBe(
      "",
    );
  });
  it("skips ambiguous labels and non-text kinds", () => {
    expect(deterministicValue(f("City, State"), p)).toBeNull();
    const home = { ...p, address: { ...p.address, city: "Nelson", country: "Canada" } };
    expect(deterministicValue(f("Where is your permanent (City, Country) work location?"), home)?.value).toBe(
      "Nelson, Canada",
    );
    expect(deterministicValue(f("Please indicate your current city, state, and country."), p)).toBeNull();
    expect(deterministicValue(f("Personal statement", { kind: "textarea" }), p)).toBeNull();
    expect(deterministicValue(f("First name", { kind: "select" }), p)).toBeNull();
  });
  it("formats phones per the placeholder", () => {
    expect(deterministicValue(f("Phone", { kind: "tel", placeholder: "(555) 555-5555" }), p)?.value).toBe(
      "(604) 555-1234",
    );
    expect(formatPhone("+1 604 555 1234", "###-###-####")).toBe("604-555-1234");
    expect(formatPhone("6045551234", "Phone")).toBe("6045551234");
    expect(formatPhone("6045550142", "+47 40 61 23 45")).toBe("6045550142");
  });
  it("matches learned answers by normalized question and compatible kind", () => {
    const learned = [
      {
        id: "1",
        question: "Are you 18+?",
        normalizedQuestion: "are you 18+",
        kind: "radio_group" as const,
        answer: "Yes",
      },
    ];
    expect(matchLearned(f("Are you 18+ ?", { kind: "select" }), learned)?.id).toBe("1");
    expect(matchLearned(f("Are you 18+?", { kind: "text" }), learned)).toBeNull();
  });
});

describe("fill formatting (§14.2, §14.3)", () => {
  const input = (type: string, placeholder = "") =>
    Object.assign(document.createElement("input"), { type, placeholder });
  it("converts ISO dates to input types and placeholder formats", () => {
    expect(formatDateFor(input("date"), "2027-05")).toBe("2027-05-01");
    expect(formatDateFor(input("month"), "05/2027")).toBe("2027-05");
    expect(formatDateFor(input("text", "MM/DD/YYYY"), "2027-05-03")).toBe("05/03/2027");
    expect(formatDateFor(input("text", "dd/mm/yyyy"), "03/05/2027")).toBe("03/05/2027");
    expect(formatDateFor(input("text", "dd/mm/yyyy"), "05/23/2027")).toBe("23/05/2027");
    expect(formatDateFor(input("text", "dd/mm/yyyy"), "2027-05-03")).toBe("03/05/2027");
    expect(formatDateFor(input("text", "DD-MM-YYYY"), "2027-05-03")).toBe("03-05-2027");
    expect(formatDateFor(input("text", "MM/YYYY"), "2027-05")).toBe("05/2027");
    expect(formatDateFor(input("text"), "2027-05-03")).toBe("2027-05-03");
    // react-datepicker (Ashby) reads ISO as UTC (a day early in the Americas): use its MM/DD/YYYY default.
    const wrap = document.createElement("div");
    wrap.className = "react-datepicker__input-container";
    const picker = wrap.appendChild(input("text", "Pick date..."));
    expect(formatDateFor(picker, "2028-05")).toBe("05/01/2028");
    // Cornerstone's bare box beside a calendar icon wants US dates too.
    const box = document.createElement("div");
    const csod = box.appendChild(input("text"));
    box.appendChild(document.createElement("span")).className = "p-calendar p-icon-calendar";
    expect(formatDateFor(csod, "2027-01-01")).toBe("01/01/2027");
    expect(formatDateFor(csod, "From January 1, 2027")).toBe("01/01/2027");
    expect(formatDateFor(input("text"), "From January 1, 2027")).toBe("From January 1, 2027"); // not a date box
  });
  it("writes a date the way the field declares: its component's pattern or its placeholder's example", () => {
    const jan = { y: 2026, m: 1 };
    expect(byPattern("MMM d, y", jan)).toBe("Jan 1, 2026");
    expect(byPattern("dd.MM.yyyy", { y: 2026, m: 8, d: 5 })).toBe("05.08.2026");
    expect(byPattern("MMMM yyyy", jan)).toBe("January 2026");
    expect(byExample("e.g. Dec 31, 2025", jan)).toBe("Jan 1, 2026");
    expect(byExample("31/12/2025", { y: 2026, m: 8, d: 5 })).toBe("05/08/2026");
    expect(byExample("12/31/2025", { y: 2026, m: 8, d: 5 })).toBe("08/05/2026");
    expect(byExample("01/02/2025", jan)).toBeNull(); // which is the day?
    expect(byExample("Select a date", jan)).toBeNull();
    // A UI5 date picker declaring its pattern, its box in its shadow root.
    const host = document.createElement("div");
    host.setAttribute("format-pattern", "MMM d, y");
    const inner = host.attachShadow({ mode: "open" }).appendChild(input("text"));
    expect(formatDateFor(inner, "January 2026")).toBe("Jan 1, 2026");
  });
  it("tries the ways dates are written until a field that declares no format takes one", async () => {
    // Primatech's SuccessFactors date picker: "January 2026" shown but marked invalid, "Jan 1, 2026" taken.
    document.body.innerHTML = `<label for="sd">Start Date</label><input id="sd" type="text">`;
    const el = document.getElementById("sd") as HTMLInputElement;
    el.addEventListener("change", () =>
      el.setAttribute("aria-invalid", String(!/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(el.value))),
    );
    const h = { el, desc: { kind: "text", label: "Start Date" } } as unknown as FieldHandle;
    expect(await fillText(h, "January 2026")).toMatchObject({ outcome: "ok", shown: "Jan 1, 2026" });
    // A field the page marked before the fill (only checked on submit) is filled as before.
    el.value = "";
    el.setAttribute("aria-invalid", "true");
    const plain = Object.assign(document.createElement("input"), { type: "text" });
    plain.setAttribute("aria-invalid", "true");
    const h2 = { el: plain, desc: { kind: "text", label: "Start Date" } } as unknown as FieldHandle;
    expect(await fillText(h2, "January 2026")).toMatchObject({ outcome: "ok", shown: "January 2026" });
  });
  it("shuts the calendar a typed date left open (Workable's react-datepicker)", async () => {
    document.body.innerHTML = `<input id="d" type="text" placeholder="MM/YYYY"><input id="t" type="text">`;
    const keys: string[] = [];
    const fillBox = (id: string, label: string, v: string) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.addEventListener("keydown", (e) => keys.push(`${id} ${e.key}`));
      return fillText({ el, desc: { kind: "text", label } } as unknown as FieldHandle, v);
    };
    await fillBox("d", "Start date", "2026-01");
    await fillBox("t", "Company", "Acme Labs");
    expect(keys).toEqual(["d Tab"]);
  });
  it("truncates to maxLength at a word boundary", () => {
    expect(fitLength("hello wonderful world", 15)).toBe("hello wonderful");
    expect(fitLength("one two three four", 10)).toBe("one two");
    expect(fitLength("short", 15)).toBe("short");
  });
});
