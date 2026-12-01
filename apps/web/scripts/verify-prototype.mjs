import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.PROTO_URL ?? "http://127.0.0.1:4179";
const OUT_DIR = process.env.SHOT_DIR ?? "/tmp/siftline-v3-shots";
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
          publicRegistration: false,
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
        body: JSON.stringify({ monitors: [] }),
      });
      return;
    }
    if (url.pathname === "/api/v1/content") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      });
      return;
    }
    await route.abort();
  });
}

try {
  // 1. Desktop 1440x900: Reading + CmdK Palette + Monitors + Sortable Table + Evidence Drawer
  const desktopCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const page = await desktopCtx.newPage();
  const errors = [];
  const apiRequests = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  await mockPublicApis(page, apiRequests);

  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="folo-feed-item"]', { timeout: 10_000 });
  await page.waitForSelector('[data-slot="readwise-reader-pane"]', { timeout: 10_000 });
  await page.waitForTimeout(300);

  console.log("PROD Reading landing API requests:", apiRequests);
  if (apiRequests.length > 2) {
    throw new Error(`Reading landing fired ${apiRequests.length} API calls (budget <= 2): ${apiRequests.join(", ")}`);
  }

  const readOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (readOverflow > 1) throw new Error(`Reading 1440 overflow: ${readOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "reading-1440x900.png"), fullPage: false });

  // Open CmdK Command Palette -> capture -> close with Escape
  await page.locator('button[aria-label="全局检索与命令面板 (⌘K)"]').click();
  await page.waitForSelector('[data-slot="command-palette"]', { timeout: 5000 });
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(OUT_DIR, "reading-1440x900-cmdk.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);

  // Module A: Open Custom RSS Sniffing & Subscriptions Drawer -> sniff URL -> capture -> close
  await page.locator('button[aria-label="添加自定义 RSS 订阅源"]').click();
  await page.waitForSelector('[data-slot="rss-subscriptions-drawer"]', { timeout: 5000 });
  await page.locator("#rss-url-input").fill("simonwillison.net/atom/everything/");
  await page.getByRole("button", { name: /探测预览/ }).click();
  await page.waitForSelector('[data-slot="rss-preview-panel"]', { timeout: 5000 });
  await page.waitForTimeout(260);
  const rssOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (rssOverflow > 1) throw new Error(`RSS drawer 1440 overflow: ${rssOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "rss-drawer-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(200);

  // Navigate to Monitors workspace
  await page.goto(`${BASE_URL}/monitors`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 10_000 });
  await page.waitForTimeout(450);

  const monOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (monOverflow > 1) throw new Error(`Monitors 1440 overflow: ${monOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "monitors-1440x900.png"), fullPage: false });

  // Verify TanStack Table Chart <-> Table toggle works cleanly
  await page.getByRole("tab", { name: /数据表/ }).click();
  await page.waitForSelector('[data-slot="editorial-data-table"]', { timeout: 5000 });
  await page.waitForTimeout(200);
  await page.getByRole("tab", { name: /趋势图/ }).click();
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 5000 });

  // Switch Dub KPI tab -> click BarList item -> verify Evidence Focus chip + Vaul Drawer
  await page.getByRole("tab", { name: /总互动量/ }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-slot="dub-breakdown-right"] [data-slot="dub-bar-list"] button').first().click();
  await page.waitForSelector('[data-slot="evidence-focus-chip"]', { timeout: 5000 });
  await page.waitForSelector('[data-slot="evidence-drawer"]', { timeout: 5000 });
  await page.waitForTimeout(380);
  await page.screenshot({ path: path.join(OUT_DIR, "monitors-1440x900-drawer.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(220);

  // Module B: Open Backfill / Monitor Wizard Drawer -> verify projectless backfill preview & monitor preview
  await page.getByRole("button", { name: /补充采集/ }).click();
  await page.waitForSelector('[data-slot="monitor-wizard-drawer"]', { timeout: 5000 });
  await page.getByRole("button", { name: /检查存量与补采估价/ }).click();
  await page.waitForSelector('[data-slot="backfill-preview-panel"]', { timeout: 5000 });
  await page.waitForTimeout(220);
  await page.getByRole("tab", { name: /新建监测/ }).click();
  await page.getByRole("button", { name: /估算覆盖与费用/ }).click();
  await page.waitForSelector('[data-slot="monitor-preview-panel"]', { timeout: 5000 });
  await page.waitForTimeout(250);
  const wizOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (wizOverflow > 1) throw new Error(`Monitor wizard 1440 overflow: ${wizOverflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "monitor-wizard-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(200);

  // Module C: Enter R6 Discovery & Co-Occurrence Matrix via "比较对象" -> heatmap + DataTable + Vaul annotation drawer
  await page.getByRole("button", { name: /比较对象/ }).click();
  await page.waitForSelector('[data-slot="r6-discovery-matrix"]', { timeout: 5000 });
  await page.waitForSelector('[data-slot="echart-canvas"] canvas', { timeout: 5000 });
  await page.waitForTimeout(350);
  const r6Overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (r6Overflow > 1) throw new Error(`R6 Matrix 1440 overflow: ${r6Overflow}px`);
  await page.screenshot({ path: path.join(OUT_DIR, "r6-matrix-1440x900.png"), fullPage: false });

  await page.getByRole("tab", { name: /可排序明细/ }).click();
  await page.waitForSelector('[data-slot="editorial-data-table"] tbody tr', { timeout: 5000 });
  await page.locator('[data-slot="editorial-data-table"] tbody tr').first().click();
  await page.waitForSelector('[data-slot="r6-evidence-drawer-body"]', { timeout: 5000 });
  await page.waitForSelector('[data-slot="r6-evidence-card"]', { timeout: 5000 });
  await page.locator('[data-slot="r6-evidence-card"]').first().getByRole("button", { name: /^支持$/ }).click();
  await page.waitForTimeout(280);
  await page.screenshot({ path: path.join(OUT_DIR, "r6-evidence-drawer-1440x900.png"), fullPage: false });
  await page.locator('button[aria-label="关闭抽屉"]').click();
  await page.waitForTimeout(180);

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

  // Mobile Module C: verify R6 Discovery & Mention Matrix zero-overflow on 390x844
  await mPage.getByRole("button", { name: /比较对象/ }).click();
  await mPage.waitForSelector('[data-slot="r6-discovery-matrix"]', { timeout: 5000 });
  await mPage.waitForTimeout(350);
  const mR6Overflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (mR6Overflow > 1) throw new Error(`R6 Matrix 390 overflow: ${mR6Overflow}px`);
  await mPage.screenshot({ path: path.join(OUT_DIR, "r6-matrix-390x844.png"), fullPage: true });

  if (mErrors.length > 0) throw new Error(`Mobile errors: ${mErrors.join(" | ")}`);
  await mobileCtx.close();

  console.log("PASS: All Reading + CmdK + Monitors + Table + Drawer multi-viewport checks passed.");
} finally {
  await browser.close();
}
