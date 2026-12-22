// BUG-001 (found 2026-12-16)
// With Color: "Residential" chosen and then a Min. floors filter set, buildings that are NOT residential but
// have that many floors were highlighted orange too, e.g. Federal Courthouse, Boston Convention and Exhibition
// Center, 90 OLIVER ST (Office, OFFICE CLS A, 50 floors estimated, 624 ft, built 1990).
// Expected: with both on, only residential buildings with at least that many floors are orange.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, setMinFloors, buildingColors } from "./helpers";

const RESIDENTIAL_CODES = ["R1", "R2", "R3", "R4", "A", "CM", "RL - RL"];
// Homes the city files under other codes: apartments over shops, public housing, dormitories (2026-12-16).
const RESIDENTIAL_USES = ["RES /COMMERCIAL USE", "BOS HOUSING AUTHOR", "DORMITORY  bd", "DORMITORY  rm"];
const NOT_RESIDENTIAL = {
  "BOS-YYZF0-4QW12-V7BOO": "Federal Courthouse",                       // 13 floors (estimated), exempt
  "BOS-VE8WA-2KF3I-D31M4": "Boston Convention and Exhibition Center",  // 17 floors (estimated), exempt
  "BOS-AHXOI-0MYFI-3SURZ": "90 OLIVER ST",                             // 50 floors (estimated), office
};
const FLOORS = 13;   // all three examples have at least 13 floors

test("BUG-001: Residential + Min. floors highlights only residential buildings", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  await chooseColor(page, "Residential");
  await setMinFloors(page, FLOORS);

  const orange = await page.evaluate(() => (window as any).cityTest.style.groupColor);
  const colors = await buildingColors(page);
  const isOrange = (b: { color: string }) => b.color === orange;
  const shouldBeOrange = (b: (typeof colors)[number]) => b.struct_type === "Building"
    && (RESIDENTIAL_CODES.includes(b.land_use_code ?? "") || RESIDENTIAL_USES.includes(b.land_use ?? ""))
    && (b.floor_count ?? 0) >= FLOORS;

  // The reported buildings: not orange.
  for (const [id, name] of Object.entries(NOT_RESIDENTIAL)) {
    const building = colors.find((b) => b.id === id);
    expect(building, `${name} is on the map`).toBeTruthy();
    expect(isOrange(building!), `${name} (not residential) must not be orange`).toBe(false);
  }

  // Every building: orange exactly when it is residential and has at least FLOORS floors.
  const wrong = colors.filter((b) => isOrange(b) !== shouldBeOrange(b))
    .map((b) => `${b.name ?? b.id} (${b.land_use_code}, ${b.floor_count} floors): ${isOrange(b) ? "orange" : "not orange"}`);
  expect(wrong.slice(0, 20), `${wrong.length} buildings colored wrongly`).toEqual([]);
  expect(colors.filter(shouldBeOrange).length, "some residential buildings match").toBeGreaterThan(0);
});
