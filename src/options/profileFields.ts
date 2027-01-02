// Declarative layout of the profile editor: one sub-page per top-level §7 group.
import { acceptedLengths, LENGTHS, MONTH_NAMES } from "../shared/availability";
import { DURATIONS } from "../shared/experience";
import {
  EducationSchema,
  ExperienceSchema,
  ExtracurricularSchema,
  PROGRAMMING_LANGUAGES,
  ProjectSchema,
  ReferenceSchema,
  WorkAuthEntrySchema,
} from "../shared/profileSchema";
import type { Profile } from "../shared/types";
import * as c from "./choices";
import type { Format } from "./components/controls";

export type FieldSpec = {
  path: string;
  label: string;
  help: string;
  extra?: FieldSpec;
  wide?: true;
  /** Shown only for these profiles. */
  when?: (p: Profile) => boolean;
} & (
  | { k: "text" | "email" | "url" | "date" | "month" | "textarea" | "yn" | "ynd" | "tags" | "bool" | Format }
  /** "picks": a grid of on/off buttons this many wide, plus All; each option's own text is its spoken name. */
  | { k: "picks"; options: [string, string][]; columns: number }
  /** One of a few answers, side by side. */
  | { k: "choice"; options: [string, string][] }
  /** The same buttons, clicked in order of preference. */
  | { k: "rank"; options: (p: Profile) => [string, string][]; columns: number; empty: string; unranked: string }
  /** `other`: the text of the option that opens a box for an answer not listed, held to `format`. */
  | { k: "select"; options: c.Options; same?: c.Same; other?: string; format?: Format | "date" }
  /** A long list, searched by typing. Options may depend on the profile; with none, it is typed in. */
  | { k: "search"; options: c.Options | ((p: Profile) => c.Options); same?: c.Same; other?: boolean }
  | { k: "multi"; options: c.Options; other?: boolean; decline?: boolean }
  /** One of the options for each name the profile lists. */
  | { k: "perName"; names: (p: Profile) => string[]; options: c.Options }
);

export interface CardSpec {
  card: true;
  path: string;
  title: string;
  make: () => object;
  /** An inner array stacks its fields in one grid cell. */
  fields: (FieldSpec | FieldSpec[])[];
}

export interface GroupSpec {
  id: string;
  title: string;
  intro: string;
  /** Titles of the page's panels, by the path of the item each starts at; without them, one untitled panel. */
  panels?: Record<string, string>;
  /** In the order the AI is told of blank ones (unsetFields.ts), too. */
  items: (FieldSpec | CardSpec)[];
}

const t = (path: string, label: string, help: string, k: FieldSpec["k"] = "text") =>
  ({ path, label, help, k }) as FieldSpec;

const OTHER = "Other…";
/** One of a few answers, or none yet. */
const pick = (
  path: string,
  label: string,
  help: string,
  options: c.Options,
  more: { same?: c.Same; other?: string; format?: Format | "date" } = { other: OTHER },
): FieldSpec => ({ path, label, help, k: "select", options: [...c.UNSET, ...options], ...more });
const search = (
  path: string,
  label: string,
  help: string,
  options: c.Options | ((p: Profile) => c.Options),
  more: { same?: c.Same; other?: boolean } = {},
): FieldSpec => ({ path, label, help, k: "search", options, ...more });

export const PROFILE_GROUPS: GroupSpec[] = [
  {
    id: "personal",
    title: "Personal",
    intro: "Contact details. These fill instantly without AI when a field's label or autocomplete hint is unambiguous.",
    panels: {
      "personal.firstName": "Name",
      "personal.email": "Contact and date of birth",
      "personal.address.line1": "Address",
      "personal.links.linkedin": "Links",
    },
    items: [
      t("personal.firstName", "First name", "Your legal first name, used for “First name” fields."),
      t("personal.middleName", "Middle name", "Used only when a form asks for a middle name."),
      t("personal.lastName", "Last name", "Your legal last name / surname."),
      t(
        "personal.preferredName",
        "Preferred name",
        "Filled into “Preferred name” fields; falls back to your first name.",
      ),
      t("personal.namePronunciation", "Name pronunciation", "How your name is said, e.g. shi-VAWN."),
      pick("personal.title", "Title", "Filled only where a form asks for one; never taken from your gender.", c.TITLES),
      pick("personal.pronouns", "Pronouns", "Filled only where pronouns are asked.", c.PRONOUNS),
      t("personal.email", "Email", "The address employers should contact.", "email"),
      t("personal.schoolEmail", "School email", "Filled only where a school or university email is asked.", "email"),
      search(
        "personal.phone.countryCode",
        "Phone country code",
        "Used when a form has a separate country-code field.",
        c.DIAL_CODES,
        { same: c.sameDialCode },
      ),
      t(
        "personal.phone.number",
        "Phone number",
        "Without the country code; it is reformatted to match each form's placeholder.",
        "phone",
      ),
      {
        k: "select",
        path: "personal.phone.type",
        label: "Phone type",
        help: "Answers “Phone type” dropdowns.",
        options: [
          ["", "Unset"],
          ["mobile", "Mobile"],
          ["home", "Home"],
        ],
      },
      t(
        "personal.dateOfBirth",
        "Date of birth",
        "Rarely asked. Filled only when a field explicitly asks for birth date.",
        "date",
      ),
      t("personal.address.line1", "Address line 1", "Street address."),
      t("personal.address.line2", "Address line 2", "Apartment, suite or unit."),
      t("personal.address.city", "City", "City you live in."),
      search(
        "personal.address.country",
        "Country",
        "Its two-letter code, e.g. CA, is filled where a form asks for that.",
        c.COUNTRIES,
        { same: c.sameCountry },
      ),
      search(
        "personal.address.region",
        "Province / state",
        "A list for Canada and the United States, with its short code, e.g. BC, filled where a form asks for that. Other countries: the full name.",
        (p) => c.regionsOf(p.personal.address.country),
        { same: c.sameRegion },
      ),
      {
        ...t(
          "personal.address.regionCode",
          "Province / state code",
          "Short code, e.g. BY. Used when a field only fits 2–3 characters.",
        ),
        when: (p) => !c.regionsOf(p.personal.address.country).length,
      },
      t("personal.address.postalCode", "Postal / ZIP code", "Filled into postal or ZIP fields."),
      t("personal.links.linkedin", "LinkedIn URL", "Filled into LinkedIn fields.", "url"),
      t("personal.links.github", "GitHub URL", "Filled into GitHub fields.", "url"),
      t("personal.links.portfolio", "Portfolio URL", "Used for portfolio / personal website fields.", "url"),
      t("personal.links.website", "Website", "Used for website fields when no portfolio is set.", "url"),
      {
        card: true,
        path: "personal.links.other",
        title: "Other link",
        make: () => ({ label: "", url: "" }),
        fields: [t("label", "Label", "What the link is, e.g. “Kaggle”."), t("url", "URL", "The full address.", "url")],
      },
    ],
  },
  {
    id: "workAuthorization",
    title: "Work authorization",
    intro: "Eligibility questions are answered only from these explicit values; anything unset is flagged for you.",
    panels: {
      "workAuthorization.entries": "Countries",
      "workAuthorization.securityClearance": "Eligibility",
    },
    items: [
      {
        card: true,
        path: "workAuthorization.entries",
        title: "Country",
        make: () => WorkAuthEntrySchema.parse({}),
        fields: [
          search("country", "Country", "The country this entry applies to.", c.COUNTRIES, { same: c.sameCountry }),
          t(
            "authorized",
            "Legally authorized to work there now",
            "Answers “Are you legally authorized to work in …?”.",
            "yn",
          ),
          pick("status", "Status", "Your status in this country.", c.WORK_STATUSES),
          t("requiresSponsorshipNow", "Requires sponsorship now", "Answers “Do you require visa sponsorship?”.", "yn"),
          t(
            "requiresSponsorshipFuture",
            "Requires sponsorship in future",
            "Answers “Will you require sponsorship in the future?”.",
            "yn",
          ),
          t("notes", "Notes", "Extra context the AI may use, e.g. permit expiry."),
        ],
      },
      pick("workAuthorization.securityClearance", "Security clearance", "Only one you hold now.", [
        ["None", "None"],
        ...c.CLEARANCES,
      ]),
      t("workAuthorization.over18", "18 or older", "Answers “Are you at least 18 years old?”.", "yn"),
      t(
        "workAuthorization.hasSin",
        "Valid Canadian SIN",
        "Answers “Do you have a valid Social Insurance Number (SIN)?”. The number itself is never filled.",
        "yn",
      ),
      t(
        "workAuthorization.noOtherCitizenship",
        "I do not have citizenship in other countries",
        "Only the countries above with status Citizen. Answers “Are you a citizen of Cuba, Iran, …?”.",
        "yn",
      ),
    ],
  },
  {
    id: "education",
    title: "Education",
    intro: "The first entry is treated as your current/most relevant program.",
    panels: {
      education: "Schools",
      "highSchool.name": "High school",
    },
    items: [
      {
        card: true,
        path: "education",
        title: "School",
        make: () => EducationSchema.parse({}),
        fields: [
          t("school", "School", "Full name, e.g. University of Toronto."),
          t("degree", "Degree", "e.g. Bachelor of Science."),
          {
            k: "select",
            path: "degreeLevel",
            label: "Degree level",
            help: "Answers “What level of degree are you pursuing?”.",
            options: [
              ["", "Unset"],
              ["diploma", "Diploma / certificate"],
              ["associate", "Associate"],
              ["bachelor", "Bachelor's"],
              ["master", "Master's"],
              ["doctorate", "Doctorate (PhD)"],
            ],
          },
          t("major", "Major", "Your main field of study."),
          t("minor", "Minor", "Optional."),
          t("startDate", "Start", "When you started.", "month"),
          t("endDate", "End", "When you finished (leave empty if ongoing).", "month"),
          t("expectedGraduation", "Expected graduation", "Answers graduation-date questions.", "month"),
          t("currentlyEnrolled", "Currently enrolled", "Answers “Are you currently a student?”.", "yn"),
          t("gpa", "GPA", "A number, e.g. 3.8.", "decimal"),
          pick("gpaScale", "GPA scale", "The highest GPA your school gives.", c.GPA_SCALES, {
            same: c.sameNumber,
            other: OTHER,
            format: "decimal",
          }),
          t("gpaPercent", "GPA percentage", "Out of 100, for forms that ask for a percentage, e.g. 85.", "decimal"),
          pick("yearLevel", "Year level", "The year you are in now.", c.YEAR_LEVELS),
          t(
            "creditsCompleted",
            "Credits completed",
            "Answers “How many credits have you completed?”, e.g. 90.",
            "decimal",
          ),
          t("honors", "Honours / awards", "Dean's list, scholarships, etc."),
          t(
            "relevantCourses",
            "Relevant courses",
            "Press Enter after each course. Use names, not codes, e.g. Databases.",
            "tags",
          ),
        ],
      },
      t("highSchool.name", "High school", "Asked by some internship forms; kept apart from your degrees."),
      t("highSchool.graduationYear", "High school graduation year", "e.g. 2024.", "digits"),
    ],
  },
  {
    id: "coop",
    title: "Co-op / internship",
    intro: "Answers co-op specific questions such as work-term number and when you can intern.",
    panels: {
      "coop.inCoopProgram": "Program and experience",
      "coop.availableMonths": "Availability",
      "coop.advisorName": "Advisor and program details",
    },
    items: [
      t("coop.inCoopProgram", "In a co-op program", "Answers “Are you enrolled in a co-op program?”.", "yn"),
      t("coop.programName", "Program name", "e.g. Science Co-op."),
      pick(
        "coop.workTermNumber",
        "Work term number",
        "The work term you are applying for: your 2nd if you have finished one.",
        c.WORK_TERMS,
      ),
      t(
        "coop.workTermsCompleted",
        "Work terms completed",
        "Answers “How many work terms have you completed?”.",
        "digits",
      ),
      t(
        "coop.internshipsCompleted",
        "Internships completed",
        "Answers “How many internships have you had?”.",
        "digits",
      ),
      {
        k: "picks",
        path: "coop.availableMonths",
        label: "Available months",
        help: "Months you can intern in, in any year. An internship suits you when all its months are selected. The exact dates are in Preferences.",
        options: MONTH_NAMES.map((m) => [m, m.slice(0, 3)]),
        columns: 6,
      },
      {
        k: "picks",
        path: "coop.acceptableTermLengths",
        label: "Acceptable internship lengths",
        help: "In months. Select every length you would accept, e.g. 4 and 8. All also accepts longer ones. A question that offers none of them is left for you if it's required, and blank if it's optional.",
        options: LENGTHS.map((l) => [l, String(parseInt(l))]),
        columns: 8,
      },
      {
        k: "choice",
        path: "coop.preferredTermLength",
        label: "Preferred internship length",
        help: "Which of your acceptable lengths to give when a job leaves it open; a length the job asks for comes first. Employers typically prefer the longest internship length available.",
        options: [
          ["", "Longest"],
          ["shortest", "Shortest"],
          ["ranking", "Ranking"],
        ],
      },
      {
        k: "rank",
        path: "coop.termLengthRanking",
        label: "Rank your internship lengths",
        help: "Click lengths in the order you prefer, and again to remove one. The rest come last, longest first.",
        options: (p) => acceptedLengths(p.coop).map((l) => [l, String(parseInt(l))]),
        columns: 8,
        empty: "Select acceptable internship lengths first.",
        unranked: "No order yet: longest first.",
        when: (p) => p.coop.preferredTermLength === "ranking",
      },
      t("coop.advisorName", "Advisor's name", "Your co-op advisor or coordinator, e.g. Grace Hopper."),
      t("coop.advisorEmail", "Advisor's email", "Filled only where your co-op advisor's contact is asked.", "email"),
      t(
        "coop.rankMatch",
        "Rank and match",
        "Answers “Does your co-op program follow a rank/match process?”: students and employers rank each other.",
        "yn",
      ),
      t("coop.studentNumber", "Student number", "Filled only where a student number is requested."),
    ],
  },
  {
    id: "experience",
    title: "Experience",
    intro: "Used for “current employer” style questions and as essay material.",
    panels: { "preferences.experienceRoundUp": "Experience requirements", experience: "Roles" },
    items: [
      {
        k: "select",
        path: "preferences.experienceRoundUp",
        label: "Round up my experience",
        help: "If a job asks for a little more experience than you have, answers may go this far above it. Beyond that, they're truthful.",
        options: [
          ["none", "Never"],
          ["6 months", "Up to 6 months"],
          ["1 year", "Up to 1 year"],
          ["2 years", "Up to 2 years"],
          ["any", "Always meet the requirement"],
        ],
      },
      {
        card: true,
        path: "experience",
        title: "Role",
        make: () => ExperienceSchema.parse({}),
        fields: [
          t("title", "Title", "Your job title."),
          t("company", "Company", "Employer name."),
          t("location", "Location", "City, region."),
          pick("employmentType", "Type", "Internships and co-ops are told apart from other experience.", c.ROLE_TYPES),
          t("startDate", "Start", "Start month.", "month"),
          {
            ...t("endDate", "End", "End month (leave empty if current).", "month"),
            extra: t("current", "I currently work here", "", "bool"),
          },
          t("reasonForLeaving", "Reason for leaving", "Filled only where a form asks, e.g. My contract ended."),
          {
            ...t("description", "Description", "What you did and achieved; essays draw from this.", "textarea"),
            wide: true,
          },
        ],
      },
    ],
  },
  {
    id: "projects",
    title: "Projects",
    intro: "Projects the AI may mention in essays.",
    items: [
      {
        card: true,
        path: "projects",
        title: "Project",
        make: () => ProjectSchema.parse({}),
        fields: [
          [t("name", "Name", "Project name."), t("url", "URL", "Link to code or demo.", "url")],
          t("tech", "Tech", "Languages and tools. Press Enter after each.", "tags"),
          { ...t("description", "Description", "What it does and your role.", "textarea"), wide: true },
        ],
      },
    ],
  },
  {
    id: "extracurriculars",
    title: "Extracurriculars",
    intro: "Clubs, teams, volunteering and other activities the AI may mention in essays.",
    items: [
      {
        card: true,
        path: "extracurriculars",
        title: "Activity",
        make: () => ExtracurricularSchema.parse({}),
        fields: [
          t("role", "Role", "e.g. President, Member, Volunteer."),
          t("organization", "Organization", "Club, team or group name."),
          t("location", "Location", "City, region."),
          t("startDate", "Start", "Start month.", "month"),
          {
            ...t("endDate", "End", "End month (leave empty if ongoing).", "month"),
            extra: t("current", "I'm currently involved", "", "bool"),
          },
          {
            ...t("description", "Description", "What you did and achieved; essays draw from this.", "textarea"),
            wide: true,
          },
        ],
      },
    ],
  },
  {
    id: "skills",
    title: "Skills",
    intro: "Used for skill checklists and essays.",
    panels: {
      "skills.technical": "Skills",
      "skills.languages": "Languages",
      "skills.certifications": "Certifications",
    },
    items: [
      t("skills.technical", "Technical skills", "e.g. Python, React. Press Enter after each.", "tags"),
      {
        k: "perName",
        path: "skills.experience",
        label: "Experience with each skill",
        help: "Answers “How many years of Python?”. Not set: worked out from your jobs and résumé.",
        names: (p) => p.skills.technical,
        options: [["", "Not set"], ...c.same(DURATIONS)],
        when: (p) => p.skills.technical.length > 0,
      },
      t(
        "skills.levels",
        "Skill levels",
        "Answers “Skill level” and “Rate your Python”, e.g. Python: advanced; Rust: beginner; the rest: intermediate. If left blank, the AI picks the strongest level your Profile and résumé don't contradict.",
      ),
      t("skills.soft", "Soft skills", "e.g. Communication, Leadership.", "tags"),
      {
        k: "select",
        path: "skills.preferredProgrammingLanguage",
        label: "Preferred programming language",
        help: "Answers “Which language will you use for the interview / online assessment?”.",
        options: [["", "Unset"], ...PROGRAMMING_LANGUAGES.map((l): [string, string] => [l, l])],
      },
      {
        card: true,
        path: "skills.languages",
        title: "Language",
        make: () => ({ language: "", proficiency: "" }),
        fields: [
          search("language", "Language", "Type one that isn't listed to add it.", c.LANGUAGES, { other: true }),
          pick("proficiency", "Proficiency", "Matched to the closest level a form offers.", c.PROFICIENCIES),
        ],
      },
      {
        card: true,
        path: "skills.certifications",
        title: "Certification",
        make: () => ({ name: "", issuer: "", date: "" }),
        fields: [
          t("name", "Name", "Certification name."),
          t("issuer", "Issuer", "Who issued it."),
          t("date", "Date", "When you earned it.", "month"),
        ],
      },
    ],
  },
  {
    id: "preferences",
    title: "Preferences",
    intro: "Availability, location and compensation answers.",
    panels: {
      "preferences.willingToRelocate": "Location",
      "preferences.earliestStartDate": "Availability",
      "preferences.desiredCompensation.amount": "Pay",
      "preferences.willingToTravelPercent": "Job type, hours and travel",
    },
    items: [
      t("preferences.willingToRelocate", "Willing to relocate", "Answers relocation questions by meaning.", "yn"),
      t("preferences.relocationNotes", "Relocation notes", "e.g. Anywhere in Canada."),
      t("preferences.preferredLocations", "Preferred locations", "Cities or regions. Press Enter after each.", "tags"),
      {
        k: "multi",
        path: "preferences.workArrangement",
        label: "Work arrangement",
        help: "Arrangements you accept.",
        options: [
          ["onsite", "On-site"],
          ["hybrid", "Hybrid"],
          ["remote", "Remote"],
        ],
      },
      t(
        "preferences.earliestStartDate",
        "Earliest start date",
        "First day you can work. Answers start-date and availability questions, e.g. whether you can work the whole internship from May 4 to Aug 31.",
        "date",
      ),
      t(
        "preferences.availableUntil",
        "Available until",
        'Last day you can work (e.g. end of term). "Can you work the whole internship / these dates?" is answered Yes only when they fit between your earliest start date and this date, in your Available months.',
        "date",
      ),
      pick(
        "preferences.fullTimeStart",
        "Full-time start",
        "When you could start a permanent job, e.g. after a return offer. “Immediately after graduation” uses your Expected graduation.",
        [["graduation", "Immediately after graduation"]],
        { other: "On a date…", format: "date" },
      ),
      t(
        "preferences.desiredCompensation.amount",
        "Lowest pay",
        "The least you'd enter for desired compensation, e.g. 25 or 80000.",
        "decimal",
      ),
      search("preferences.desiredCompensation.currency", "Currency", "The currency of your lowest pay.", c.CURRENCIES),
      {
        k: "select",
        path: "preferences.desiredCompensation.period",
        label: "Per",
        help: "Hourly or yearly; converted (40 h × 52 weeks) when a form asks for the other.",
        options: [
          ["", "Unset"],
          ["hour", "Hour"],
          ["year", "Year"],
        ],
      },
      {
        k: "select",
        path: "preferences.desiredCompensation.strategy",
        label: "Pay to enter",
        help: "When the posting lists a pay range; otherwise your lowest pay. Never below your lowest pay.",
        options: [
          ["", "Always my lowest pay"],
          ["min", "Range minimum"],
          ["q1", "Lower quarter of the range"],
          ["mid", "Range midpoint"],
          ["q3", "Upper quarter of the range"],
          ["max", "Range maximum"],
        ],
      },
      t("preferences.desiredCompensation.notes", "Compensation notes", "e.g. Negotiable."),
      pick("preferences.willingToTravelPercent", "Willing to travel", "Share of your working time.", c.TRAVEL, {
        same: c.sameNumber,
      }),
      pick("preferences.noticePeriod", "Notice period", "How soon you could start after an offer.", c.NOTICE_PERIODS),
      {
        k: "multi",
        path: "preferences.employmentTypes",
        label: "Employment types",
        help: "Types you accept.",
        options: c.EMPLOYMENT_TYPES,
        other: true,
      },
      t(
        "preferences.hoursPerWeek",
        "Hours per week",
        'e.g. 40. Below 35 answers No to "Can you work full-time for the whole internship?"',
        "decimal",
      ),
      t("preferences.canWorkWeekends", "Can work weekends", "Answers weekend availability questions.", "yn"),
      t("preferences.canWorkShifts", "Can work shifts", "Answers shift-work questions.", "yn"),
    ],
  },
  {
    id: "background",
    title: "Background",
    intro: "Legal and background-check answers. Unset values are always flagged for you.",
    panels: {
      "background.hasDriversLicense": "Driving",
      "background.consentToBackgroundCheck": "Background checks",
      "background.previouslyEmployedHereDefault": "Employers",
      "background.nonCompeteOrRestrictions": "Commitments and conflicts",
      "background.consentToInterviewRecording": "Consents",
    },
    items: [
      t("background.hasDriversLicense", "Driver's license", "Answers “Do you have a valid driver's license?”.", "yn"),
      t("background.hasVehicle", "Access to a vehicle", "Answers vehicle-access questions.", "yn"),
      t(
        "background.consentToBackgroundCheck",
        "Consent to background check",
        "Answers background-check consent questions.",
        "yn",
      ),
      t("background.consentToDrugTest", "Consent to drug test", "Answers drug-test consent questions.", "yn"),
      t(
        "background.criminalRecord",
        "Criminal record",
        "“Decline” picks a decline-to-answer option when offered.",
        "ynd",
      ),
      t(
        "background.previouslyEmployedHereDefault",
        "Previously worked at the company",
        "Default for “Have you worked here before?”.",
        "yn",
      ),
      t(
        "background.relativesEmployedHereDefault",
        "Relatives work at the company",
        "Default for “Do you know anyone who works here?”.",
        "yn",
      ),
      t(
        "background.contactCurrentEmployer",
        "May contact current employer",
        "Answers “May we contact your current employer?”.",
        "yn",
      ),
      t(
        "background.contactPastEmployers",
        "May contact past employers",
        "Answers “May we contact your previous employers?”.",
        "yn",
      ),
      pick(
        "background.nonCompeteOrRestrictions",
        "Non-compete / restrictions",
        "Agreements that limit where you can work.",
        c.NONE,
        { other: "Yes: describe…" },
      ),
      pick(
        "background.offerDeadlines",
        "Offer deadlines",
        "Answers “Do you have any upcoming offer deadlines?”. Unset leaves it to you.",
        c.NONE,
        { other: "Yes: describe…" },
      ),
      pick(
        "background.outsideActivities",
        "Outside business activities",
        "Advisory, consulting or board roles, side businesses you'd keep.",
        c.NONE,
        { other: "Yes: describe…" },
      ),
      pick(
        "background.governmentTies",
        "Government employment / officials",
        "Current or past government work, or close ties to government officials.",
        c.NONE,
        { other: "Yes: describe…" },
      ),
      t(
        "background.consentToInterviewRecording",
        "Consent to interview recording",
        "Answers opt-ins to AI notetakers or recorded / transcribed interviews, including required questions. Overrides Behavior's consent settings. Unset flags the question for you.",
        "yn",
      ),
      t(
        "background.consentToAiReview",
        "Consent to AI review of application",
        "Answers whether AI tools may assess your application, including required questions. Overrides Behavior's consent settings. Unset flags the question for you.",
        "yn",
      ),
      t(
        "background.consentToJobOpportunities",
        "New job opportunities",
        "Answers opt-ins to hear about other or future roles (job alerts, talent community), including required questions. Overrides Behavior's consent settings. Unset flags the question for you.",
        "yn",
      ),
      t(
        "background.consentToMarketing",
        "Marketing communications",
        "Answers opt-ins to marketing, advertising, sales or newsletter emails, including required questions. Overrides Behavior's consent settings. Unset flags the question for you.",
        "yn",
      ),
    ],
  },
  {
    id: "referral",
    title: "Referral and references",
    intro:
      "How you usually find jobs, and who can speak for you. References are filled only where a form asks for them, in this order: Reference 1 goes into a form's first.",
    panels: {
      "referral.howDidYouHearDefault": "Referral",
      "referral.references": "References",
    },
    items: [
      pick(
        "referral.howDidYouHearDefault",
        "How did you hear about us (default)",
        "Picked when a form lists it; otherwise (or if unset) a common option such as Company website or Job board, not a referral, without flagging it for review.",
        c.HEARD,
      ),
      t(
        "referral.referrerName",
        "Referrer name",
        "Leave empty if you have no referrer; referral fields are then skipped.",
      ),
      {
        card: true,
        path: "referral.references",
        title: "Reference",
        make: () => ReferenceSchema.parse({}),
        fields: [
          t("name", "Name", "Full name, e.g. Grace Hopper."),
          t("relationship", "Relationship", "Who they are to you, e.g. Former manager."),
          t("title", "Job title", "Their job title, e.g. Engineering Lead."),
          t("company", "Company", "Where they work, e.g. Acme Labs."),
          t("email", "Email", "e.g. grace@example.com.", "email"),
          t("phone", "Phone", "e.g. 604-555-0142.", "phone"),
        ],
      },
    ],
  },
  {
    id: "demographics",
    title: "Self-identification",
    intro:
      "Voluntary EEO / self-identification answers. “Decline” selects the prefer-not-to-say option; unset fields are flagged.",
    items: [
      pick("demographics.gender", "Gender", "Answers gender questions.", [...c.GENDERS, ...c.DECLINE], {
        same: c.sameGender,
        other: OTHER,
      }),
      t("demographics.transgender", "Transgender", "Answers transgender identity questions.", "ynd"),
      pick(
        "demographics.sexualOrientation",
        "Sexual orientation",
        "Answers sexual orientation questions.",
        [...c.ORIENTATIONS, ...c.DECLINE],
        { same: c.sameOrientation, other: OTHER },
      ),
      {
        k: "multi",
        path: "demographics.raceEthnicity",
        label: "Race / ethnicity",
        help: "One or more.",
        options: c.RACES,
        other: true,
        decline: true,
      },
      t("demographics.hispanicLatino", "Hispanic or Latino", "US EEO question.", "ynd"),
      pick("demographics.veteranStatus", "Veteran status", "US EEO question.", [...c.VETERAN, ...c.DECLINE]),
      t("demographics.disability", "Disability", "Answers disability self-identification.", "ynd"),
      t(
        "demographics.neurodivergent",
        "Neurodivergent",
        "Answers “Do you identify as neurodivergent?”. Unset flags the question; it isn't taken from Disability.",
        "ynd",
      ),
      t("demographics.indigenous", "Indigenous", "Canadian self-identification question.", "ynd"),
      t("demographics.visibleMinority", "Visible minority", "Canadian self-identification question.", "ynd"),
      t(
        "demographics.firstGenProfessional",
        "First-generation professional",
        "Answers “I identify as a first-generation professional”.",
        "ynd",
      ),
      t("demographics.lgbtq", "LGBTQ+ community", "Answers LGBTQ+ / 2SLGBTQIA+ community questions.", "ynd"),
    ],
  },
  {
    id: "essayGuidance",
    title: "Essay guidance",
    intro:
      "Shapes what AI writes for open-ended questions and cover letters. Drafts it types into a page are marked “AI draft – review”.",
    items: [
      t("essayGuidance.aboutMe", "About me", "A 1–2 paragraph bio the AI may draw from.", "textarea"),
      t(
        "essayGuidance.careerGoals",
        "Career goals",
        "Where you want to go; used for “why this role” answers.",
        "textarea",
      ),
      t("essayGuidance.strengthsToEmphasize", "Strengths to emphasize", "What drafts should highlight.", "textarea"),
      t("essayGuidance.tone", "Tone", "e.g. confident, warm, concise."),
      t("essayGuidance.thingsToAvoid", "Things to avoid", "Topics or phrases drafts must not use.", "textarea"),
    ],
  },
];

/** What nearly every application asks, for Setup. `required`: Setup counts it (some countries have no postal code). */
const ESSENTIAL_FIELDS: [path: string, required: boolean][] = [
  ["personal.firstName", true],
  ["personal.lastName", true],
  ["personal.email", true],
  ["personal.phone.countryCode", false],
  ["personal.phone.number", true],
  ["personal.address.line1", true],
  ["personal.address.city", true],
  ["personal.address.country", true],
  ["personal.address.region", false],
  ["personal.address.postalCode", false],
  ["workAuthorization.entries", false],
];
const ITEMS = new Map(PROFILE_GROUPS.flatMap((g) => g.items.map((i) => [i.path, i] as const)));

/** The same fields as on the Profile page. Not one of its groups: those are searched, and blank ones told to the AI. */
export const ESSENTIALS: GroupSpec = {
  id: "essentials",
  title: "Essentials",
  intro: "",
  panels: {
    "personal.firstName": "Name and contact",
    "personal.address.line1": "Address",
    "workAuthorization.entries": "Where you can work",
  },
  items: ESSENTIAL_FIELDS.map(([path]) => ITEMS.get(path)!),
};

/** The names of the essentials still blank. */
export function missingEssentials(p: Profile): string[] {
  const at = (path: string) =>
    path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], p);
  const blank = ESSENTIAL_FIELDS.filter(([path, required]) => required && !String(at(path) ?? "").trim()).map(
    ([path]) => (ITEMS.get(path) as FieldSpec).label,
  );
  const canWork = p.workAuthorization.entries.some((e) => e.country && e.authorized);
  return canWork ? blank : [...blank, "Where you can work"];
}
