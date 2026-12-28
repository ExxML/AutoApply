import { describe, expect, it, vi } from "vitest";
import {
  datedParts,
  postingOutside,
  titleOutside,
  verdict,
  whenFree,
  type AskTerm,
} from "../../src/background/yolo/term";
import { readTerms } from "../../src/background/yolo/termText";
import { ProfileSchema } from "../../src/shared/profileSchema";
import type { Yolo } from "../../src/shared/yolo";

type Avail = { from?: string; to?: string; months?: string[]; partly?: Yolo["partialAvailability"]; on?: boolean };
const free = ({ from = "", to = "", months = [], partly = "apply", on = true }: Avail) =>
  whenFree(
    ProfileSchema.parse({
      preferences: { earliestStartDate: from, availableUntil: to },
      coop: { availableMonths: months },
    }),
    { skipOutsideAvailability: on, partialAvailability: partly },
  );
const SEPT = { from: "2037-09-01" };
const posted = Date.parse("2036-12-10");

describe("titles", () => {
  it.each([
    "Software Developer Intern - January-April 2037",
    "Software Developer Intern (Jan 2037 – Apr 2037)",
    "Software Intern, May 4 to August 28, 2037",
    "Software Intern - Summer 2037",
    "2037 Summer Internship - Software",
    "Summer Software Engineering Intern 2037",
    "Software Co-op, Spring/Summer 2037",
    "Developer Co-op (Winter 2037, January - April)",
    "Developer Intern - Summer '37",
    "Developer Co-op, Summer 2037 (4 month term)",
    "Developer Intern, Sept. 2036 - Aug 2037",
    "Developer Intern, 28th June - 27th August 2037",
    "Java/Spring Developer Intern - Summer 2037",
    "Developer - January to April 2037",
    "Developer Intern, January 2037 (8 months)",
  ])("skips %s", (t) => expect(titleOutside(t, "", free(SEPT))?.reason).toMatch(/^Outside your availability \(/));

  it.each([
    "Software Developer Intern",
    "Software Intern - Summer",
    "Software Intern 2037",
    "Software Intern - Fall 2037",
    // Early 2037, or the winter that starts in December 2037.
    "Software Intern - Winter 2037",
    "Software Intern, Summer or Fall 2037",
    "Developer Co-op, January, May or September 2037",
    "Developer Co-op, Summer 2037 (8 months)",
    "Developer Co-op, May 2037 (4 or 8 months)",
    "Developer Intern, starting May 2037",
    "Developer Intern - Summer 2037 start",
    "New Grad Software Engineer, Summer 2037",
    "Software Intern (Class of Spring 2037)",
    "Software Intern - Graduating May 2037",
    "Software Engineer, Summer 2037",
    "Software Intern - apply by March 2037",
    "Software Intern 01/04/2037 - 04/30/2037",
    "Stagiaire en logiciel - Hiver 2037",
    "Software Intern, Summer 2037 & 2038",
    "Java Spring Boot Developer Intern 2037",
    "Systems Intern - 2037 Summer Games",
    "Developer Intern, January 2037 (minimum 4 months)",
    "Developer Intern (until April 2037)",
    "Developer Intern - Winter 2036/2037",
    "Developer Intern, Summer 2037 or later",
    "Developer Intern - Summer 2037+",
    "Developer Intern, Summer 2037 and beyond",
    "Developer Co-op Summer 2037, two terms",
    "Developer Intern, Summer 2037, part-time during the school year",
    "Fall Detection Software Intern 2037",
    "Fall-Detection Software Intern 2037",
    "Spring Health Software Intern 2037",
    "Software Intern 2037 - Spring Health",
    "May Mobility Software Intern 2037",
    "Developer Co-op, Jan/May/Sept 2037",
    "Developer Co-op, Summer 2037, Eight (8) months",
    "Developer Co-op, Summer 2037, year-long",
    "Developer Co-op, Summer 2037, two-term",
    "Developer Intern, Summer 2037 & after",
    "Developer Intern (Spring 2037 semester or longer)",
    "Developer Intern, May 2037 through the following year",
  ])("keeps %s", (t) => expect(titleOutside(t, "", free(SEPT))).toBeNull());

  it("keeps seasons where summer is in December", () => {
    const title = "Software Intern - Summer 2037";
    expect(titleOutside(title, "Toronto, ON", free(SEPT))).not.toBeNull();
    expect(titleOutside(title, "Sydney, Australia", free(SEPT))).toBeNull();
    expect(titleOutside(`${title} (Auckland)`, "", free(SEPT))).toBeNull();
  });

  it("keeps a season beside another choice of dates", () => {
    const winter = free({ from: "2037-01-01", to: "2037-04-30" });
    expect(titleOutside("Developer Co-op, Winter 2037 or January 2038", "", winter)).toBeNull();
    const fall = free({ from: "2036-09-01", to: "2036-12-31" });
    expect(titleOutside("Developer Co-op, Fall 2036 or January 2037 (4 months)", "", fall)).toBeNull();
  });

  it("keeps a term already over: the posting was never updated", () => {
    expect(titleOutside("Software Intern - Summer 2024", "", free(SEPT))).toBeNull();
  });

  it("keeps a span of seasons", () => {
    const winter = free({ from: "2037-03-01", to: "2037-04-30" });
    expect(titleOutside("Developer Co-op, Fall 2036 - Summer 2037", "", winter)).toBeNull();
  });

  it("reads available months in any year", () => {
    const summers = free({ months: ["May", "June", "July", "August"] });
    expect(titleOutside("Developer Intern - Winter 2037", "", summers)).not.toBeNull();
    expect(titleOutside("Developer Intern - Summer 2038", "", summers)).toBeNull();
  });
});

describe("availability", () => {
  it("filters nothing without one, with an unusable one, or turned off", () => {
    for (const a of [
      {},
      { months: ["All"] },
      { from: "2038-01-01", to: "2037-01-01" },
      { to: "2020-01-01" },
      { from: "soon" },
      { from: "September 2037" },
      { ...SEPT, on: false },
    ])
      expect(free(a)).toBeNull();
  });

  it.each([
    // [job, free, apply, start, skip]
    ["May - December 2037", SEPT, true, false, false],
    ["September - December 2037", SEPT, true, true, true],
    ["August - December 2037", SEPT, true, true, false],
    ["January - August 2038", { to: "2038-04-30" }, true, true, false],
    ["January - April 2037", SEPT, false, false, false],
  ] as const)("%s with %o", (dates, a, ...want) => {
    const terms = readTerms(dates, { intern: true })!;
    const got = (["apply", "start", "skip"] as const).map(
      (partly) => verdict(terms, free({ ...a, partly })!) !== "out",
    );
    expect(got).toEqual(want);
  });
});

describe("descriptions", () => {
  const all: AskTerm = async (_t, parts) => ({ term: parts.map((_, i) => i), open: false });
  const run = async (
    title: string,
    text: string,
    ask: AskTerm = all,
    a: Avail = SEPT,
    at: number | undefined = posted,
  ) => {
    const asked = vi.fn(ask);
    const r = await postingOutside({ title, place: "", text, posted: at }, free(a)!, asked);
    return {
      skip: !!r.outside,
      reason: r.outside?.reason,
      calls: asked.mock.calls.length,
      parts: asked.mock.calls[0]?.[1],
    };
  };
  const pick =
    (re: RegExp, open = false): AskTerm =>
    async (_t, parts) => ({ term: parts.flatMap((p, i) => (re.test(p) ? [i] : [])), open });

  it("skips on the sentence giving the term, quoted", async () => {
    const r = await run(
      "Software Intern",
      "We build maps.\nApply by February 1, 2037.\nWork term: January - April 2037.\nYou graduate in 2038.",
      pick(/Work term/),
    );
    expect(r).toMatchObject({ skip: true, calls: 1 });
    expect(r.reason).toContain("Jan 2037 – Apr 2037");
    expect(r.reason).toContain("“Work term: January - April 2037.”");
    expect(r.parts).not.toContain("We build maps.");
  });

  it("puts a start and a length together", async () => {
    expect((await run("Software Intern", "Start date: January 2037\nDuration: 4 months")).skip).toBe(true);
    expect((await run("Software Intern", "Start date: January 2037\nDuration: 12 months")).skip).toBe(false);
  });

  it("reads a title's season with the description's year, or the posting date", async () => {
    expect((await run("Software Intern - Summer", "The internship runs May to August 2037.")).skip).toBe(true);
    expect((await run("Software Intern - Summer", "The internship runs May to August 2038.")).skip).toBe(false);
    expect(await run("Software Intern - Summer", "We build maps.")).toMatchObject({ skip: true, calls: 0 });
    expect((await run("Software Intern - Summer", "")).skip).toBe(false);
    // Posted in the season, or no one knows when: this summer or the next.
    expect((await run("Software Intern - Summer", "We build maps.", all, SEPT, Date.parse("2037-06-01"))).skip).toBe(
      false,
    );
    expect(
      (await postingOutside({ title: "Software Intern - Summer", place: "", text: "We build maps." }, free(SEPT)!, all))
        .outside,
    ).toBeNull();
  });

  it("needs a description's bare season to be the internship's own", async () => {
    expect((await run("Software Intern", "Our Summer Internship Program lasts 12 weeks.")).skip).toBe(true);
    expect((await run("Software Intern", "You present your work at the end of the summer.")).skip).toBe(false);
    expect((await run("Software Intern", "Own one or more summer projects.")).skip).toBe(false);
  });

  it("reads dates said again as a season", async () => {
    expect((await run("Software Intern", "You work here in the summer, from June through August 2037.")).skip).toBe(
      true,
    );
    expect((await run("Software Intern", "Off in the summer. Term: January - April 2037.")).skip).toBe(false);
  });

  it("tells which winter the title means", async () => {
    expect((await run("Software Intern - Winter 2037", "Dates: January to April 2037")).skip).toBe(true);
    expect((await run("Software Intern - Winter 2037", "Dates: January to April 2038")).skip).toBe(false);
  });

  it.each([
    ["nothing about dates", "Software Intern", "We build maps.", 0],
    ["dates that fit", "Software Intern", "Work term: September - December 2037.", 0],
    ["a title that fits", "Software Intern - Fall 2037", "Our last cohort ran January - April 2037.", 0],
    ["a title and description that disagree", "Software Intern - Summer", "Term: January - April 2037.", 1],
    ["a choice of terms", "Software Intern", "Terms: January - April 2037 or September - December 2037.", 0],
    ["a graduation date", "Software Intern", "You graduate in January - April 2037.", 0],
    ["a date in numbers", "Software Intern", "Start: January 2037 (01/04/2037).", 0],
    ["a term that may go on", "Software Intern", "Summer 2037 term, with the option to continue in fall.", 0],
    ["a term that can be renewed", "Software Intern", "Term: January to April 2037. Eligible for renewal.", 1],
    ["a job in the south", "Software Intern - Summer", "Location: Sydney, Australia.", 0],
    ["a permanent job", "Software Engineer", "Start date: January 2037.", 0],
    ["a title with dates it can't read", "Software Intern, Summer 2037 & 2038", "Term: May - August 2037", 0],
  ])("applies to %s", async (_, title, text, calls) => {
    expect(await run(title, text)).toMatchObject({ skip: false, calls });
  });

  it("applies when the AI finds other dates open, or no term", async () => {
    const text = "Work term: January - April 2037.";
    expect((await run("Software Intern", text, pick(/Work/, true))).skip).toBe(false);
    expect((await run("Software Intern", text, pick(/nothing/))).skip).toBe(false);
    expect((await run("Software Intern", text, async () => ({ term: [7, -1], open: false }))).skip).toBe(false);
  });

  it("applies when a sentence the AI left out may fit", async () => {
    const other = "Interviews happen in January - April 2037.";
    for (const term of ["September - December 2037", "Winter 2037"])
      expect((await run("Software Intern", `Work term: ${term}. ${other}`, pick(/Interviews/))).skip).toBe(false);
    expect((await run("Software Intern", `Work term: Summer 2037. ${other}`, pick(/Work/))).skip).toBe(true);
  });

  it("gives up on a posting full of dates", () => {
    expect(datedParts(Array.from({ length: 30 }, (_, i) => `Event ${i}: January 2037.`).join("\n"))).toBeNull();
  });
});
