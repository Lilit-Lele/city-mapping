// BUG-003 (2026-12-16): right-click > "Copy address" said "The city data has no street address" for buildings
// whose catalog name isn't an address (e.g. "BUMC - New Ambulatory Care Center"), although the property
// records give their parcel's address. Also: the info box (lower left) should show the address under the name.
// Since the city's address points (SAM, citymap/addresses.py) were added, a building's address comes from
// them first: "Boston University - School of Law" is 765 Commonwealth Ave, not its parcel's 685-777.
import { test, expect } from "@playwright/test";
import { openMap } from "./helpers";

const CASES = [
  // [building name in the city data, the address Copy address should copy]
  ["90  OLIVER ST", "90 Oliver St, Boston, MA"],                                  // name = address, SAM agrees
  ["Boston University - School of Law", "765 Commonwealth Ave, Boston, MA"],      // SAM point inside the tower
  ["Old South Meeting House", "310 Washington St, Boston, MA"],                   // SAM (parcel says 2 Milk St)
  // The whole Boston Medical Center campus is one 3D model, with addresses on 5 streets inside it: no single
  // SAM address fits, so it keeps the parcel's address (725 Albany St is one building of that campus model).
  ["BUMC - New Ambulatory Care Center", "818-840 Harrison Av, Boston, MA"],
];

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

for (const [name, expected] of CASES) {
  test(`BUG-003 address of "${name.trim()}": shown under the name and copied by the right-click menu`, async ({ page }) => {
    await openMap(page);
    const copyText = await page.evaluate((n) => (window as any).cityTest.selectByName(n), name);
    expect(copyText).toBe(expected);

    // The info box: the name with the address under it; when the city's name is just the address (BUG-004),
    // the address is the title and is not repeated.
    const street = expected.replace(/, Boston, MA$/, "");
    const info = page.locator("#info");
    await expect(info).toBeVisible();
    await expect(info.locator(".name")).toHaveText(/^\d/.test(name.trim()) ? street : name);
    await expect(info.locator(".address")).toHaveText(street);

    // A right click with a building selected opens its menu; "Copy address" puts the address on the clipboard.
    await page.mouse.click(640, 400, { button: "right" });
    await page.getByText("Copy address", { exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  });
}

test("BUG-003 search finds a building by its city address", async ({ page }) => {
  await openMap(page);
  await page.fill("#search-text", "310 washington st");
  await page.press("#search-text", "Enter");
  await expect(page.locator("#results")).toContainText("Old South Meeting House");
});
