// What the sidebar's search finds: every setting, by its label, section, page and help or other common words for it.
import { normalize } from "../shared/normalize";
import type { Options } from "./choices";
import { LABELS, SETTINGS_GROUPS, YOLO_GROUPS } from "./importData";
import { PROFILE_GROUPS, type FieldSpec } from "./profileFields";
import { PAGES, slug, type Page } from "./sections";

export interface Entry {
  /** Page, then the section to fall back on and the setting, for sections.ts to jump to. */
  href: string;
  label: string;
  /** "Page › section"; empty for a whole page. */
  place: string;
  words: string;
}

const pageOf = (title: string) => (Object.keys(PAGES) as Page[]).find((p) => PAGES[p] === title)!;
const entry = (page: Page, section: string, label: string, words = ""): Entry => ({
  href: `#/${[page, slug(section), label === section ? "" : slug(label)].filter(Boolean).join("/")}`,
  label,
  place: section && section !== label ? `${PAGES[page]} › ${section}` : PAGES[page],
  words,
});
const whole = (page: Page, words: string): Entry => ({ href: `#/${page}`, label: PAGES[page], place: "", words });

function profileEntries(): Entry[] {
  return PROFILE_GROUPS.flatMap((g) => {
    let panel = "";
    const add = (label: string, words: string, card = ""): Entry => ({
      href: `#/${["profile", g.id, slug(panel), slug(label)].filter(Boolean).join("/")}`,
      label,
      place: `${PAGES.profile} › ${g.title}${card && ` › ${card}`}`,
      words,
    });
    const field = (f: FieldSpec, card?: string): Entry[] => [
      add(f.label, f.help, card),
      ...(f.extra ? field(f.extra, card) : []),
    ];
    return [
      { href: `#/profile/${g.id}`, label: g.title, place: PAGES.profile, words: g.intro },
      ...g.items.flatMap((item) => {
        panel = g.panels?.[item.path] ?? panel;
        return "card" in item ? item.fields.flat().flatMap((f) => field(f, item.title)) : field(item);
      }),
    ];
  });
}

/** Words people may look for that a label lacks. */
const WORDS: Record<string, string> = {
  "settings.resumeUpload": "cv tailor",
  "settings.excludedHosts": "block disable website domain",
  "settings.optionalConsents": "decline accept text messages sms",
  "settings.autoAcceptAcknowledgements": "privacy terms agree",
  "settings.showBadges": "outline colors tags",
  "settings.learnPrompts": "remember learn",
  "settings.captchaTakeover": "robot helper mouse",
  "yolo.resumeUpload": "cv tailor",
  "yolo.queries": "keywords job title role",
  "yolo.locations": "country city region",
  "yolo.batchSize": "how many limit number daily",
  "yolo.intervalMin": "schedule timer how often",
  "yolo.skipCompanies": "exclude block blacklist",
  "yolo.excludeTitleWords": "exclude block senior",
  "yolo.aiRelevanceCheck": "synonyms matches relevance",
  "yolo.unclearTitles": "maybe strict vague ambiguous",
  "yolo.skipIneligible": "citizenship clearance degree graduation requirements",
  "yolo.realInput": "real clicks typing debugger bot captcha",
  "yolo.verifyLinks": "gmail confirm",
  "yolo.emailCodes": "gmail otp passcode verification",
};
/** Shown on the import preview, but not a setting on the page. */
const NOT_SETTINGS = ["yolo.enabled"];

/** Settings kept as one value or not in storage under their own name. */
const OTHERS: Entry[] = [
  whole("setup", "start wizard checklist"),
  whole("guide", "help how to tutorial popup badge colors keyboard shortcuts practice"),
  entry("documents", "How résumés are uploaded", "How résumés are uploaded", "cv upload mode"),
  entry("documents", "Your documents", "Your documents", "upload file pdf docx cv transcript primary résumé"),
  entry("documents", "AI tailoring", "Résumé for AI tailoring (.tex)", "latex upload cv"),
  entry("documents", "AI tailoring", "Fallback PDF (optional)", "latex upload résumé cv"),
  entry("documents", "AI tailoring", "AI tailoring prompt", "instructions résumé"),
  entry("documents", "Cover letters", "Cover letter template", "essay"),
  entry("documents", "Résumé text", "Résumé text", "extracted prefill cv"),
  whole("saved", "learned remembered questions"),
  entry("ai", "Provider", "Provider", "gemini claude choose"),
  entry("ai", "API keys", "API keys", "gemini google add key quota"),
  entry("ai", "Model", "Primary model (required)", "gemini"),
  entry("ai", "Model", "Fallback model (optional)", "gemini"),
  entry("ai", "Model", "Review model (optional; none = the primary model)", "gemini double-check"),
  entry("ai", "Connect Claude Code", "Connect Claude Code", "bridge install subscription"),
  entry("ai", "Models", "Models", "claude effort haiku sonnet opus"),
  entry("ai", "Models", "Autofill with Gemini", "claude tokens usage"),
  ...["LinkedIn", "Glassdoor", "ZipRecruiter", "Indeed", "Jobright"].map((b) =>
    entry("yolo", "Where to look", b, "job board source"),
  ),
  entry("yolo", "Review before submission", "Require my review", "approve submit manually check"),
  entry("yolo", "Review before submission", "Maximum pending reviews", "limit"),
  entry("yolo", "Review before submission", "Company ranking", "fortune 500"),
  entry("yolo", "Review before submission", "Also review these companies", "list"),
  entry("yolo", "Review before submission", "Review whenever YOLO guesses an answer", "best guess"),
  entry("yolo", "Accounts and email", "Connect Gmail", "email google oauth verification"),
  entry("yolo", "Accounts and email", "Site accounts", "password login sign in workday"),
  whole(
    "applications",
    "history submitted blocked failed queued jobs queue source check delete clear log new job search start fresh",
  ),
  entry("data", "Export", "Export", "backup save json download"),
  entry("data", "Import", "Import", "restore backup json"),
];

const settingEntries = (key: "settings" | "yolo", page: Page, section: string, names: string[]): Entry[] =>
  names
    .map((n) => `${key}.${n}`)
    .filter((k) => LABELS[k] && !NOT_SETTINGS.includes(k))
    .map((k) => entry(page, section, LABELS[k], WORDS[k]));

export const SEARCH_INDEX: Entry[] = [
  ...OTHERS,
  ...SETTINGS_GROUPS.flatMap(([page, section, names]) =>
    page === PAGES.profile
      ? names.map((n) => {
          const group = PROFILE_GROUPS.find((g) => g.title === section)!;
          const label = LABELS[`settings.${n}`];
          return {
            href: `#/profile/${group.id}/${slug(label)}`,
            label,
            place: `${PAGES.profile} › ${section}`,
            words: "",
          };
        })
      : settingEntries("settings", pageOf(page), section, names),
  ),
  ...YOLO_GROUPS.flatMap(([section, names]) => settingEntries("yolo", "yolo", section, names)),
  ...profileEntries(),
];

const TEXT = new Map(
  SEARCH_INDEX.map((e) => [e, [normalize(e.label), normalize(`${e.label} ${e.place} ${e.words}`)] as const]),
);

/** Settings holding every word typed: those whose label starts with the text first, then holds it, then its words. */
export function searchSettings(query: string): Options {
  const q = normalize(query);
  const words = q.split(" ");
  const rank = ([label]: readonly [string, string]) =>
    label.startsWith(q) ? 0 : label.includes(q) ? 1 : words.every((w) => label.includes(w)) ? 2 : 3;
  return SEARCH_INDEX.filter((e) => words.every((w) => TEXT.get(e)![1].includes(w)))
    .sort((a, b) => rank(TEXT.get(a)!) - rank(TEXT.get(b)!))
    .map((e) => [e.href, [e.label, e.place].filter(Boolean).join(" · ")]);
}
