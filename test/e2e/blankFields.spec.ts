// The Profile page marks the blank fields that can block YOLO, until they are filled in.
import { expect, PROFILE, seed, test } from "./extension";

test("a dot marks each blank field that can block YOLO, and goes once it is filled", async ({ sw, page }) => {
  await seed(sw, { profile: { ...PROFILE, personal: { ...PROFILE.personal, lastName: "" }, referral: {} } });
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/profile/personal`);
  const field = (label: string) => page.locator(".field", { has: page.getByLabel(label, { exact: true }) });
  const tip = (label: string) => field(label).getByText("YOLO marks it Blocked instead of guessing");
  const tab = (name: string) => page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name });
  const count = async (name: string) => Number(/\d+/.exec(await tab(name).innerText())?.[0] ?? 0);

  // Filled in, or blank for want of one: no mark.
  for (const l of ["First name", "Middle name", "LinkedIn URL"]) await expect(tip(l)).toHaveCount(0);

  // The field's own help shows as it is filled in, the warning only on pointing at its label.
  const help = field("Last name").getByText("Your legal last name / surname.");
  await expect(help).toBeHidden();
  // Explained on hovering the label, never on selecting the field, and to a screen reader.
  await expect(tip("Last name")).toBeHidden();
  await page.getByText("Last name", { exact: true }).hover();
  await expect(tip("Last name")).toBeVisible();
  await expect(help).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tip("Last name")).toBeHidden();
  await page.getByLabel("Last name").click();
  await expect(tip("Last name")).toBeHidden();
  await page.getByLabel("Middle name").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Last name")).toBeFocused();
  await expect(tip("Last name")).toBeHidden();
  await expect(help).toBeVisible();
  await expect(page.getByLabel("Last name")).toHaveAccessibleDescription(
    /^Your legal last name \/ surname\. This field is blank\. If an application requires this/,
  );

  const before = await count("Personal");
  await page.keyboard.type("Lovelace");
  await expect(tip("Last name")).toHaveCount(0);
  await expect.poll(() => count("Personal")).toBe(before - 1);
  await expect(page.getByLabel("Last name")).toHaveAccessibleDescription("Your legal last name / surname.");

  // An empty list is marked on its Add button; a section with nothing blank has no count.
  await tab("Referral and references").click();
  const add = page.getByRole("button", { name: "+ Add reference" });
  await add.hover();
  await expect(page.locator(".cards .blank-tip")).toBeVisible();
  await add.click();
  await expect.poll(() => count("Referral and references")).toBe(6);
  await expect(tab("Projects")).toHaveText("Projects");
});
