// FEATURE (2026-12-16): models listed as parts of one building (data/annotations/building_groups.csv) act as
// one building. 30 Garrison St was drawn as its main 74 ft model plus "32 GARRISON ST" (61 ft, the same building
// modeled again) and six low pieces: selecting it left the corner bays of the other model in another color.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, buildingColors } from "./helpers";

const MAIN = "BOS-KRMVC-XII08-897Q8";                         // 30 GARRISON ST
const PARTS = ["BOS-QZPGN-2J6AW-R9G2L"];                     // 32 GARRISON ST
// (The six low pieces on its parcel are walls: since 2026-12-17 they stay walls, not parts of the building.)

const groupColors = async (page) => {
  const byId = new Map((await buildingColors(page)).map((b) => [b.id, b.color]));
  return [MAIN, ...PARTS].map((id) => byId.get(id));
};

test("30 Garrison St and its parts are one building: one color, selected together", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  const style = await page.evaluate(() => (window as any).cityTest.style);

  // Clicking a part ("32 GARRISON ST") selects the whole building: every model turns the same highlight color.
  await page.evaluate(() => (window as any).cityTest.selectByName("32 GARRISON ST"));
  expect(new Set(await groupColors(page))).toEqual(new Set([style.highlightColor]));
  await expect(page.locator("#info .address")).toHaveText("30 Garrison St");   // the main model's details

  // With a highlight on, the parts take the main model's color, selected (deeper) or not.
  await chooseColor(page, "Residential");
  const selected = await groupColors(page);
  expect(new Set(selected).size, `one color for all: ${selected}`).toBe(1);
  await page.locator("#info .close").click();
  const plain = await groupColors(page);
  expect(new Set(plain).size, `one color for all: ${plain}`).toBe(1);
});
