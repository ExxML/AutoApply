import { ROUND_UPS } from "./experience";
import { z } from "zod";
import { readLengths, readMonths } from "./availability";
import { canonicalCountry, countryCode, regionCode, regionCountry } from "./constants";

// Every leaf falls back to its empty default on invalid input, so a partially
// corrupt profile keeps all of its valid values instead of being reset.
const s = () => z.string().catch("");
const yn = () => z.enum(["yes", "no", ""]).catch("");
const ynd = () => z.enum(["yes", "no", "decline", ""]).catch("");
const strs = () => z.array(z.string()).catch([]);
function o<T extends z.ZodRawShape>(shape: T) {
  const base = z.object(shape);
  return base.catch(() => base.parse({}));
}
const arr = <T extends z.ZodType>(item: T) => z.array(item).catch([]);

export const FIELD_KINDS = [
  "text",
  "email",
  "tel",
  "url",
  "number",
  "date",
  "month",
  "textarea",
  "contenteditable",
  "select",
  "multiselect",
  "radio_group",
  "checkbox_group",
  "checkbox",
  "dropdown",
  "typeahead",
  "file",
] as const;

/** Preset choices for "Which language will you use for the interview / online assessment?". */
export const PROGRAMMING_LANGUAGES = [
  "Python",
  "Java",
  "C++",
  "C",
  "C#",
  "JavaScript",
  "TypeScript",
  "Go",
  "Rust",
  "Kotlin",
  "Swift",
  "Ruby",
  "PHP",
  "Scala",
] as const;

export const LearnedAnswerSchema = z.object({
  id: z.string(),
  question: z.string(),
  normalizedQuestion: z.string(),
  kind: z.enum(FIELD_KINDS),
  options: z.array(z.string()).optional(),
  answer: z.string(),
  host: z.string().catch(""),
  createdAt: z.number().catch(0),
  lastUsedAt: z.number().catch(0),
});

export const WorkAuthEntrySchema = o({
  country: s(),
  authorized: yn(),
  status: s(),
  requiresSponsorshipNow: yn(),
  requiresSponsorshipFuture: yn(),
  notes: s(),
});
/** Profiles from before `gpaPercent`: a GPA out of 100 was a scale of its own. */
const readGpa = (v: unknown) => {
  if (!v || typeof v !== "object") return v;
  const { gpa, gpaScale, gpaPercent } = v as Record<string, unknown>;
  return parseFloat(String(gpaScale)) === 100 ? { ...v, gpa: "", gpaScale: "", gpaPercent: gpaPercent || gpa } : v;
};
const EducationFields = o({
  school: s(),
  degree: s(),
  degreeLevel: z.enum(["", "diploma", "associate", "bachelor", "master", "doctorate"]).catch(""),
  major: s(),
  minor: s(),
  startDate: s(),
  endDate: s(),
  expectedGraduation: s(),
  currentlyEnrolled: yn(),
  gpa: s(),
  gpaScale: s(),
  gpaPercent: s(),
  yearLevel: s(),
  creditsCompleted: s(),
  honors: s(),
  relevantCourses: strs(),
});
export const EducationSchema = z.preprocess(readGpa, EducationFields);
export const ExperienceSchema = o({
  title: s(),
  company: s(),
  location: s(),
  employmentType: s(),
  startDate: s(),
  endDate: s(),
  current: z.boolean().catch(false),
  reasonForLeaving: s(),
  description: s(),
});
export const ProjectSchema = o({ name: s(), url: s(), description: s(), tech: strs() });
export const ExtracurricularSchema = o({
  role: s(),
  organization: s(),
  location: s(),
  startDate: s(),
  endDate: s(),
  current: z.boolean().catch(false),
  description: s(),
});
export const ReferenceSchema = o({
  name: s(),
  relationship: s(),
  title: s(),
  company: s(),
  email: s(),
  phone: s(),
});

/** Profiles and exports from before the month and length pickers: `availableTerms`, and lengths typed in as text. */
const readCoop = (v: unknown) => {
  if (!v || typeof v !== "object") return v;
  const { availableTerms, ...coop } = v as Record<string, unknown>;
  return {
    ...coop,
    availableMonths: readMonths(coop.availableMonths ?? availableTerms),
    acceptableTermLengths: readLengths(coop.acceptableTermLengths),
  };
};

/**
 * The Profile page asks for a country and province by name only: a known one's code follows it, whatever was stored
 * (typed in before the pickers, or left out by a résumé import).
 */
const readAddress = (v: unknown) => {
  if (!v || typeof v !== "object") return v;
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  const { country, region } = v as Record<string, unknown>;
  const code = countryCode(text(country));
  const home = regionCountry(text(region));
  return {
    ...v,
    ...(code && { countryCode: code }),
    ...(home && home === canonicalCountry(text(country)) && { regionCode: regionCode(text(region)) }),
  };
};

export const ProfileSchema = o({
  personal: o({
    firstName: s(),
    middleName: s(),
    lastName: s(),
    preferredName: s(),
    namePronunciation: s(),
    pronouns: s(),
    title: s(),
    email: s(),
    schoolEmail: s(),
    phone: o({ countryCode: s(), number: s(), type: z.enum(["mobile", "home", ""]).catch("") }),
    dateOfBirth: s(),
    address: z.preprocess(
      readAddress,
      o({
        line1: s(),
        line2: s(),
        city: s(),
        region: s(),
        regionCode: s(),
        postalCode: s(),
        country: s(),
        countryCode: s(),
      }),
    ),
    links: o({
      linkedin: s(),
      github: s(),
      portfolio: s(),
      website: s(),
      other: arr(o({ label: s(), url: s() })),
    }),
  }),
  workAuthorization: o({
    entries: arr(WorkAuthEntrySchema),
    securityClearance: s(),
    over18: yn(),
    hasSin: yn(),
    noOtherCitizenship: yn(),
  }),
  education: arr(EducationSchema),
  highSchool: o({ name: s(), graduationYear: s() }),
  coop: z.preprocess(
    readCoop,
    o({
      inCoopProgram: yn(),
      programName: s(),
      workTermNumber: s(),
      workTermsCompleted: s(),
      internshipsCompleted: s(),
      advisorName: s(),
      advisorEmail: s(),
      rankMatch: yn(),
      // Full month names, or "All"; lengths are "4 months", or "All" (availability.ts).
      availableMonths: strs(),
      acceptableTermLengths: strs(),
      /** Which accepted length to give when a job leaves it open; "" is the longest (availability.ts). */
      preferredTermLength: z.enum(["", "shortest", "ranking"]).catch(""),
      /** "4 months", best first. Lengths no longer accepted stay, unused, for when they are again. */
      termLengthRanking: strs(),
      studentNumber: s(),
    }),
  ),
  experience: arr(ExperienceSchema),
  projects: arr(ProjectSchema),
  extracurriculars: arr(ExtracurricularSchema),
  skills: o({
    technical: strs(),
    /** Technical skill → how long it has been used ("3 years", experience.ts); skills with none are left out. */
    experience: z.record(z.string(), s()).catch({}),
    soft: strs(),
    levels: s(),
    preferredProgrammingLanguage: z.enum(["", ...PROGRAMMING_LANGUAGES]).catch(""),
    languages: arr(o({ language: s(), proficiency: s() })),
    certifications: arr(o({ name: s(), issuer: s(), date: s() })),
  }),
  preferences: o({
    willingToRelocate: yn(),
    relocationNotes: s(),
    preferredLocations: strs(),
    workArrangement: z.array(z.enum(["onsite", "hybrid", "remote"])).catch([]),
    earliestStartDate: s(),
    availableUntil: s(),
    // "graduation": right after it; else a date.
    fullTimeStart: s(),
    /** How far above the candidate's experience an answer may go to meet a requirement (experience.ts). */
    experienceRoundUp: z.enum(ROUND_UPS).catch("1 year"),
    desiredCompensation: o({
      amount: s(),
      currency: s(),
      period: z.enum(["hour", "year", ""]).catch(""),
      // Where in a posting's pay range to answer; "" always answers `amount`, which is also the lowest answer.
      strategy: z.enum(["", "min", "q1", "mid", "q3", "max"]).catch("q1"),
      notes: s(),
    }),
    willingToTravelPercent: s(),
    noticePeriod: s(),
    employmentTypes: strs(),
    hoursPerWeek: s(),
    canWorkWeekends: yn(),
    canWorkShifts: yn(),
  }),
  background: o({
    hasDriversLicense: yn(),
    hasVehicle: yn(),
    consentToBackgroundCheck: yn(),
    consentToDrugTest: yn(),
    criminalRecord: ynd(),
    previouslyEmployedHereDefault: yn(),
    relativesEmployedHereDefault: yn(),
    contactCurrentEmployer: yn(),
    contactPastEmployers: yn(),
    nonCompeteOrRestrictions: s(),
    offerDeadlines: s(),
    outsideActivities: s(),
    governmentTies: s(),
    consentToInterviewRecording: yn(),
    consentToAiReview: yn(),
    consentToJobOpportunities: yn(),
    consentToMarketing: yn(),
  }),
  referral: o({ howDidYouHearDefault: s(), referrerName: s(), references: arr(ReferenceSchema) }),
  demographics: o({
    gender: s(),
    transgender: ynd(),
    sexualOrientation: s(),
    raceEthnicity: strs(),
    hispanicLatino: ynd(),
    veteranStatus: s(),
    disability: ynd(),
    indigenous: ynd(),
    visibleMinority: ynd(),
    neurodivergent: ynd(),
    firstGenProfessional: ynd(),
    lgbtq: ynd(),
  }),
  essayGuidance: o({
    aboutMe: s(),
    careerGoals: s(),
    strengthsToEmphasize: s(),
    tone: s(),
    thingsToAvoid: s(),
    coverLetterTemplate: s(),
  }),
  resumeText: s(),
  learnedAnswers: z
    .array(z.unknown())
    .catch([])
    .transform((list) =>
      list.flatMap((x) => {
        const r = LearnedAnswerSchema.safeParse(x);
        return r.success ? [r.data] : [];
      }),
    ),
});

export type Profile = z.infer<typeof ProfileSchema>;
export type LearnedAnswer = z.infer<typeof LearnedAnswerSchema>;

export const emptyProfile = (): Profile => ProfileSchema.parse({});

/** Empty profile as compact JSON example for the résumé-parsing prompt (Appendix A.4). */
export function profileExampleJson(): string {
  const { learnedAnswers: _l, resumeText: _r, ...rest } = emptyProfile();
  // Preferences no résumé states.
  const { preferredTermLength: _p, termLengthRanking: _t, ...coop } = rest.coop;
  rest.preferences.desiredCompensation.strategy = "";
  const { experienceRoundUp: _e, ...preferences } = rest.preferences;
  const { experience: _s, ...skills } = rest.skills;
  const ex = {
    ...rest,
    preferences,
    skills,
    coop,
    education: [EducationSchema.parse({})],
    experience: [ExperienceSchema.parse({})],
    projects: [ProjectSchema.parse({})],
    extracurriculars: [ExtracurricularSchema.parse({})],
  };
  return JSON.stringify(ex);
}
