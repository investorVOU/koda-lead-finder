import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://localhost:4310");
  await page.getByLabel("Owner password").fill("fixture-owner-password");
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await mkdir(".tmp", { recursive: true });
  await page.screenshot({ path: ".tmp/overview-desktop.png", fullPage: true });
  await page.getByRole("button", { name: "Email Finder" }).click();
  await page.getByRole("heading", { name: "Email Finder", exact: true }).waitFor();
  await page.getByRole("button", { name: "Import contacts", exact: true }).click();
  await page
    .getByLabel("Import content")
    .fill(
      "business,email,country,sourceUrl\nFIXTURE ONLY UI Business,info@fixture-ui.example,United States,https://fixture-ui.example/contact",
    );
  await page.getByRole("button", { name: "Import and deduplicate" }).click();
  await page.getByText("info@fixture-ui.example", { exact: true }).waitFor();
  await page.getByLabel("Select info@fixture-ui.example").check();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "XLSX ↓", exact: true }).click();
  const file = await downloadPromise;
  assert.match(file.suggestedFilename(), /research.xlsx/);
  await page.getByLabel("Export eligibility scope").selectOption("eligible");
  await page.getByText("No contacts currently meet", { exact: false }).waitFor();
  await page.screenshot({ path: ".tmp/finder-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Navigate").selectOption("Email Finder");
  await page.screenshot({ path: ".tmp/finder-mobile.png", fullPage: true });
  assert.ok(
    await page.locator("body").evaluate((el) => el.scrollWidth <= window.innerWidth),
    "Mobile page has no horizontal body overflow",
  );
  await page.getByLabel("Navigate").selectOption("Settings");
  await page.getByRole("heading", { name: "Operating mode & limits" }).waitFor();
  assert.equal(errors.length, 0, errors.join("\n"));
  console.log(
    "Browser checks passed: login, finder import, selection, Excel download, eligibility filtering, settings, desktop and mobile layout.",
  );
} finally {
  await browser.close();
}
