// FEATURE (2026-12-16): walls, docks and bridges (8,490 walls: garden and yard walls between row houses) showed as
// bright white lines, and a click on one showed "Floors: 1 (estimated)" and the save buttons.
// Now: a soft grey; no floors (estimated or from the parcel); the info box says only what it is and its address;
// no saving.
import { test, expect } from "@playwright/test";
import { openMap, buildingColors } from "./helpers";

test("walls are soft grey, have no floors, and their info box only says what they are", async ({ page }) => {
  await openMap(page);
  const style = await page.evaluate(() => (window as any).cityTest.style);
  const colors = await buildingColors(page);

  // Walls next to a grouped building (building_groups.csv) are not part of it: they are walls too (2026-12-17:
  // a click on a small wall by 52 Beacon St showed the building, "Save the building" and all).
  const structures = colors.filter((b: any) => b.struct_type !== "Building");
  expect(structures.filter((b: any) => b.part).map((b) => b.id)).toEqual([]);
  // (Only the tiles around the start view are loaded, not the whole city: ~5,000 of the 8,490 walls with 15 tiles.)
  expect(structures.length).toBeGreaterThan(1000);
  expect(structures.every((b) => b.color === style.structureColor)).toBe(true);
  expect(structures.every((b) => b.floor_count == null)).toBe(true);
  // Buildings keep their own color.
  expect(colors.filter((b) => b.struct_type === "Building").every((b) => b.color !== style.structureColor)).toBe(true);

  const wall = structures.find((b) => b.struct_type === "Wall")!;
  await page.evaluate((id) => (window as any).cityTest.selectById(id), wall.id);
  const info = page.locator("#info");
  await expect(info.locator(".name")).toHaveText("Wall");
  await expect(info).not.toContainText("Floors");
  await expect(info).not.toContainText("Height");
  await expect(info.locator(".save-buttons")).toHaveCount(0);
  await expect(info.locator("button", { hasText: "Save" })).toHaveCount(0);

  // The right-click menu: no saving or notes, just the views and Copy address.
  await page.mouse.click(640, 400, { button: "right" });
  await expect(page.locator("#click-menu")).not.toContainText("Save");
  await expect(page.locator("#click-menu")).not.toContainText("notes");
  await expect(page.locator("#click-menu")).toContainText("View from top");
});
