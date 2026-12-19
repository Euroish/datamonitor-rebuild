import fs from "node:fs";
import { chromium } from "playwright";
import { installMocks } from "./verify-prototype-mocks.mjs";

const BASE_URL = process.env.PROTO_URL ?? "http://127.0.0.1:4179";
const OUT_DIR = process.env.SHOT_DIR ?? "/tmp/siftline-r7-shots";
fs.mkdirSync(OUT_DIR, { recursive: true });

const ROUTES = [
  ["read", "/read"],
  ["feed", "/feed"],
  ["community", "/communities/books"],
  ["explore", "/explore?q=water+bottle&days=30"],
  ["monitors", "/monitors?m=mon-1"],
  ["collect", "/collect"],
];

const browser = await chromium.launch({ headless: true });
const errors = [];

try {
  for (const [vpName, viewport] of [
    ["desktop", { width: 1440, height: 900 }],
    ["mobile", { width: 390, height: 844 }],
  ]) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${vpName}] pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`[${vpName}] console.error: ${m.text()}`);
    });
    await installMocks(page);

    for (const [slug, routePath] of ROUTES) {
      await page.goto(`${BASE_URL}${routePath}`, { waitUntil: "networkidle" });
      if (["read", "community", "explore", "monitors"].includes(slug)) {
        await page.waitForSelector("canvas", { timeout: 8000 });
      }
      await page.waitForTimeout(350);
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        canvases: document.querySelectorAll("canvas").length,
        svgs: document.querySelectorAll("svg").length,
      }));
      console.log(
        `${vpName} ${slug}: overflow=${metrics.overflow}px canvases=${metrics.canvases} svgs=${metrics.svgs}`,
      );
      if (metrics.overflow > 1) {
        throw new Error(`${vpName} ${slug} horizontal overflow: ${metrics.overflow}px`);
      }
      if (["read", "community", "explore", "monitors"].includes(slug) && metrics.canvases < 1) {
        throw new Error(`${vpName} ${slug} expected >=1 rendered chart canvas, got ${metrics.canvases}`);
      }
      await page.screenshot({ path: `${OUT_DIR}/${vpName}-${slug}.png` });
    }
    await ctx.close();
  }
  if (errors.length > 0) {
    throw new Error(`Runtime errors:\n${errors.join("\n")}`);
  }
  console.log("ALL 12 VIEWPORT x ROUTE AUDITS PASSED WITH ZERO ERRORS!");
} finally {
  await browser.close();
}
