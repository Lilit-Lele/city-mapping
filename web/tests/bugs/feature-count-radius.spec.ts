// The count under the filters says where it counts. By default the whole city ("412 residential buildings with 4 or
// more floors in Boston", from search.json, so tiles that aren't loaded count too); with "Count and list: Around the
// view" it gives its radius ("10 residential buildings with 20 or more floors in a 1.9-mile radius").
import { test, expect, type Page } from "@playwright/test";
import { openMap, openControls, chooseColor, setMinFloors } from "./helpers";

const count = async (page: Page) => Number((await page.locator("#message").textContent())!.split(" ")[0].replace(/,/g, ""));

test("the colored-buildings count: all of Boston, or around the view with its radius", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  const message = page.locator("#message");

  await chooseColor(page, "Residential");
  await expect(page.locator("#count-area")).toHaveValue("city");
  await expect(message).toHaveText(/^[\d,]+ residential buildings? in Boston$/);
  await setMinFloors(page, 4);
  await expect(message).toHaveText(/^[\d,]+ residential buildings with 4 or more floors in Boston$/);
  console.log(await message.textContent());
  expect(await count(page)).toBeGreaterThan(1000);               // far more than the tiles loaded around the start view

  await setMinFloors(page, 20);
  await expect(message).toHaveText(/^[\d,]+ residential buildings? with 20 or more floors in Boston$/);
  const cityTall = await count(page);

  await page.selectOption("#count-area", "radius");
  await expect(message).toHaveText(/^[\d,]+ residential buildings? with 20 or more floors in a \d\.\d-mile radius$/);
  const radius = await page.evaluate(() => (window as any).cityTest.view().radius);
  await expect(message).toContainText(`${(radius / 5280).toFixed(1)}-mile`);
  expect(await count(page)).toBeLessThanOrEqual(cityTall);
  console.log(await message.textContent());

  await page.click("#overview-button");                          // zoomed out: the radius grows, and the text with it
  await expect(message).toContainText("1.9-mile radius", { timeout: 30_000 });
  console.log(await message.textContent());

  await page.selectOption("#count-area", "city");
  await expect(message).toHaveText(/ in Boston$/);
  await setMinFloors(page, 0);
  await chooseColor(page, "None");
  await expect(message).toHaveText("");
  await expect(page.locator("#matches-box")).toBeHidden();
});
