// The made-up person, AI answers and history shown in the store images. Companies are Microsoft's sample names.
import type { Application, YoloStatus } from "../../src/shared/yolo";

export const PROFILE = {
  personal: {
    firstName: "Ada",
    lastName: "Lovelace",
    preferredName: "Ada",
    namePronunciation: "AY-duh LUV-lace",
    pronouns: "she/her",
    title: "Ms.",
    email: "ada@example.com",
    schoolEmail: "ada@school.example",
    dateOfBirth: "1995-12-10",
    phone: { countryCode: "+1", number: "312-555-0142", type: "mobile" },
    address: { city: "Chicago", region: "Illinois", regionCode: "IL", country: "United States", countryCode: "US" },
    links: { linkedin: "https://linkedin.com/in/ada-example" },
  },
  workAuthorization: {
    entries: [
      {
        country: "United States",
        authorized: "yes",
        status: "Citizen",
        requiresSponsorshipNow: "no",
        requiresSponsorshipFuture: "no",
      },
    ],
    over18: "yes",
  },
  experience: [
    { title: "Software Engineer", company: "Fabrikam", startDate: "2023-06", current: true },
    { title: "Software Engineer", company: "Proseware", startDate: "2021-07", endDate: "2023-05" },
  ],
  skills: { technical: ["TypeScript", "Node.js", "React", "PostgreSQL"] },
  resumeText: "Ada Lovelace. Software Engineer at Fabrikam: TypeScript, Node.js, PostgreSQL.",
};

export const ESSAY =
  "I spent the last three years at Fabrikam building the service that schedules 400 delivery vehicles, and the part I " +
  "liked most was watching a small change make someone's shift easier. Your robots work beside people all day, so the " +
  "software has to be both fast and predictable. That is the kind of TypeScript work I want to keep doing.";

export const LETTER = `Dear Hiring Team,

I am applying for the Software Engineer role at Northwind Robotics. Planning work for a fleet of warehouse robots is close to what I do now: at Fabrikam I built the scheduling service that assigns jobs to 400 delivery vehicles.

That service began as one Node.js app. I led its move to four TypeScript services with no downtime, then redesigned the PostgreSQL indexes behind order lookups, which took them from 900 ms to 120 ms. Dispatchers noticed the difference the same day.

I also care about the tools people use to do their jobs. At Proseware I developed the React dashboard that operations staff use to track daily shipments, sitting with them each week to see what slowed them down. Your posting mentions improving operator tools, and I would enjoy starting there.

I would welcome the chance to talk about how your planning software works today and where you want to take it.

Thank you for your time,

Ada Lovelace`;

/** The résumé tailor's rewording: which experience, which bullet, its new text. */
export const TAILORED: [number, number, string][] = [
  [0, 0, "Built the TypeScript service that plans work for a fleet of 400 delivery vehicles"],
  [0, 1, "Redesigned PostgreSQL indexes, cutting order lookup time from 900 ms to 120 ms"],
  [1, 0, "Developed the React tools that operators use every day to track shipments"],
  [2, 0, "Built an internal search tool in React and Flask used by 60 support agents"],
];

export const YOLO: YoloStatus = {
  enabled: true,
  searches: 3,
  attemptedBatch: 3,
  submittedBatch: 3,
  reviewBatch: 0,
  batchSize: 5,
  queued: 24,
  blocked: 0,
  nextCheckAt: null,
  running: "Northwind Robotics – Software Engineer",
  phase: "applying",
  paused: "",
  pauseReason: "",
  warnings: [],
};

const ROWS: [company: string, title: string, source: string, extra?: Partial<Application>][] = [
  ["Fabrikam", "Backend Engineer", "linkedin"],
  ["Litware", "Full Stack Developer", "greenhouse"],
  [
    "Contoso",
    "Software Engineer, Payments",
    "indeed",
    { status: "review", review: { reasons: ["Company: Contoso"], preparedAt: 1 } },
  ],
  ["Proseware", "Software Engineer II", "workday"],
  ["Tailspin Toys", "Web Developer", "ashby"],
  ["Adventure Works", "Platform Engineer", "manual", { mode: "manual", submittedBy: "user" }],
  ["Wingtip Toys", "Frontend Engineer", "glassdoor"],
  ["Trey Research", "Software Developer", "lever"],
  ["Woodgrove", "API Engineer", "ziprecruiter"],
];

/** The Applications page's history, newest last, ending at `now`. */
export function applications(now: number): Application[] {
  return Array.from({ length: 46 }, (_, i) => {
    const [company, title, source, extra] = ROWS[i % ROWS.length];
    return {
      key: `demo-${i}`,
      alt: "",
      url: "https://careers.example.com/jobs/1",
      doneUrl: "",
      company,
      title,
      location: "Chicago, IL",
      source,
      mode: "yolo",
      status: "submitted",
      reason: "",
      guesses: [],
      at: now - i * 9 * 60_000 - (i > 11 ? 86_400_000 : 0),
      // One held for review, so the page shows it once.
      ...(i < ROWS.length || !extra?.review ? extra : {}),
      ...(i === 17 ? { status: "failed" } : {}),
    } satisfies Application;
  }).reverse();
}
