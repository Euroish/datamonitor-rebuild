import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.PROTO_URL ?? "http://127.0.0.1:4179";
const OUT_DIR = process.env.SHOT_DIR ?? "/tmp/siftline-v4-shots";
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
        body: JSON.stringify({
          user: null,
          publicRead: true,
          publicRegistration: true,
        }),
      });
      return;
    }
    if (url.pathname === "/api/v1/feed/stream") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          mode: "foryou",
          items: [],
          hasMore: false,
          nextCursor: null,
        }),
      });
      return;
    }
    if (url.pathname === "/api/v1/open/topics") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ topics: [], nextAfter: null }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], nextCursor: null }),
    });
  });
}

try {
  // 1. Desktop 1440x900
  const desktopCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await desktopCtx.newPage();
  const errors = [];
  const readingApiCalls = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  await mockPublicApis(page, readingApiCalls);

  // Reading landing with Floating Guide visible
  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="folo-feed-item"]', { timeout: 10_000 });
  await page.waitForSelector('[data-slot="floating-guide-card"]', { timeout: 5_000 });
  await page.waitForTimeout(300);

  const uniqueReadingCalls = [...new Set(readingApiCalls)];
  console.log("Reading landing API calls:", uniqueReadingCalls);
  if (uniqueReadingCalls.length > 2) {
    throw new Error(`Reading landing fired > 2 API requests: ${uniqueReadingCalls.join(", ")}`);
  }

  const readOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (readOverflow > 1) throw new Error(`Reading 1440 overflow: ${readOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "reading-guide-1440x900.png"), fullPage: false });

  // Dismiss Floating Guide cleanly
  await page.locator('button[aria-label="收起引导窗口"]').click();
  await page.waitForSelector('[data-slot="floating-guide-trigger"]', { timeout: 5_000 });
  await page.waitForTimeout(180);

  // Open CmdK Command Palette
  await page.locator('button[aria-label="全局搜索"]').click();
  await page.waitForSelector('[data-slot="command-palette"]', { timeout: 5_000 });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT_DIR, "cmdk-1440x900.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(180);

  // Module A: Custom RSS Subscriptions Drawer
  await page.locator('button[aria-label="管理订阅源"]').click();
  await page.waitForSelector('[data-slot="rss-subscriptions-drawer"]', { timeout: 5_000 });
  await page.locator("#rss-url-input").fill("simonwillison.net/atom/everything/");
  await page.getByRole("button", { name: /检查链接/ }).click();
  await page.waitForSelector('[data-slot="rss-preview-panel"]', { timeout: 5_000 });
  await page.waitForTimeout(260);
  const rssOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (rssOverflow > 1) throw new Error(`RSS drawer 1440 overflow: ${rssOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "rss-drawer-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(200);

  // R Open: Open Topics Exploration (/topics)
  await page.goto(`${BASE_URL}/topics`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="open-topics-workspace"]', { timeout: 10_000 });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await page.waitForTimeout(450);
  const topicOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (topicOverflow > 1) throw new Error(`Open Topics 1440 overflow: ${topicOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "open-topics-1440x900.png"), fullPage: false });

  // Monitors Workspace
  await page.goto(`${BASE_URL}/monitors`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await page.waitForTimeout(450);
  const monOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (monOverflow > 1) throw new Error(`Monitors 1440 overflow: ${monOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "monitors-1440x900.png"), fullPage: false });

  // Table <-> Chart toggle
  await page.getByRole("tab", { name: /明细表/ }).click();
  await page.waitForSelector('[data-slot="editorial-data-table"]', { timeout: 5_000 });
  await page.getByRole("tab", { name: /趋势图/ }).click();
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 5_000 });

  // Switch KPI tab -> click BarList -> open Related Posts Drawer
  await page.getByRole("tab", { name: /点赞与评论/ }).click();
  await page.waitForTimeout(260);
  await page.locator('[data-slot="dub-breakdown-right"] [data-slot="dub-bar-list"] button').first().click();
  await page.waitForSelector('[data-slot="evidence-focus-chip"]', { timeout: 5_000 });

  // Module B: Monitor / Backfill Wizard Drawer
  await page.getByRole("button", { name: /补抓历史帖子/ }).click();
  await page.waitForSelector('[data-slot="monitor-wizard-drawer"]', { timeout: 5_000 });
  await page.getByRole("button", { name: /查看已有帖子与补抓预计量/ }).click();
  await page.waitForSelector('[data-slot="backfill-preview-panel"]', { timeout: 5_000 });
  await page.waitForTimeout(200);
  await page.getByRole("tab", { name: /新建追踪/ }).click();
  await page.getByRole("button", { name: /先看预计抓取量/ }).click();
  await page.waitForSelector('[data-slot="monitor-preview-panel"]', { timeout: 5_000 });
  await page.waitForTimeout(260);
  const wizOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (wizOverflow > 1) throw new Error(`Monitor wizard 1440 overflow: ${wizOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "monitor-wizard-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(200);

  // Module C: R6 Discovery & Mention Matrix Comparison
  await page.getByRole("button", { name: /话题对比/ }).click();
  await page.waitForSelector('[data-slot="r6-discovery-matrix"]', { timeout: 5_000 });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 5_000 });
  await page.waitForTimeout(380);
  const r6Overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (r6Overflow > 1) throw new Error(`R6 Matrix 1440 overflow: ${r6Overflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "r6-matrix-1440x900.png"), fullPage: false });

  // Switch R6 matrix to Table -> open Evidence & Manual Review Drawer
  await page.getByRole("tab", { name: /明细表/ }).click();
  await page.waitForSelector('[data-slot="editorial-data-table"]', { timeout: 5_000 });
  await page.locator('[data-slot="editorial-data-table"] tbody tr').first().click();
  await page.waitForSelector('[data-slot="evidence-drawer"]', { timeout: 5_000 });
  await page.waitForTimeout(320);
  await page.screenshot({ path: path.join(OUT_DIR, "r6-evidence-drawer-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(180);

  if (errors.length > 0) throw new Error(`Desktop errors: ${errors.join(" | ")}`);
  await desktopCtx.close();

  // 2. Mobile 390x844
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
  await mPage.addInitScript(() => {
    window.localStorage.setItem("siftline-guide-dismissed:v2", "1");
  });

  await mPage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await mPage.waitForSelector('[data-slot="folo-feed-item"]', { timeout: 10_000 });
  await mPage.waitForTimeout(250);
  const mReadOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mReadOverflow > 1) throw new Error(`Reading 390 overflow: ${mReadOverflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "reading-390x844.png"), fullPage: false });

  await mPage.goto(`${BASE_URL}/topics`, { waitUntil: "networkidle" });
  await mPage.waitForSelector('[data-slot="open-topics-workspace"]', { timeout: 10_000 });
  await mPage.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await mPage.waitForTimeout(380);
  const mTopicsOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mTopicsOverflow > 1) throw new Error(`Open Topics 390 overflow: ${mTopicsOverflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "open-topics-390x844.png"), fullPage: false });

  await mPage.goto(`${BASE_URL}/monitors`, { waitUntil: "networkidle" });
  await mPage.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await mPage.waitForTimeout(380);
  const mMonOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mMonOverflow > 1) throw new Error(`Monitors 390 overflow: ${mMonOverflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "monitors-390x844.png"), fullPage: false });

  await mPage.getByRole("button", { name: /话题对比/ }).click();
  await mPage.waitForSelector('[data-slot="r6-discovery-matrix"]', { timeout: 5_000 });
  await mPage.waitForTimeout(350);
  const mR6Overflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mR6Overflow > 1) throw new Error(`R6 Matrix 390 overflow: ${mR6Overflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "r6-matrix-390x844.png"), fullPage: false });

  if (mErrors.length > 0) throw new Error(`Mobile errors: ${mErrors.join(" | ")}`);
  await mobileCtx.close();

  console.log("PASS: All Reading + Open Topics + Monitors + R6 + Drawers + Floating Guide checks passed.");
} finally {
  await browser.close();
}
