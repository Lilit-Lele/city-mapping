// BUG-004 (2026-12-17): a building whose city name is only its address (58 Beacon St) was titled
// "Unnamed building" in the info box (lower left), with the address on the line under it.
// It should show just the address at the top, once.
import { test, expect } from "@playwright/test";
import { openMap } from "./helpers";

test("BUG-004 a building with no name shows its address as the title, not 'Unnamed building'", async ({ page }) => {
  await openMap(page);
  await page.evaluate(() => (window as any).cityTest.selectByName("58 BEACON ST"));
  const info = page.locator("#info");
  await expect(info).toBeVisible();
  await expect(info.locator(".name")).toHaveText("58 Beacon St");
  await expect(info).not.toContainText("Unnamed building");
  await expect(info.getByText("58 Beacon St", { exact: true })).toHaveCount(1);   // not repeated under the title
});

test("BUG-004 a named building still shows its name with the address under it", async ({ page }) => {
  await openMap(page);
  await page.evaluate(() => (window as any).cityTest.selectByName("BUMC - New Ambulatory Care Center"));
  const info = page.locator("#info");
  await expect(info.locator(".name")).toHaveText("BUMC - New Ambulatory Care Center");
  await expect(info.locator(".small.address")).toHaveText("818-840 Harrison Av");
});
