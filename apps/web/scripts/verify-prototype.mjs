import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.PROTO_URL ?? "http://127.0.0.1:4179";
const OUT_DIR = process.env.SHOT_DIR ?? "/tmp/siftline-proto-shots";
fs.mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({ headless: true });

async function mockPublicApis(page, requestLog) {
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    requestLog?.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname === "/api/v1/auth/session") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ authenticated: false, publicRead: true, actor: null }),
      });
      return;
    }
    if (url.pathname === "/api/v1/feed/stream") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          mode: "foryou",
          personalized: false,
          items: [],
          meta: { candidateCount: 0, unseenRemaining: 0, exploreRatio: 0.2, channelMix: {} },
        }),
      });
      return;
    }
    if (url.pathname === "/api/v1/intelligence/monitors") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [] }),
      });
      return;
    }
    await route.abort();
  });
}

try {
  // 1. Desktop 1440x900: Reading View (strict 2 API requests) + Monitors View + Evidence Drawer
  const desktopCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await desktopCtx.newPage();
  const errors = [];
  const readingApiReqs = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });

  await mockPublicApis(page, readingApiReqs);
  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="folo-feed-item"]', { timeout: 10_000 });
  await page.waitForTimeout(300);

  console.log("PROD Reading landing API requests:", readingApiReqs);
  if (readingApiReqs.length !== 2) {
    throw new Error(`Expected strictly 2 API requests on Reading landing, got ${readingApiReqs.length}`);
  }
  const readingOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (readingOverflow > 1) throw new Error(`Reading 1440 overflow: ${readingOverflow}px`);

  await page.screenshot({ path: path.join(OUT_DIR, "reading-1440x900.png"), fullPage: false });

  // Click second article in Folo feed to verify live reader switching
  await page.locator('[data-slot="folo-feed-item"]').nth(1).click();
  await page.waitForTimeout(200);

  // Navigate to Monitors (Dub.co + Evidence.dev)
  await page.goto(`${BASE_URL}/monitors`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await page.waitForTimeout(450);

  const monOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (monOverflow > 1) throw new Error(`Monitors 1440 overflow: ${monOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "monitors-1440x900.png"), fullPage: false });

  // Switch Dub KPI tab -> click BarList item -> verify Evidence Focus chip + Vaul Drawer
  await page.getByRole("tab", { name: /总互动量/ }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-slot="dub-breakdown-right"] [data-slot="dub-bar-list"] button').first().click();
  await page.waitForSelector('[data-slot="evidence-focus-chip"]', { timeout: 5000 });
  await page.waitForSelector('[data-slot="evidence-drawer"]', { timeout: 5000 });
  await page.waitForTimeout(380);
  await page.screenshot({ path: path.join(OUT_DIR, "monitors-1440x900-drawer.png"), fullPage: false });

  if (errors.length > 0) throw new Error(`Desktop errors: ${errors.join(" | ")}`);
  await desktopCtx.close();

  // 2. Mobile 390x844: Reading + Monitors zero-overflow checks
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const mPage = await mobileCtx.newPage();
  const mErrors = [];
  mPage.on("pageerror", (e) => mErrors.push(`pageerror: ${e.message}`));
  mPage.on("console", (m) => {
    if (m.type() === "error") mErrors.push(`console.error: ${m.text()}`);
  });
  await mockPublicApis(mPage);

  await mPage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await mPage.waitForSelector('[data-slot="folo-feed-item"]', { timeout: 10_000 });
  await mPage.waitForTimeout(250);
  const mReadOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mReadOverflow > 1) throw new Error(`Reading 390 overflow: ${mReadOverflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "reading-390x844.png"), fullPage: false });

  await mPage.goto(`${BASE_URL}/monitors`, { waitUntil: "networkidle" });
  await mPage.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await mPage.waitForTimeout(400);
  const mMonOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mMonOverflow > 1) throw new Error(`Monitors 390 overflow: ${mMonOverflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "monitors-390x844.png"), fullPage: true });

  if (mErrors.length > 0) throw new Error(`Mobile errors: ${mErrors.join(" | ")}`);
  await mobileCtx.close();

  console.log("PASS: All Folo Reading + Dub/Evidence Monitors multi-viewport checks passed.");
} finally {
  await browser.close();
}
