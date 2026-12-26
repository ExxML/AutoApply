// The Profile page marks the blank fields that can block YOLO, until they are filled in.
import { expect, PROFILE, seed, test } from "./extension";

test("a dot marks each blank field that can block YOLO, and goes once it is filled", async ({ sw, page }) => {
  await seed(sw, { profile: { ...PROFILE, personal: { ...PROFILE.personal, lastName: "" }, referral: {} } });
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/src/options/index.html#/profile/personal`);
  const field = (label: string) => page.locator(".field", { has: page.getByLabel(label, { exact: true }) });
  const tip = (label: string) => field(label).getByText("YOLO marks it Blocked instead of guessing");
  const tab = (name: string) => page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name });
  const count = async (name: string) => Number(/\d+/.exec(await tab(name).innerText())?.[0] ?? 0);
  const legend = page.getByText("Can block YOLO if left blank");

  await expect(legend).toBeVisible();
  // Filled in, or blank for want of one: no mark.
  for (const l of ["First name", "Middle name", "LinkedIn URL"]) await expect(tip(l)).toHaveCount(0);

  // Explained on hovering the label and on reaching the field by keyboard, and to a screen reader.
  await expect(tip("Last name")).toBeHidden();
  await page.getByText("Last name", { exact: true }).hover();
  await expect(tip("Last name")).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tip("Last name")).toBeHidden();
  await page.getByLabel("Middle name").focus();
  await page.keyboard.press("Tab");
  await expect(tip("Last name")).toBeVisible();
  await expect(page.getByLabel("Last name")).toHaveAccessibleDescription(/^Blank\. If an application requires this/);

  const before = await count("Personal");
  await page.keyboard.type("Lovelace");
  await expect(tip("Last name")).toHaveCount(0);
  await expect.poll(() => count("Personal")).toBe(before - 1);
  await expect(page.getByLabel("Last name")).toHaveAccessibleDescription("");

  // An empty list is marked on its Add button; a section with nothing blank has neither count nor legend.
  await tab("Referral and references").click();
  const add = page.getByRole("button", { name: "+ Add reference" });
  await add.hover();
  await expect(page.locator(".cards .blank-tip")).toBeVisible();
  await add.click();
  await expect.poll(() => count("Referral and references")).toBe(6);
  await expect(tab("Projects")).toHaveText("Projects");
  await tab("Projects").click();
  await expect(legend).toHaveCount(0);
});
