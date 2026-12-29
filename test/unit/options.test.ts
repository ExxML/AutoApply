import { describe, expect, it } from "vitest";
import { installChromeMock } from "./chromeMock";
installChromeMock();
const { leaves, setPath, getPath, newEntries } = await import("../../src/options/store");
const { missingEssentials } = await import("../../src/options/profileFields");
const { emptyProfile, WorkAuthEntrySchema } = await import("../../src/shared/profileSchema");

describe("options helpers", () => {
  it("Setup needs the essentials only: not a region or postal code, which some countries lack", () => {
    const p = emptyProfile();
    expect(missingEssentials(p)).toHaveLength(8);
    Object.assign(p.personal, { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" });
    p.personal.phone.number = "604-555-0142";
    Object.assign(p.personal.address, { line1: "1 Example Street", city: "Singapore" });
    const entry = WorkAuthEntrySchema.parse({ country: "Singapore" });
    p.workAuthorization.entries = [entry];
    expect(missingEssentials(p)).toEqual(["Country", "Where you can work"]);
    p.personal.address.country = "Singapore";
    entry.authorized = "no";
    expect(missingEssentials(p)).toEqual([]);
  });
  it("leaves treats arrays as leaves; paths round-trip", () => {
    const o = { a: { b: "x", c: [1, 2] } };
    expect(leaves(o)).toEqual([
      ["a.b", "x"],
      ["a.c", [1, 2]],
    ]);
    setPath(o, "a.b", "y");
    expect(getPath(o, "a.b")).toBe("y");
  });
  it("newEntries keeps only résumé list entries the profile lacks", () => {
    const have = [{ name: "AutoApply", description: "mine" }];
    const found = [
      { name: "auto-apply", description: "résumé" },
      { name: "Chess AI" },
      { name: "Chess AI" },
      { name: "" },
    ];
    expect(newEntries("projects", have, found)).toEqual([{ name: "Chess AI" }]);
    expect(newEntries("skills.technical", ["TypeScript"], ["typescript", "Go"])).toEqual(["Go"]);
    const job = { company: "Acme", title: "SWE" };
    expect(newEntries("experience", [job], [job, { ...job, title: "Intern" }])).toEqual([{ ...job, title: "Intern" }]);
  });
});

describe("add an application by its link", () => {
  const page = (ld: string) => `<html><head><script type="application/ld+json">${ld}</script></head></html>`;
  const serve = (body: string, ok = true) =>
    (globalThis.fetch = (async () => new Response(body, { status: ok ? 200 : 404 })) as typeof fetch);
  it("reads the company and title from the posting's JSON-LD, else leaves them empty", async () => {
    const { readPosting } = await import("../../src/options/posting");
    const real = globalThis.fetch;
    try {
      serve(page(`{"@type":"JobPosting","title":" Security  Engineer ","hiringOrganization":{"name":"Ramp"}}`));
      expect(await readPosting("https://jobs.ashbyhq.com/ramp/1")).toEqual({
        company: "Ramp",
        title: "Security Engineer",
      });
      serve(page(`{"@graph":[{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme"}]}`));
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "Acme", title: "Intern" });
      serve(page(`{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme","datePosted":"2026-11-01"}`));
      expect((await readPosting("https://x.com/jobs/1")).postedAt).toBe(Date.parse("2026-11-01"));
      // A legal entity the posting never names goes by the brand its ATS address and description share.
      const midgar = `{"@type":"JobPosting","title":"Dev","hiringOrganization":{"name":"Midgar Solutions Inc."},"description":"&lt;p&gt;Shinra is the leader. Join Shinrans.&lt;/p&gt;"}`;
      serve(page(midgar));
      expect((await readPosting("https://shinra.wd3.myworkdayjobs.com/en-US/Site/job/Dev_R1")).company).toBe("Shinra");
      expect((await readPosting("https://x.com/jobs/1")).company).toBe("Midgar Solutions Inc.");
      serve(page(midgar.replace("Join Shinrans", "See our jobs")));
      expect((await readPosting("https://jobs.ashbyhq.com/midgar/1")).company).toBe("Midgar Solutions Inc.");
      serve(page(midgar.replace("Shinra is", "Midgar Solutions is Shinra,")));
      expect((await readPosting("https://shinra.wd3.myworkdayjobs.com/en-US/Site/job/Dev_R1")).company).toBe(
        "Midgar Solutions Inc.",
      );
      serve("<html><title>Careers</title></html>");
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
      serve(page(`{"@type":"JobPosting","title":"Intern","hiringOrganization":"Acme"}`), false);
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
      globalThis.fetch = (async () => Promise.reject(new TypeError("offline"))) as typeof fetch;
      expect(await readPosting("https://x.com/jobs/1")).toEqual({ company: "", title: "" });
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("queue jobs by their links", () => {
  it("reads one link per line, once each, and a LinkedIn search's job as its posting", async () => {
    const { pastedLinks } = await import("../../src/options/components/QueuedJobs");
    expect(
      pastedLinks(
        " https://jobs.lever.co/a/1\n\nhttps://jobs.lever.co/a/1 https://www.linkedin.com/jobs/search/?keywords=x&currentJobId=42\n",
      ),
    ).toEqual(["https://jobs.lever.co/a/1", "https://www.linkedin.com/jobs/view/42/"]);
  });
});
