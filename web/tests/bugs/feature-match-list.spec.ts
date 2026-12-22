// The list of the filtered buildings (under the legend): the whole city, most floors first, "Show more", Export list
// to CSV, dots on the flat pictures of tiles not loaded, the "Rent/sale info" filter, and the building's own
// website in the click box (Ora Seaport: oraseaport.com and its availability page, from data/building_sites.csv).
import { test, expect } from "@playwright/test";
import { openMap, openControls, chooseColor, setMinFloors } from "./helpers";

test("the filtered buildings' list, its CSV and the building websites", async ({ page }) => {
  await openMap(page);
  await openControls(page);
  await chooseColor(page, "Residential");
  await setMinFloors(page, 4);
  const message = page.locator("#message");
  await expect(message).toHaveText(/^[\d,]+ residential buildings with 4 or more floors in Boston$/);
  const total = Number((await message.textContent())!.split(" ")[0].replace(/,/g, ""));

  // The list is closed until its "Buildings list (N)" heading is clicked; then 50 at first, most floors first;
  // "Show more" adds 50.
  await expect(page.locator("#match-list")).toBeHidden();
  await expect(page.locator("#match-summary")).toHaveText(`Buildings list (${total.toLocaleString("en-US")})`);
  await page.click("#match-summary");
  const items = page.locator("#match-list li");
  await expect(items).toHaveCount(50);
  const floors = (await page.locator("#match-list li button.go").allTextContents())
    .map((text) => Number(text.match(/(\d+) fl\./)?.[1] ?? -1));
  expect(floors[0]).toBeGreaterThanOrEqual(30);
  expect([...floors].sort((a, b) => b - a)).toEqual(floors);
  await expect(page.locator("#match-more")).toBeVisible();
  await page.click("#match-more");
  await expect(items).toHaveCount(100);

  // Far matches are marked with dots (most of the city's tiles aren't loaded around the start view).
  const marks = await page.evaluate(() => (window as any).cityTest.matchMarkers());
  expect(marks.matches).toBe(total);
  expect(marks.dots).toBeGreaterThan(0);
  expect(marks.dots).toBeLessThan(total);

  // Export list to CSV: every building of the list, one line each (UTF-16LE, tab-separated).
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#match-export")]);
  expect(download.suggestedFilename()).toMatch(/^boston3d-buildings-\d{4}-\d\d-\d\d\.csv$/);
  const bytes = require("fs").readFileSync(await download.path());
  const lines = new TextDecoder("utf-16le").decode(bytes).replace(/^﻿/, "").trim().split("\r\n");
  expect(lines[0].split("\t")).toEqual(["Building", "Address", "Floors", "Height (ft)", "Land use code",
    "Building website", "Availability", "Kind", "Google Maps"]);
  expect(lines.length).toBe(total + 1);
  expect(lines.some((line) => line.startsWith("Ora Seaport\t") && line.includes("https://oraseaport.com"))).toBe(true);

  // Only the ones with their own website: every row has its 🔗, opening in a new tab.
  await page.check("#sites-only-box");
  const withSite = await items.count();
  expect(withSite).toBeGreaterThan(10);
  expect(withSite).toBeLessThan(50);
  await expect(page.locator("#match-list li a.site")).toHaveCount(withSite);
  await expect(page.locator("#match-list li a.site").first()).toHaveAttribute("target", "_blank");

  // Click Ora Seaport in the list: the map flies there and the click box links its website and availability page.
  await page.locator("#match-list li button.go", { hasText: "Ora Seaport" }).click();
  const info = page.locator("#info");
  await expect(info).toBeVisible({ timeout: 60_000 });
  const site = info.locator(".site-links a", { hasText: "Building website" });
  await expect(site).toHaveAttribute("href", "https://oraseaport.com");
  await expect(site).toHaveAttribute("target", "_blank");
  await expect(info.locator(".site-links a", { hasText: "Availability" })).toHaveAttribute("href", "https://oraseaport.com/availability/");
  await expect(info.locator(".site-links")).toContainText("Ora Seaport, rentals");
  // Its line in the open list is marked in the selected orange, and stays marked with the whole list shown,
  // where the list grows ("Show more") and scrolls to it.
  await expect(page.locator("#match-list li.current")).toHaveCount(1);
  await expect(page.locator("#match-list li.current")).toContainText("Ora Seaport");
  await page.uncheck("#sites-only-box");
  await page.evaluate(() => { const t = (window as any).cityTest; t.selectById(t.listedId(120)); });   // past "Show more"
  await expect(items).toHaveCount(150);
  await expect(page.locator("#match-list li.current")).toHaveCount(1);
  await expect(page.locator("#match-list li.current")).toBeInViewport();
  console.log(`${total} buildings, ${withSite} with a website; ${marks.dots} dots`);
});
