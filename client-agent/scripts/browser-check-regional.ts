import { chromium } from "playwright";
import { testDb, testConfig, fixtureLead } from "../tests/helpers.js";
import { buildApp } from "../src/app.js";
import { ingest } from "../src/leads.js";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const db = await testDb();
const c = { ...testConfig, PORT: 4311, APP_URL: "http://localhost:4311" };
const lead = await ingest(db, {
  ...fixtureLead,
  country: "Nigeria",
  locationVerified: true,
  locationSourceUrl: "https://fixture.example/location",
});
const app = await buildApp(db, c, true);
await app.listen({ host: "127.0.0.1", port: 4311 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.goto(c.APP_URL);
  await page.getByLabel("Owner password").fill("fixture-owner-password");
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await page.getByRole("button", { name: "Regional Pricing" }).click();
  await page.getByLabel("Pricing profile", { exact: true }).selectOption("nigeria");
  await page.getByLabel("Minimum landing-page", { exact: true }).fill("90000");
  await page.getByRole("button", { name: "Save pricing profile", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Regional pricing saved" }).waitFor();
  assert.equal(
    (await db.query("SELECT value FROM pricing_profiles WHERE id='nigeria'")).rows[0].value
      .services[0].min,
    90000,
  );
  await mkdir(".tmp", { recursive: true });
  await page.screenshot({ path: ".tmp/regional-pricing-desktop.png", fullPage: true });
  await page.getByRole("button", { name: "Leads", exact: false }).first().click();
  await page.getByRole("button", { name: fixtureLead.name, exact: true }).click();
  await page.getByRole("button", { name: "Pricing & scope", exact: true }).click();
  await page.getByLabel("Requested / recommended service").selectOption("business-website");
  await page
    .getByLabel("Actual project requirements")
    .fill(
      "A five-page website with service pages, inquiry form, contact details and a project gallery.",
    );
  await page.getByLabel("Scope reviewed by developer", { exact: false }).check();
  await page.getByRole("button", { name: "Save scope and pricing", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Scope and pricing saved" }).waitFor();
  const stored = (
    await db.query("SELECT estimated_min,estimate_currency FROM businesses WHERE id=$1", [lead.id])
  ).rows[0];
  assert.equal(stored.estimate_currency, "NGN");
  assert.equal(Number(stored.estimated_min), 150000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: ".tmp/regional-prospect-mobile.png", fullPage: true });
  assert.ok(await page.locator("body").evaluate((el) => el.scrollWidth <= window.innerWidth));
  assert.equal(errors.length, 0, errors.join("\n"));
  console.log(
    "Regional browser checks passed: profile editing/persistence, verified Nigerian scope, NGN valuation and mobile layout.",
  );
} finally {
  await browser.close();
  await app.close();
  await db.close();
}
