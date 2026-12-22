import { expect, type Page } from "@playwright/test";

// Open the page with the test hook (?test) and wait until every tile is loaded.
export async function openMap(page: Page) {
  await page.goto("/?test");
  await page.waitForFunction(() => (window as any).cityTest?.ready(), null, { timeout: 170_000, polling: 500 });
}

// "More options" (the arrow next to Search) and "Filters": open them so their controls can be used.
export async function openControls(page: Page) {
  if (await page.locator("#more-controls").isHidden()) await page.click("#more-button");
  await page.evaluate(() => { (document.getElementById("filters-section") as HTMLDetailsElement).open = true; });
}

export async function chooseColor(page: Page, choice: string) {
  await page.selectOption("#color-menu", choice);
}

// A range input can't be typed into: set the value and send the same "input" event a drag sends.
export async function setMinFloors(page: Page, floors: number) {
  await page.locator("#floors-slider").evaluate((slider: HTMLInputElement, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, floors);
  await expect(page.locator("#floors-value")).toHaveText(floors ? String(floors) : "off");
}

export type Colored = { id: string; name: string | null; land_use_code: string | null; land_use?: string | null; struct_type: string;
                        floor_count: number | null; color: string };
export const buildingColors = (page: Page): Promise<Colored[]> => page.evaluate(() => (window as any).cityTest.colors());
