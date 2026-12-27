import { expect, seed, storage, test } from "./extension";

/** Builds a one-page PDF whose content stream draws `text` (with a correct xref table). */
function pdfWithText(text: string): Buffer {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj${o}endobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

test("documents: uploading a PDF résumé stores it as primary and extracts its text with pdf.js", async ({
  page,
  sw,
}) => {
  await seed(sw);
  await sw.evaluate(() => chrome.storage.local.set({ documentsIndex: [] }));
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  await page.getByLabel("File (PDF, DOCX or TXT, max 5 MB)").setInputFiles({
    name: "cv.pdf",
    mimeType: "application/pdf",
    buffer: pdfWithText("Ada Lovelace Analytical Engine"),
  });
  await expect(page.getByRole("radio", { name: /primary résumé/ })).toBeChecked();
  await expect(page.getByLabel("Extracted text (editable)")).toHaveValue(/Ada Lovelace Analytical Engine/);
  await expect
    .poll(async () => (await storage<{ resumeText: string }>(sw, "profile")).resumeText)
    .toContain("Ada Lovelace Analytical Engine");
  // Each résumé's own text too, for matching variants to jobs.
  await expect
    .poll(async () => Object.values(await storage<Record<string, string>>(sw, "resumeTexts")).join(" "))
    .toContain("Ada Lovelace Analytical Engine");
});

test("documents: an uploaded document's label and kind can be edited; leaving Résumé clears primary", async ({
  page,
  sw,
}) => {
  await seed(sw);
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  await page.getByLabel("Label of ada-resume.pdf").fill("Software Engineer");
  await page.getByLabel("Label of ada-resume.pdf").blur();
  await expect
    .poll(async () => (await storage<{ label: string }[]>(sw, "documentsIndex"))[0].label)
    .toBe("Software Engineer");
  const texts = () => storage<Record<string, string> | undefined>(sw, "resumeTexts");
  await expect.poll(async () => Object.keys((await texts()) ?? {})).toEqual(["resume"]);
  await page.getByLabel("Kind of ada-resume.pdf").selectOption("cover_letter");
  await expect
    .poll(async () => (await storage<{ kind: string; isPrimaryResume: boolean }[]>(sw, "documentsIndex"))[0])
    .toMatchObject({ kind: "cover_letter", isPrimaryResume: false, label: "Software Engineer" });
  await expect(page.getByRole("radio", { name: /primary résumé/ })).toBeDisabled();
  await expect.poll(texts).toEqual({});
});

test("documents: the AI tailoring panel is open only while autofill or YOLO uses AI tailor", async ({ page, sw }) => {
  await seed(sw);
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  const panel = page.locator("details.panel-box");
  await expect(panel).toContainText("Not in use");
  await expect(panel).not.toHaveAttribute("open");
  await sw.evaluate(() => chrome.storage.local.set({ settings: { resumeUpload: "tailor" } }));
  await expect(panel).toHaveAttribute("open");
  await expect(panel).not.toContainText("Not in use");
});

test("documents: cover letter settings save, and typing in two boxes at once loses neither", async ({ page, sw }) => {
  await seed(sw);
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  await page.getByLabel("Extracted text (editable)").fill("Edited résumé");
  await page.getByLabel("Cover letter template").fill("Dear team");
  await expect
    .poll(async () => {
      const p = await storage<{ resumeText: string; essayGuidance: Record<string, string> }>(sw, "profile");
      return [p.resumeText, p.essayGuidance?.coverLetterTemplate];
    })
    .toEqual(["Edited résumé", "Dear team"]);
  await page.getByLabel("Cover letter length (words)").fill("5");
  await page.getByLabel("Cover letter length (words)").blur();
  const settings = () => storage<Record<string, unknown>>(sw, "settings");
  await expect.poll(async () => (await settings()).coverLetterDefaultWords).toBe(10);
  await page.getByRole("checkbox", { name: "Keep generated cover letters to one page" }).click();
  await expect.poll(async () => (await settings()).coverLetterOnePage).toBe(false);
});

test("documents: the résumé that Résumé text extracts from is remembered until a primary résumé replaces the text", async ({
  page,
  sw,
}) => {
  await seed(sw);
  await sw.evaluate(async () => {
    const { documentsIndex } = (await chrome.storage.local.get("documentsIndex")) as { documentsIndex: object[] };
    await chrome.storage.local.set({
      tailorResume: { fileName: "ada.tex", size: 1, uploadedAt: 1, pages: 1, fallback: null },
      documentsIndex: [...documentsIndex, { ...documentsIndex[0], id: "b", label: "Systems", isPrimaryResume: false }],
    });
  });
  const id = new URL(sw.url()).host;
  await page.goto(`chrome-extension://${id}/src/options/index.html#/documents`);
  const pdf = page.getByRole("radio", { name: /^Primary résumé \(\.pdf\)/ });
  const tex = page.getByRole("radio", { name: /^AI tailoring résumé \(\.tex\)/ });
  await expect(pdf).toBeChecked();
  await tex.check();
  await expect.poll(() => storage(sw, "resumeTextSource")).toBe("tex");
  await page.reload();
  await expect(tex).toBeChecked();
  await page.getByRole("radio", { name: "Make Systems the primary résumé" }).check();
  await expect(pdf).toBeChecked();
});
