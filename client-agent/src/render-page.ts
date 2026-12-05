import { chromium } from "playwright-core";
import { allowedByRobots, publicFetch } from "./network.js";
export async function renderPublicPage(url: string) {
  if (!(await allowedByRobots(url))) throw new Error("Rendering disallowed by source policy");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? "/usr/bin/chromium",
    chromiumSandbox: true,
  });
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
      javaScriptEnabled: true,
    });
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    let requests = 0;
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        if (
          ++requests > 30 ||
          req.method() !== "GET" ||
          ["image", "media", "font", "stylesheet"].includes(req.resourceType()) ||
          new URL(req.url()).origin !== new URL(url).origin ||
          !(await allowedByRobots(req.url()))
        )
          return await route.abort();
        // All browser requests use the existing DNS-pinned public-only HTTP fetcher.
        const response = await publicFetch(req.url());
        await route.fulfill({
          status: response.status,
          contentType: String(response.headers["content-type"] ?? "text/plain"),
          body: response.text,
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
    return await page.content();
  } finally {
    await browser.close();
  }
}
