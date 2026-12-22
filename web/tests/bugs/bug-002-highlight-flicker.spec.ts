// BUG-002 (found 2026-12-16)
// 20 REV RICHARD A BURKE, Boston, MA (condo, 4 floors) flickers between orange and white when it is highlighted
// (Color: Residential). Expected: it is steadily orange from every viewpoint.
// The test looks at the building from 10 directions and checks the screen color of every sampled pixel where a
// click would land on this building: all of them must be orange (lit or shaded), none white.
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor } from "./helpers";

const BURKE_20 = "BOS-XTH15-NWVOL-WARW9";   // 20 REV RICHARD A BURKE, tile BOS_I_6

// Orange, lit or in shade: red clearly above blue. White / grey walls have all three about equal (within ~10).
// (2026-12-22: the Residential orange became the lighter #fca432; in deep shade it is about (179, 153, 127),
// so the margin is 40, not 60. White flicker would still fail.)
const isOrange = ([r, g, b]: number[]) => r - b > 40 && r >= g;

test("BUG-002: a highlighted building is steadily orange, never white", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  // Drawn windows are grey on every building: off, so only the building's own color is checked.
  await page.uncheck("#windows-box");
  await chooseColor(page, "Residential");

  const views: { angle: number; samples: number[][] }[] =
    await page.evaluate((id) => (window as any).cityTest.sampleBuilding(id), BURKE_20);

  const total = views.reduce((n, v) => n + v.samples.length, 0);
  expect(total, "pixels on the building were found").toBeGreaterThan(200);
  const report = views.map(({ angle, samples }) => {
    const bad = samples.filter((s) => !isOrange(s));
    return { angle, pixels: samples.length, notOrange: bad.length, examples: bad.slice(0, 3) };
  });
  const notOrange = report.reduce((n, r) => n + r.notOrange, 0);
  expect(notOrange, `pixels that are not orange, per view: ${JSON.stringify(report)}`).toBe(0);
});
