import { describe, expect, it } from "vitest";
import * as c from "../../src/options/choices";
import { localMatch } from "../../src/content/match/localMatch";
import { canonicalCountry, COUNTRY_CODES, countryCode, needsNoCanadianPermit } from "../../src/shared/constants";
import { ProfileSchema, WorkAuthEntrySchema } from "../../src/shared/profileSchema";

const values = (o: c.Options) => o.map(([v]) => v);
const LISTS = Object.entries(c).filter((e): e is [string, c.Options] => Array.isArray(e[1]));

describe("profile option lists", () => {
  it("have no repeated values or texts", () => {
    for (const [name, list] of LISTS) {
      expect(new Set(values(list)).size, name).toBe(list.length);
      expect(new Set(list.map(([, t]) => t)).size, name).toBe(list.length);
    }
  });
  it("name every country as autofill knows it, each with its code", () => {
    expect(c.COUNTRIES.length).toBe(COUNTRY_CODES.length);
    expect(values(c.COUNTRIES).filter((n) => !canonicalCountry(n) || !countryCode(n))).toEqual([]);
    expect(new Set(values(c.COUNTRIES).map(countryCode)).size).toBe(COUNTRY_CODES.length);
    expect(values(c.COUNTRIES).slice(0, 2)).toEqual(["Canada", "United States"]);
    expect(values(c.COUNTRIES)).toContain("Hong Kong");
    expect(c.regionsOf("Canada")).toHaveLength(13);
    expect(values(c.regionsOf("usa"))).toContain("California");
    expect(c.regionsOf("Germany")).toEqual([]);
    expect(c.regionsOf("")).toEqual([]);
  });
  it("give each calling code real countries, none under two codes", () => {
    const named = c.DIAL_CODES.flatMap(([v, t]) => t.slice(v.length + 1).split(", "));
    expect(named.filter((n) => !canonicalCountry(n))).toEqual([]);
    expect(new Set(named).size).toBe(named.length);
  });
  it("recognize answers typed in before the lists", () => {
    const of = (answer: string, o: c.Options, key?: c.Same) => c.optionFor(answer, o, key)?.[0];
    expect(of("USA", c.COUNTRIES, c.sameCountry)).toBe("United States");
    expect(of("BC", c.regionsOf("Canada"), c.sameRegion)).toBe("British Columbia");
    expect(of("1", c.DIAL_CODES, c.sameDialCode)).toBe("+1");
    expect(of("cad", c.CURRENCIES)).toBe("CAD");
    expect(of("4", c.GPA_SCALES, c.sameNumber)).toBe("4.0");
    expect(of("25%", c.TRAVEL, c.sameNumber)).toBe("25");
    expect(of("25-50%", c.TRAVEL, c.sameNumber)).toBeUndefined();
    expect(of("man", c.GENDERS, c.sameGender)).toBe("Male");
    expect(of("Straight", c.ORIENTATIONS, c.sameOrientation)).toBe("Heterosexual");
    expect(of("citizen", c.WORK_STATUSES)).toBe("Citizen");
    expect(of("none", c.WORK_STATUSES)).toBe("None");
    // Nothing readable isn't "Unset".
    expect(of("???", [...c.UNSET, ...c.WORK_STATUSES])).toBeUndefined();
  });
  it("search by name, start and alias, best first", () => {
    const top = (q: string, o: c.Options, key?: c.Same) => c.searchOptions(q, o, key)[0]?.[0];
    expect(top("uk", c.COUNTRIES, c.sameCountry)).toBe("United Kingdom");
    expect(top("can", c.COUNTRIES, c.sameCountry)).toBe("Canada");
    expect(top("jamaica", c.DIAL_CODES, c.sameDialCode)).toBe("+1");
    expect(top("44", c.DIAL_CODES, c.sameDialCode)).toBe("+44");
    expect(top("canadian", c.CURRENCIES)).toBe("CAD");
    expect(c.searchOptions("zzz", c.COUNTRIES)).toEqual([]);
    expect(c.searchOptions(" ", c.COUNTRIES)).toBe(c.COUNTRIES);
  });
  it("are worded as the autofill rules read them", () => {
    const permitFree = (status: string) =>
      needsNoCanadianPermit([WorkAuthEntrySchema.parse({ country: "Canada", authorized: "yes", status })]);
    expect(values(c.WORK_STATUSES).filter(permitFree)).toEqual(["Citizen", "Permanent resident"]);
    // Every level finds its place on a form's own scale.
    const scale = ["Basic", "Intermediate", "Advanced", "Fluent", "Native"];
    expect(values(c.PROFICIENCIES).map((p) => scale[localMatch(p, scale) ?? -1])).toEqual([
      "Native",
      "Fluent",
      "Advanced",
      "Intermediate",
      "Intermediate",
      "Intermediate",
      "Basic",
    ]);
    // raceDecision takes a value's last word for the option it means: these on the US EEO list.
    const eeo = ["Black or African American", "White", "Asian", "Native Hawaiian or Other Pacific Islander"];
    const last = (v: string) => v.toLowerCase().split(" ").pop()!;
    const hits = (v: string) => eeo.filter((o) => o.toLowerCase().split(" ").includes(last(v)));
    expect(hits("Middle Eastern")).toEqual([]);
    expect(["Black", "White", "East Asian", "Native Hawaiian or Pacific Islander"].map((v) => hits(v)[0])).toEqual(eeo);
    expect(["Black", "White", "East Asian", "Middle Eastern"].every((v) => values(c.RACES).includes(v))).toBe(true);
  });
});

describe("address codes follow the names", () => {
  const address = (a: object) => {
    const { countryCode, region, regionCode } = ProfileSchema.parse({ personal: { address: a } }).personal.address;
    return [countryCode, region, regionCode];
  };
  it("fills or corrects a known country's and province's", () => {
    expect(address({ country: "Canada", region: "British Columbia" })).toEqual(["CA", "British Columbia", "BC"]);
    expect(address({ country: "usa", countryCode: "CA", region: "New York", regionCode: "ON" })).toEqual([
      "US",
      "New York",
      "NY",
    ]);
  });
  it("leaves the rest as typed", () => {
    expect(address({ country: "Germany", region: "Bavaria", regionCode: "BY" })).toEqual(["DE", "Bavaria", "BY"]);
    expect(address({ country: "Narnia", countryCode: "NN" })).toEqual(["NN", "", ""]);
    expect(address({ region: "Ontario" })).toEqual(["", "Ontario", ""]);
    expect(address({ country: 5, region: null })).toEqual(["", "", ""]);
  });
});
