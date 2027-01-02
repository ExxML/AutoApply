// Appendix B response schemas (Gemini OpenAPI subset) and their zod mirrors.
import { z } from "zod";
import type { Decision } from "../../shared/types";

const nullableStr = { type: "STRING", nullable: true };
const CONFIDENCE = { type: "STRING", enum: ["high", "medium", "low"] };

const DECISION_PROPS = {
  fieldId: { type: "STRING" },
  action: { type: "STRING", enum: ["fill", "essay", "consent", "skip", "flag"] },
  text: nullableStr,
  // Before optionIndexes: the model picks the right index more often once it has written the option it means.
  intendedAnswer: nullableStr,
  optionIndexes: { type: "ARRAY", items: { type: "INTEGER" }, nullable: true },
  searchQuery: nullableStr,
  checked: { type: "BOOLEAN", nullable: true },
  documentId: nullableStr,
  confidence: CONFIDENCE,
  sources: { type: "ARRAY", items: { type: "STRING" } },
  note: nullableStr,
};

/** What BEST_GUESS_PROMPT returns; MAPPING_SCHEMA adds the reading of length questions. */
export const DECISIONS_SCHEMA = {
  type: "OBJECT",
  properties: {
    decisions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: DECISION_PROPS,
        // Without this Gemini orders optional keys alphabetically, so "text" is last: when the model wants to add
        // "sources" after it, the grammar forbids closing into another key and the reply spills into the string.
        propertyOrdering: Object.keys(DECISION_PROPS),
        required: ["fieldId", "action", "confidence"],
      },
    },
  },
  required: ["decisions"],
};

const MONTHS = {
  type: "OBJECT",
  properties: { min: { type: "INTEGER" }, max: { type: "INTEGER" } },
  required: ["min", "max"],
};
export const MAPPING_SCHEMA = {
  type: "OBJECT",
  properties: {
    ...DECISIONS_SCHEMA.properties,
    // The AI only reads these; code picks by the candidate's preference (lengthDecision), which the model often got wrong.
    lengthQuestions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          fieldId: { type: "STRING" },
          options: { type: "ARRAY", items: MONTHS },
          required: { ...MONTHS, nullable: true },
          asksLongest: { type: "BOOLEAN" },
        },
        propertyOrdering: ["fieldId", "options", "required", "asksLongest"],
        required: ["fieldId", "options", "asksLongest"],
      },
    },
  },
  propertyOrdering: ["decisions", "lengthQuestions"],
  required: ["decisions", "lengthQuestions"],
};

const { fieldId, ...ANSWER_PROPS } = DECISION_PROPS;
const UNSET_PROPS = { fieldId, blankField: { type: "STRING" }, ...ANSWER_PROPS };
/**
 * YOLO with blank Profile fields: each decision first names the one its question is for (UNSET_RULE). Required, and in
 * the decision: as a list of its own after them, two seeds of three came back empty.
 */
export const UNSET_DECISIONS_SCHEMA = {
  ...DECISIONS_SCHEMA,
  properties: {
    decisions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: UNSET_PROPS,
        propertyOrdering: Object.keys(UNSET_PROPS),
        required: ["fieldId", "blankField", "action", "confidence"],
      },
    },
  },
};
export const UNSET_MAPPING_SCHEMA = {
  ...MAPPING_SCHEMA,
  properties: { ...MAPPING_SCHEMA.properties, ...UNSET_DECISIONS_SCHEMA.properties },
};

export const AUDIT_SCHEMA = {
  type: "OBJECT",
  properties: {
    verdicts: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { fieldId: { type: "STRING" }, supported: { type: "BOOLEAN" } },
        required: ["fieldId", "supported"],
      },
    },
  },
  required: ["verdicts"],
};

export const CHOOSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    choices: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          fieldId: { type: "STRING" },
          optionIndexes: { type: "ARRAY", items: { type: "INTEGER" }, nullable: true },
          confidence: CONFIDENCE,
        },
        required: ["fieldId", "confidence"],
      },
    },
  },
  required: ["choices"],
};

export const ESSAYS_SCHEMA = {
  type: "OBJECT",
  properties: {
    essays: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { fieldId: { type: "STRING" }, text: { type: "STRING" } },
        required: ["fieldId", "text"],
      },
    },
  },
  required: ["essays"],
};
/** With requests of the posting to work in: which of them each essay meets. */
export const ESSAYS_MET_SCHEMA = {
  type: "OBJECT",
  properties: {
    essays: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          fieldId: { type: "STRING" },
          text: { type: "STRING" },
          met: { type: "ARRAY", items: { type: "INTEGER" } },
        },
        required: ["fieldId", "text", "met"],
      },
    },
  },
  required: ["essays"],
};

export const VALIDATION_SCHEMA = {
  type: "OBJECT",
  properties: { ok: { type: "BOOLEAN" } },
  required: ["ok"],
};

const opt = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);
const Confidence = z.enum(["high", "medium", "low"]);

const MonthsZ = z.object({ min: z.number(), max: z.number() });
const LengthQuestionZ = z.object({
  fieldId: z.string(),
  options: z.array(MonthsZ),
  required: opt(MonthsZ),
  asksLongest: z.boolean(),
});
export type LengthQuestion = z.infer<typeof LengthQuestionZ>;

export const MappingZ = z.object({
  lengthQuestions: opt(z.array(LengthQuestionZ)).catch(undefined),
  decisions: z.array(
    z.object({
      fieldId: z.string(),
      blankField: opt(z.string()),
      action: z.enum(["fill", "essay", "consent", "skip", "flag"]),
      text: opt(z.string()),
      optionIndexes: opt(z.array(z.number())),
      intendedAnswer: opt(z.string()),
      searchQuery: opt(z.string()),
      checked: opt(z.boolean()),
      documentId: opt(z.string()),
      confidence: Confidence,
      sources: opt(z.array(z.string())),
      note: opt(z.string()),
    }),
  ),
});
export type RawDecision = Omit<Decision, "suggestion">;

export const AuditZ = z.object({ verdicts: z.array(z.object({ fieldId: z.string(), supported: z.boolean() })) });

export const ChooseZ = z.object({
  choices: z.array(
    z.object({
      fieldId: z.string(),
      optionIndexes: z
        .array(z.number())
        .nullish()
        .transform((v) => v ?? null),
      confidence: Confidence,
    }),
  ),
});

export const EssaysZ = z.object({
  essays: z.array(z.object({ fieldId: z.string(), text: z.string(), met: z.array(z.number()).catch([]) })),
});

export const ValidationZ = z.object({ ok: z.boolean() });

export const TITLES_SCHEMA = {
  type: "OBJECT",
  properties: { same: { type: "ARRAY", items: { type: "INTEGER" } } },
  required: ["same"],
};
export const TitlesZ = z.object({ same: z.array(z.number()) });

/** What a posting's sentences ask of applicants (services/readNeeds.ts). */
export const NEEDS_SCHEMA = {
  type: "OBJECT",
  properties: {
    needs: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          i: { type: "INTEGER" },
          kind: { type: "STRING", enum: ["citizenship", "clearance", "degree", "graduation"] },
          firm: { type: "BOOLEAN" },
          countries: { type: "ARRAY", items: { type: "STRING" } },
          residents: { type: "BOOLEAN" },
          authorized: { type: "BOOLEAN" },
          held: { type: "BOOLEAN" },
          levels: { type: "ARRAY", items: { type: "STRING" } },
          from: { type: "STRING" },
          to: { type: "STRING" },
        },
        required: ["i", "kind", "firm"],
      },
    },
    role: { type: "STRING", enum: ["same", "unsure", "field", "level"] },
    quote: { type: "STRING" },
  },
  required: ["needs", "role", "quote"],
};
export const NeedsZ = z.object({
  needs: z.array(
    z.object({
      i: z.number(),
      kind: z.enum(["citizenship", "clearance", "degree", "graduation"]),
      firm: z.boolean(),
      countries: z.array(z.string()).nullish(),
      residents: z.boolean().nullish(),
      authorized: z.boolean().nullish(),
      held: z.boolean().nullish(),
      levels: z.array(z.string()).nullish(),
      from: z.string().nullish(),
      to: z.string().nullish(),
    }),
  ),
  // Unread is no answer, not doubt: doubt can skip a job (`unclearTitles`).
  role: z.enum(["same", "unsure", "field", "level"]).optional().catch(undefined),
  quote: z.string().catch(""),
});

/** Which of a posting's dated sentences give its work term (services/findTerm.ts). */
export const TERM_SCHEMA = {
  type: "OBJECT",
  properties: { term: { type: "ARRAY", items: { type: "INTEGER" } }, open: { type: "BOOLEAN" } },
  required: ["term", "open"],
};
export const TermZ = z.object({ term: z.array(z.number()), open: z.boolean() });

/** What a posting asks applicants to put in their application (services/findRequests.ts). */
export const REQUESTS_SCHEMA = {
  type: "OBJECT",
  properties: {
    requests: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          i: { type: "INTEGER" },
          ask: { type: "STRING" },
          words: { type: "STRING" },
          resume: { type: "BOOLEAN" },
        },
        required: ["i", "ask", "words", "resume"],
      },
    },
  },
  required: ["requests"],
};
export const RequestsZ = z.object({
  requests: z.array(
    z.object({ i: z.number(), ask: z.string(), words: z.string().catch(""), resume: z.boolean().catch(false) }),
  ),
});

// Résumé tailoring: edit operations on the LaTeX body's numbered units (shared/latex.ts).
export const TAILOR_SCHEMA = {
  type: "OBJECT",
  properties: {
    edits: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { id: { type: "STRING" }, text: { type: "STRING" } },
        required: ["id", "text"],
      },
    },
    add: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { after: { type: "STRING" }, text: { type: "STRING" } },
        required: ["after", "text"],
      },
    },
    remove: { type: "ARRAY", items: { type: "STRING" } },
    order: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { group: { type: "STRING" }, items: { type: "ARRAY", items: { type: "STRING" } } },
        required: ["group", "items"],
      },
    },
  },
  required: ["edits", "add", "remove", "order"],
};
/** TAILOR_SCHEMA with the one-page "cut" list (settings.tailorOnePage). */
export const TAILOR_CUT_SCHEMA = {
  ...TAILOR_SCHEMA,
  properties: { ...TAILOR_SCHEMA.properties, cut: { type: "ARRAY", items: { type: "STRING" } } },
  required: [...TAILOR_SCHEMA.required, "cut"],
};
export const TailorZ = z.object({
  edits: z.array(z.object({ id: z.string(), text: z.string() })).catch([]),
  add: z.array(z.object({ after: z.string(), text: z.string() })).catch([]),
  remove: z.array(z.string()).catch([]),
  order: z.array(z.object({ group: z.string(), items: z.array(z.string()) })).catch([]),
  cut: z.array(z.string()).catch([]),
});

// The AI review of a filled page (services/reviewForm.ts).
const KINDS = [
  "text",
  "textarea",
  "email",
  "tel",
  "url",
  "number",
  "date",
  "month",
  "select",
  "multiselect",
  "radio_group",
  "checkbox_group",
  "checkbox",
  "dropdown",
  "typeahead",
  "file",
  "contenteditable",
] as const;
export const VERDICTS = ["ok", "wrong", "fill", "relabel", "leave_blank", "needs_user", "trap"] as const;
const REVIEW_FIELD_PROPS = {
  fieldId: { type: "STRING" },
  verdict: { type: "STRING", enum: [...VERDICTS] },
  reason: nullableStr,
  question: nullableStr,
  answer: nullableStr,
  sources: { type: "ARRAY", items: { type: "STRING" } },
};
const MISSED_PROPS = {
  refs: { type: "ARRAY", items: { type: "STRING" } },
  question: { type: "STRING" },
  kind: { type: "STRING", enum: [...KINDS] },
  required: { type: "BOOLEAN" },
};
export const REVIEW_SCHEMA = {
  type: "OBJECT",
  properties: {
    fields: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: REVIEW_FIELD_PROPS,
        propertyOrdering: Object.keys(REVIEW_FIELD_PROPS),
        required: ["fieldId", "verdict"],
      },
    },
    missed: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: MISSED_PROPS,
        propertyOrdering: Object.keys(MISSED_PROPS),
        required: ["refs", "question", "kind", "required"],
      },
    },
    reveal: { type: "ARRAY", items: { type: "STRING" } },
  },
  propertyOrdering: ["fields", "missed", "reveal"],
  required: ["fields", "missed", "reveal"],
};
const str = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);
export const ReviewZ = z.object({
  fields: z
    .array(
      z.object({
        fieldId: z.string(),
        verdict: z.enum(VERDICTS),
        reason: str,
        question: str,
        answer: z
          .string()
          .nullish()
          .transform((v) => (v === undefined ? undefined : v)),
        sources: z.array(z.string()).catch([]),
      }),
    )
    .catch([]),
  missed: z
    .array(
      z.object({
        refs: z.array(z.string()),
        question: z.string(),
        kind: z.enum(KINDS).catch("text"),
        required: z.boolean().catch(false),
      }),
    )
    .catch([]),
  reveal: z.array(z.string()).catch([]),
});
export type ReviewReply = z.infer<typeof ReviewZ>;

// YOLO's navigator (services/navigate.ts).
export const NAV_STATES = [
  "posting",
  "form",
  "review",
  "account",
  "verify",
  "success",
  "closed",
  "blocked",
  "error",
  "other",
] as const;
export const NAV_ACTIONS = ["click", "fill", "wait", "done", "stop"] as const;
export const NAV_PURPOSES = ["open_application", "next_step", "final_submit", "dismiss", "other"] as const;
const NAVIGATE_PROPS = {
  state: { type: "STRING", enum: [...NAV_STATES] },
  reason: { type: "STRING" },
  action: { type: "STRING", enum: [...NAV_ACTIONS] },
  ref: nullableStr,
  purpose: { type: "STRING", enum: [...NAV_PURPOSES], nullable: true },
};
export const NAVIGATE_SCHEMA = {
  type: "OBJECT",
  properties: NAVIGATE_PROPS,
  propertyOrdering: Object.keys(NAVIGATE_PROPS),
  required: ["state", "reason", "action"],
};
export const NavigateZ = z.object({
  state: z.enum(NAV_STATES).catch("other"),
  reason: z.string().catch(""),
  action: z.enum(NAV_ACTIONS),
  ref: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  purpose: z
    .enum(NAV_PURPOSES)
    .nullish()
    .transform((v) => v ?? undefined),
});
export type NavReply = z.infer<typeof NavigateZ>;
