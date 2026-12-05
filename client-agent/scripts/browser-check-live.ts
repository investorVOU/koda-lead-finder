import { chromium } from "playwright";
import { parseEnv } from "node:util";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const e = parseEnv(readFileSync(".env", "utf8"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
if (!e.DASHBOARD_INITIAL_PASSWORD) throw new Error("Generated owner password is unavailable");
try {
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (x) => errors.push(x.message));
  await page.goto("http://localhost:5174");
  await page.getByLabel("Owner password").fill(e.DASHBOARD_INITIAL_PASSWORD);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await page.getByRole("button", { name: "Email Finder" }).click();
  await page.getByRole("heading", { name: "Email Finder", exact: true }).waitFor();
  await page.getByRole("cell").filter({ hasText: "@" }).first().waitFor();
  assert.equal(errors.length, 0);
  console.log(
    "Live dashboard verified: generated password login through dev proxy, real Supabase contacts rendered, no browser errors.",
  );
} finally {
  await browser.close();
}
