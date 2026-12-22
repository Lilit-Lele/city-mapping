// FEATURE (2026-12-16): Highlight: Residential also covers homes the city files under non-residential codes:
// apartments over shops ("RES /COMMERCIAL USE"), public housing ("BOS HOUSING AUTHOR") and dormitories.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, buildingColors } from "./helpers";

test("Residential highlights mixed residential/commercial buildings, public housing and dorms", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  await chooseColor(page, "Residential");
  const orange = await page.evaluate(() => (window as any).cityTest.style.groupColor);
  const colors = await buildingColors(page);
  for (const use of ["RES /COMMERCIAL USE", "BOS HOUSING AUTHOR", "DORMITORY  bd"]) {
    const these = colors.filter((b) => b.struct_type === "Building" && b.land_use === use);
    expect(these.length, `buildings with land use ${use}`).toBeGreaterThan(0);
    const notOrange = these.filter((b) => b.color !== orange).map((b) => b.name ?? b.id);
    expect(notOrange, `${use}: not orange`).toEqual([]);
  }
  // Still not residential: offices.
  expect(colors.filter((b) => b.land_use === "OFFICE CLS A").every((b) => b.color !== orange)).toBe(true);
});
