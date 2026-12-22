// FEATURE (2026-12-21): only the tiles near the camera are loaded (for ~100 tiles), not all of them at once.
// Search still finds buildings in every tile: a result in a tile that isn't loaded loads it when clicked.
import { test, expect } from "@playwright/test";
import { openMap } from "./helpers";

type Tile = { name: string; status: string };
const tiles = (page: any): Promise<Tile[]> => page.evaluate(() => (window as any).cityTest.tiles());

test("only nearby tiles load, and a search result in another tile loads it", async ({ page }) => {
  await openMap(page);
  const atStart = await tiles(page);
  const loaded = atStart.filter((t) => t.status === "loaded");
  expect(loaded.length, "tiles around the start view").toBeGreaterThan(0);
  const far = atStart.find((t) => t.status === "idle");
  expect(far, `a tile not loaded at the start view (loaded: ${loaded.map((t) => t.name)})`).toBeTruthy();

  // A building of that tile with a name only it has, searched and clicked like a visitor would.
  const names: string[] = await page.evaluate((tile) => (window as any).cityTest.namesIn(tile), far!.name);
  const all: string[] = await page.evaluate(() => (window as any).cityTest.tiles().flatMap((t: Tile) =>
    (window as any).cityTest.namesIn(t.name)));
  const name = names.find((n) => all.filter((m) => m === n).length === 1 && !/^\d/.test(n)) || names[0];
  await page.fill("#search-text", name);
  await page.press("#search-text", "Enter");
  await page.locator("#results button", { hasText: far!.name }).first().click();

  await expect(page.locator("#info .name")).toBeVisible();
  await expect.poll(async () => (await tiles(page)).find((t) => t.name === far!.name)!.status, { timeout: 60_000 })
    .toBe("loaded");
});
