import { expect, it } from "vitest";
import type { Gemini } from "../../src/background/gemini/client";
import { parseResume } from "../../src/background/services/parseResume";
import { emptyProfile, profileExampleJson } from "../../src/shared/profileSchema";
import { defaultSettings } from "../../src/shared/settings";

it("never proposes the default pay strategy as if the résumé stated it", async () => {
  const call = async (s: { validate: (d: unknown) => unknown }) => ({ data: s.validate({}) });
  const ctx = { ai: { call } as unknown as Gemini, settings: defaultSettings(), model: "m", fallback: null };
  const proposed = await parseResume(ctx, "Ada Lovelace");
  expect(emptyProfile().preferences.desiredCompensation.strategy).toBe("q1");
  expect(proposed.preferences?.desiredCompensation.strategy).toBe("");
  expect(JSON.parse(profileExampleJson()).preferences.desiredCompensation.strategy).toBe("");
});
