import { describe, expect, it } from "vitest";
import { installChromeMock } from "./chromeMock";
installChromeMock();
const { SEARCH_INDEX, searchSettings } = await import("../../src/options/searchIndex");

const found = (q: string) => searchSettings(q).map(([, text]) => text);

describe("settings search", () => {
  it("lists a setting once per place, each with its own link", () => {
    expect(new Set(SEARCH_INDEX.map((e) => e.href)).size).toBe(SEARCH_INDEX.length);
    expect(found("Upload résumés").slice(0, 2)).toEqual([
      "Upload résumés · Autofill › Documents and essays",
      "Upload résumés · YOLO Mode › Filling applications",
    ]);
  });
  it("puts labels first, then settings whose help or place holds the words, in any order", () => {
    expect(found("gpa")[0]).toBe("GPA · Profile › Education › School");
    expect(found("letter template cover")).toContain("Cover letter template · Documents › Cover letters");
    expect(found("visa")).toContain("Requires sponsorship now · Profile › Work authorization › Country");
    expect(found("how many limit")).toContain("Applications per batch · YOLO Mode › Schedule");
    expect(found("resume text")[0]).toBe("Résumé text · Documents");
  });
  it("lists everything for an empty box and nothing for nonsense", () => {
    expect(found("")).toHaveLength(SEARCH_INDEX.length);
    expect(found("zzzz")).toEqual([]);
  });
});
