// What the Profile's pickers offer. A value is worded the way the autofill rules read it (services/mapFields.ts), so it
// may be shorter than its text: raceDecision matches a value's last word, statusDecision looks for "citizen".
import { canonicalCountry, canonicalRegion, COUNTRY_CODES, regionCountry, REGIONS } from "../shared/constants";
import { digitsOnly, normalize } from "../shared/normalize";

export type Options = [value: string, text: string][];
/** Two answers are the same one when this gives the same text for both: "USA" and "United States". */
export type Same = (answer: string) => string;

export const same = (names: string[]): Options => names.map((n) => [n, n]);
export const UNSET: Options = [["", "Unset"]];
export const DECLINE: Options = [["decline", "Decline to answer"]];

/** The option an answer means, by its value or its text. */
export const optionFor = (answer: string, options: Options, key: Same = normalize) =>
  options.find(([v]) => v === answer) ??
  (key(answer) ? options.find(([v, t]) => key(v) === key(answer) || normalize(t) === normalize(answer)) : undefined);

/** Options matching what was typed, best first: the one it names, then those starting with it, then those holding it. */
export function searchOptions(query: string, options: Options, key?: Same): Options {
  const q = normalize(query);
  if (!q) return options;
  const exact = optionFor(query, options, key);
  const rank = (o: Options[number]) => {
    const t = normalize(o[1]);
    return o === exact ? 0 : t.startsWith(q) ? 1 : t.includes(` ${q}`) ? 2 : t.includes(q) ? 3 : 4;
  };
  return options.filter((o) => rank(o) < 4).sort((a, b) => rank(a) - rank(b));
}

const byText = (a: Options[number], b: Options[number]) => a[1].localeCompare(b[1], "en");
/** The options with these values moved to the top: the likely answers of a long list. */
const first = (values: string[], options: Options): Options => [
  ...values.flatMap((v) => options.filter((o) => o[0] === v)),
  ...options.filter((o) => !values.includes(o[0])),
];

const long = new Intl.DisplayNames(["en"], { type: "region" });
const short = new Intl.DisplayNames(["en"], { type: "region", style: "short" });
/** Named as forms list them: "Hong Kong", not Intl's "Hong Kong SAR China". */
const countryName = (code: string) => (/^(HK|MO|PS|MM)$/.test(code) ? short : long).of(code)!;
export const COUNTRIES = first(["Canada", "United States"], same(COUNTRY_CODES.map(countryName)).sort(byText));
export const sameCountry: Same = (s) => canonicalCountry(s) ?? normalize(s);

/** The provinces or states of Canada or the United States; none for any other country, whose regions are typed in. */
export const regionsOf = (country: string): Options =>
  same(REGIONS.map(([, name]) => name).filter((name) => regionCountry(name) === canonicalCountry(country))).sort(
    byText,
  );
export const sameRegion: Same = (s) => canonicalRegion(s) ?? normalize(s);

/** Calling codes, each with the countries using it. */
const DIAL =
  "1 US CA AG AI AS BB BM BS DM DO GD GU JM KN KY LC MP MS PR SX TC TT VC VG VI,7 RU KZ,20 EG,27 ZA,30 GR,31 NL,32 BE,33 FR,34 ES,36 HU,39 IT VA,40 RO,41 CH,43 AT,44 GB GG IM JE,45 DK,46 SE,47 NO SJ,48 PL,49 DE,51 PE,52 MX,53 CU,54 AR,55 BR,56 CL,57 CO,58 VE,60 MY,61 AU CC CX,62 ID,63 PH,64 NZ,65 SG,66 TH,81 JP,82 KR,84 VN,86 CN,90 TR,91 IN,92 PK,93 AF,94 LK,95 MM,98 IR,211 SS,212 MA EH,213 DZ,216 TN,218 LY,220 GM,221 SN,222 MR,223 ML,224 GN,225 CI,226 BF,227 NE,228 TG,229 BJ,230 MU,231 LR,232 SL,233 GH,234 NG,235 TD,236 CF,237 CM,238 CV,239 ST,240 GQ,241 GA,242 CG,243 CD,244 AO,245 GW,246 IO,248 SC,249 SD,250 RW,251 ET,252 SO,253 DJ,254 KE,255 TZ,256 UG,257 BI,258 MZ,260 ZM,261 MG,262 RE YT,263 ZW,264 NA,265 MW,266 LS,267 BW,268 SZ,269 KM,290 SH,291 ER,297 AW,298 FO,299 GL,350 GI,351 PT,352 LU,353 IE,354 IS,355 AL,356 MT,357 CY,358 FI AX,359 BG,370 LT,371 LV,372 EE,373 MD,374 AM,375 BY,376 AD,377 MC,378 SM,380 UA,381 RS,382 ME,383 XK,385 HR,386 SI,387 BA,389 MK,420 CZ,421 SK,423 LI,500 FK,501 BZ,502 GT,503 SV,504 HN,505 NI,506 CR,507 PA,508 PM,509 HT,590 GP BL MF,591 BO,592 GY,593 EC,594 GF,595 PY,596 MQ,597 SR,598 UY,599 CW BQ,670 TL,672 NF,673 BN,674 NR,675 PG,676 TO,677 SB,678 VU,679 FJ,680 PW,681 WF,682 CK,683 NU,685 WS,686 KI,687 NC,688 TV,689 PF,690 TK,691 FM,692 MH,850 KP,852 HK,853 MO,855 KH,856 LA,880 BD,886 TW,960 MV,961 LB,962 JO,963 SY,964 IQ,965 KW,966 SA,967 YE,968 OM,970 PS,971 AE,972 IL,973 BH,974 QA,975 BT,976 MN,977 NP,992 TJ,993 TM,994 AZ,995 GE,996 KG,998 UZ";
export const DIAL_CODES: Options = DIAL.split(",").map((row) => {
  const [code, ...countries] = row.split(" ");
  return [`+${code}`, `+${code} ${countries.map(countryName).join(", ")}`];
});
export const sameDialCode: Same = (s) => digitsOnly(s).replace(/^0+/, "");

const currency = new Intl.DisplayNames(["en"], { type: "currency" });
export const CURRENCIES = first(
  ["CAD", "USD", "EUR", "GBP"],
  Intl.supportedValuesOf("currency").map((c) => [c, `${c} – ${currency.of(c)}`]),
);

export const LANGUAGES = first(
  ["English", "French", "Spanish", "Mandarin", "Cantonese"],
  same(
    "Afrikaans,Albanian,American Sign Language,Amharic,Arabic,Armenian,Azerbaijani,Basque,Belarusian,Bengali,Bosnian,Bulgarian,Burmese,Cantonese,Catalan,Cebuano,Croatian,Czech,Danish,Dari,Dutch,English,Estonian,Farsi,Finnish,French,Galician,Georgian,German,Greek,Gujarati,Haitian Creole,Hausa,Hebrew,Hindi,Hungarian,Icelandic,Igbo,Indonesian,Irish,Italian,Japanese,Kannada,Kazakh,Khmer,Korean,Kurdish,Kyrgyz,Lao,Latin,Latvian,Lithuanian,Macedonian,Malay,Malayalam,Maltese,Mandarin,Marathi,Mongolian,Nepali,Norwegian,Pashto,Polish,Portuguese,Punjabi,Romanian,Russian,Serbian,Sinhala,Slovak,Slovenian,Somali,Spanish,Swahili,Swedish,Tagalog,Tamil,Telugu,Thai,Tibetan,Turkish,Ukrainian,Urdu,Uzbek,Vietnamese,Welsh,Xhosa,Yoruba,Zulu".split(
      ",",
    ),
  ),
);
export const PROFICIENCIES = same([
  "Native",
  "Fluent",
  "Advanced",
  "Professional working",
  "Intermediate",
  "Conversational",
  "Basic",
]);

export const TITLES = same(["Mr.", "Ms.", "Mrs.", "Miss", "Mx.", "Dr."]);
export const PRONOUNS = same(["she/her", "he/him", "they/them", "she/they", "he/they"]);
export const GENDERS: Options = [
  ["Female", "Woman / female"],
  ["Male", "Man / male"],
  ["Non-binary", "Non-binary"],
];
export const sameGender: Same = (s) =>
  normalize(s)
    .replace(/^woman$/, "female")
    .replace(/^man$/, "male");
export const ORIENTATIONS: Options = [
  ["Heterosexual", "Heterosexual / straight"],
  ...same(["Gay", "Lesbian", "Bisexual", "Pansexual", "Asexual", "Queer"]),
];
export const sameOrientation: Same = (s) => normalize(s).replace(/^straight$/, "heterosexual");
export const RACES: Options = [
  ...same(["East Asian", "South Asian", "Southeast Asian"]),
  ["Black", "Black / African descent"],
  ["Hispanic or Latino", "Hispanic / Latino"],
  ["Middle Eastern", "Middle Eastern / North African"],
  ["White", "White / European descent"],
  ["Indigenous", "Indigenous (First Nations, Inuit, Métis)"],
  ...same(["American Indian or Alaska Native", "Native Hawaiian or Pacific Islander"]),
];
export const VETERAN = same([
  "I am not a veteran",
  "I am not a protected veteran",
  "I am a veteran, but not a protected veteran",
  "I am a protected veteran",
]);

export const WORK_STATUSES: Options = [
  ["None", "None (not authorized to work there)"],
  ["Citizen", "Citizen"],
  ["Permanent resident", "Permanent resident (green card in the US)"],
  ...same([
    "Study permit (co-op eligible)",
    "Study permit",
    "Post-graduation work permit",
    "Open work permit",
    "Employer-specific work permit",
    "F-1 student visa (CPT / OPT)",
    "J-1 visa",
    "H-1B visa",
    "TN visa",
    "Refugee or protected person",
  ]),
];
export const CLEARANCES = same([
  "Reliability status (Canada)",
  "Secret (Canada)",
  "Top Secret (Canada)",
  "Confidential (US)",
  "Secret (US)",
  "Top Secret (US)",
  "Top Secret / SCI (US)",
]);

export const GPA_SCALES: Options = [...same(["4.0", "4.3", "4.33", "4.5", "5.0", "7.0", "9.0", "10.0", "12.0"])];
export const sameNumber: Same = (s) => {
  const n = s.replace("%", "").trim();
  return n && Number.isFinite(Number(n)) ? String(Number(n)) : "";
};
const nth = (n: number) => `${n}${["st", "nd", "rd"][n - 1] ?? "th"}`;
export const YEAR_LEVELS = same([...[1, 2, 3, 4, 5].map((n) => `${nth(n)} year`), "Graduate student", "Graduated"]);
export const WORK_TERMS = same([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${nth(n)} work term`));
export const EMPLOYMENT_TYPES = same([
  "Co-op",
  "Internship",
  "Full-time",
  "Part-time",
  "Contract",
  "Temporary",
  "Freelance",
]);
export const ROLE_TYPES = [...EMPLOYMENT_TYPES, ...same(["Self-employed", "Apprenticeship", "Volunteer"])];
export const TRAVEL: Options = [
  ["0", "No travel"],
  ...[10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90].map((n): Options[number] => [String(n), `Up to ${n}%`]),
  ["100", "Any amount (100%)"],
];
export const NOTICE_PERIODS = same(["Immediately", "1 week", "2 weeks", "3 weeks", "1 month", "2 months", "3 months"]);
export const HEARD = same([
  "Company website",
  "LinkedIn",
  "Indeed",
  "Glassdoor",
  "Handshake",
  "Job board",
  "School job board",
  "Career fair",
  "Social media",
  "Search engine",
  "Recruiter",
]);
export const NONE = same(["None"]);
