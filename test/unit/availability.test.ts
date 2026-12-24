import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import {
  availabilityWarnings,
  availableMonths,
  longestWindow,
  monthSpans,
  readLengths,
  readMonths,
} from "../../src/shared/availability";
import { ProfileSchema } from "../../src/shared/profileSchema";

const SUMMER = ["May", "June", "July", "August"];
const profile = (months: string[], from = "", to = "", lengths: string[] = []) =>
  ProfileSchema.parse({
    coop: { availableMonths: months, acceptableTermLengths: lengths },
    preferences: { earliestStartDate: from, availableUntil: to },
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22, 12));
});
afterEach(() => vi.useRealTimers());

describe("typed-in terms and lengths", () => {
  it.each([
    [["Jan–Apr 2027"], ["January", "February", "March", "April"]],
    [["May 4, 2027 to Aug 31, 2027"], SUMMER],
    [["Summer 2027"], SUMMER],
    [["Summer (June - August)"], ["June", "July", "August"]],
    [["Sept - Feb"], ["January", "February", "September", "October", "November", "December"]],
    [["January 2027 - December 2027"], ["All"]],
    [["May 2027 - May 2028"], ["All"]],
    [["any"], ["All"]],
    [
      ["Flexible", "May"],
      ["May", "Flexible"],
    ],
    [[], []],
  ])("reads months %j", (typed, months) => {
    expect(readMonths(typed)).toEqual(months);
    // Read again on every load.
    expect(readMonths(months)).toEqual(months);
  });

  it.each([
    [
      ["8-month", "4 months"],
      ["4 months", "8 months"],
    ],
    [["4 to 6 months"], ["4 months", "5 months", "6 months"]],
    [["4 or 8 months"], ["4 months", "8 months"]],
    [
      ["1 month", "1 year"],
      ["1 month", "12 months"],
    ],
    [["24 months"], ["24 months"]],
    [["Any"], ["All"]],
    [
      ["a summer", "12"],
      ["12 months", "a summer"],
    ],
  ])("reads lengths %j", (typed, lengths) => {
    expect(readLengths(typed)).toEqual(lengths);
    expect(readLengths(lengths)).toEqual(lengths);
  });

  it("converts a stored or exported profile, and survives a broken one", () => {
    const old = { coop: { programName: "Science", availableTerms: ["Summer"], acceptableTermLengths: ["4-month"] } };
    const { coop } = ProfileSchema.parse(old);
    expect(coop).toMatchObject({
      programName: "Science",
      availableMonths: SUMMER,
      acceptableTermLengths: ["4 months"],
    });
    expect(coop).not.toHaveProperty("availableTerms");
    for (const bad of [{}, { coop: null }, { coop: { availableMonths: 3, acceptableTermLengths: [1] } }])
      expect(ProfileSchema.parse(bad).coop).toMatchObject({ availableMonths: [], acceptableTermLengths: [] });
  });

  it("moves a GPA out of 100 to its own field", () => {
    const read = (e: object) => {
      const { gpa, gpaScale, gpaPercent } = ProfileSchema.parse({ education: [e] }).education[0];
      return [gpa, gpaScale, gpaPercent];
    };
    expect(read({ gpa: "87", gpaScale: "100" })).toEqual(["", "", "87"]);
    expect(read({ gpa: "4.1", gpaScale: "4.33", gpaPercent: "90" })).toEqual(["4.1", "4.33", "90"]);
    expect(read({})).toEqual(["", "", ""]);
  });

  it("reads each range a text names", () => {
    expect(monthSpans("Winter (January - March) or Fall (Nov. to Jan)")).toEqual([
      [0, 1, 2],
      [10, 11, 0],
    ]);
    expect(monthSpans("You may start in May")).toEqual([]);
  });
});

describe("the longest stretch", () => {
  it.each<[string[], string, string, number]>([
    [["All"], "2027-05-01", "2027-08-31", 4],
    [["All"], "2027-05-04", "2027-08-31", 4],
    [["All"], "2027-01-01", "2028-05-01", 16],
    [["All"], "2027-01-01", "2027-02-20", 1],
    [["All"], "", "", Infinity],
    [SUMMER, "", "", 4],
    [SUMMER, "2027-01-01", "2028-05-01", 4],
    [SUMMER, "2027-07-01", "2027-12-31", 2],
    [["September", "October", "November", "December", "January", "February", "March", "April"], "", "", 8],
    [["January", "June"], "", "", 1],
    [SUMMER, "2027-01-01", "2027-03-31", 0],
    [["All"], "", "2020-01-01", 0],
    [["Flexible"], "2027-01-01", "2027-04-30", 4],
  ])("%j from %s to %s is %s months", (months, from, to, n) => {
    expect(availableMonths(profile(months, from, to))).toBe(n);
  });

  it("starts and ends on the selected months", () => {
    expect(longestWindow(profile(SUMMER, "2027-01-01", "2028-05-01"))).toEqual({
      from: "2027-05-01",
      to: "2027-08-31",
    });
  });
});

describe("availability warnings", () => {
  const paths = (p: ReturnType<typeof profile>) => Object.keys(availabilityWarnings(p)).sort();
  const [MONTHS, LENGTHS] = ["coop.availableMonths", "coop.acceptableTermLengths"];
  const [FROM, TO] = ["preferences.earliestStartDate", "preferences.availableUntil"];

  it.each([
    profile(["All"], "2027-01-01", "2028-05-01", ["All"]),
    profile(SUMMER, "2027-05-01", "2027-08-31", ["3 months", "4 months"]),
    profile(SUMMER, "2027-05-01", "", ["4 months"]),
    profile([], "", "", ["16 months"]),
    profile([], "invalid", "2027-01-01", ["16 months"]),
  ])("has none for settings that agree (%#)", (p) => expect(paths(p)).toEqual([]));

  it("names dates in the wrong order, or past", () => {
    expect(paths(profile(SUMMER, "2027-05-01", "2027-04-01", ["8 months"]))).toEqual([TO, FROM]);
    expect(availabilityWarnings(profile([], "", "2026-08-31"))[TO]![0]).toMatch(/has passed/);
  });

  it("names a start outside the selected months", () => {
    const w = availabilityWarnings(profile(SUMMER, "2027-01-01", "2028-05-01", ["4 months"]));
    expect(w).toEqual({
      [MONTHS]: ["Earliest start date (in Preferences) is Jan 1, 2027, but January isn't selected."],
      [FROM]: ["January isn't one of your Available months (in Co-op / internship)."],
    });
  });

  it("names selected months the dates never reach", () => {
    const w = availabilityWarnings(profile([...SUMMER, "September"], "2027-05-01", "2027-08-31", ["4 months"]));
    expect(w[MONTHS]).toEqual([
      "September never falls between your dates in Preferences (May 1, 2027 to Aug 31, 2027).",
    ]);
    expect(Object.keys(w).sort()).toEqual([MONTHS, TO, FROM].sort());
  });

  it("names lengths that don't fit, on every setting that limits them", () => {
    const w = availabilityWarnings(profile(["All"], "2027-05-01", "2027-08-31", ["4 months", "8 months", "12 months"]));
    expect(w[LENGTHS]).toEqual([
      "8 and 12 months don't fit: your dates in Preferences allow at most 4 months in a row.",
    ]);
    expect(Object.keys(w).sort()).toEqual([LENGTHS, TO, FROM].sort());
    expect(availabilityWarnings(profile(SUMMER, "", "", ["8 months"]))).toEqual({
      [LENGTHS]: ["8 months doesn't fit: your Available months allow at most 4 months in a row."],
      [MONTHS]: ["Acceptable internship lengths includes 8 months, but your months allow at most 4 months in a row."],
    });
  });
});
