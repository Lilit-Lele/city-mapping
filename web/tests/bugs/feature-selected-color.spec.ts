// FEATURE (2026-12-16): a clicked building that is already highlighted (e.g. orange for Highlight: Residential)
// turns a deeper shade of that same color, not light yellow. A plain (unhighlighted) building still turns yellow.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, buildingColors } from "./helpers";

const colorOf = async (page, name: string) =>
  (await buildingColors(page)).find((b) => (b.name || "").trim() === name.trim())!.color;

test("a clicked highlighted building gets a deeper shade of its color", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  const style = await page.evaluate(() => (window as any).cityTest.style);
  await chooseColor(page, "Residential");

  // 6 Marlborough St: residential (orange). Selected -> the stronger orange (groupSelectedColor).
  expect(await colorOf(page, "6 MARLBOROUGH ST")).toBe(style.groupColor);
  await page.evaluate(() => (window as any).cityTest.selectByName("6 MARLBOROUGH ST"));
  const deep = await colorOf(page, "6 MARLBOROUGH ST");
  expect(deep).not.toBe(style.groupColor);
  expect(deep).not.toBe(style.highlightColor);
  // (2026-12-22: the colors were chosen: #fcb760 highlighted, #ff8c00 when clicked, #ffde03 for a plain one.)
  expect(deep).toBe(style.groupSelectedColor);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(deep.slice(i, i + 2), 16));
  expect(r > g && g > b, `deep color ${deep} is an orange`).toBe(true);

  // 90 Oliver St: an office, so not highlighted. Selected -> the usual yellow.
  await page.evaluate(() => (window as any).cityTest.selectByName("90  OLIVER ST"));
  expect(await colorOf(page, "90  OLIVER ST")).toBe(style.highlightColor);
  expect(await colorOf(page, "6 MARLBOROUGH ST")).toBe(style.groupColor);     // back to normal orange
});
