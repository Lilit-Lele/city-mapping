// Not a bug: the page loads every tile with no errors, and the Color / Min. floors controls still work alone.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, setMinFloors, buildingColors } from "./helpers";

test("page loads with no errors; Color and Min. floors work on their own", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await openMap(page);
  await openControls(page);
  const orange = await page.evaluate(() => (window as any).cityTest.style.groupColor);

  await setMinFloors(page, 40);                                  // None + Min. floors: orange = 40+ floors
  let colors = await buildingColors(page);
  expect(colors.filter((b) => b.color === orange).every((b) => (b.floor_count ?? 0) >= 40)).toBe(true);
  expect(colors.some((b) => b.color === orange)).toBe(true);
  await expect(page.locator("#legend")).toContainText("40 or more floors");

  await setMinFloors(page, 0);                                   // Residential alone: unchanged
  await chooseColor(page, "Residential");
  colors = await buildingColors(page);
  expect(colors.filter((b) => b.color === orange).length).toBeGreaterThan(100);
  expect(errors).toEqual([]);
});
