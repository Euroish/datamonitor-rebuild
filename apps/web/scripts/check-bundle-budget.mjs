import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const distDir = path.resolve(import.meta.dirname, "../dist");
const assetsDir = path.join(distDir, "assets");
const indexHtmlPath = path.join(distDir, "index.html");

/**
 * Route-isolation & runaway-bloat guardrail (NOT a vanity KB micro-cap).
 * - Hard invariant: ECharts / heavy analytics MUST stay off the Reading initial entry chunk.
 * - Sanity ceilings prevent accidental un-tree-shaken bloat while allowing rich UX primitives
 *   (motion, cmdk, sonner, Base UI, TanStack Table).
 */
const READING_SANITY_CEILING_KIB = 450;
const VIZ_SANITY_CEILING_KIB = 650;

if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDir)) {
  console.error("dist/ not found. Run `npm run build` first.");
  process.exit(1);
}

const html = fs.readFileSync(indexHtmlPath, "utf8");
const initialJsFiles = new Set();
const scriptRegex = /(?:src|href)="\/assets\/([^"]+\.js)"/g;
for (const match of html.matchAll(scriptRegex)) {
  if (match[1]) initialJsFiles.add(match[1]);
}

const allJsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
let readingEntryGzipBytes = 0;
let vizLazyGzipBytes = 0;
let hasEchartsInInitial = false;

const report = [];
for (const file of allJsFiles) {
  const buf = fs.readFileSync(path.join(assetsDir, file));
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  const isInitial = initialJsFiles.has(file);
  const isViz =
    file.includes("viz-echarts") || file.includes("MonitorsPage") || file.includes("AnalysisCanvas");
  if (isInitial) {
    readingEntryGzipBytes += gzipBytes;
    const text = buf.toString("utf8");
    if (
      file.includes("echarts") ||
      text.includes("zrender") ||
      text.includes("echarts_instance")
    ) {
      hasEchartsInInitial = true;
    }
  } else if (isViz) {
    vizLazyGzipBytes += gzipBytes;
  }
  report.push({
    file,
    group: isInitial ? "reading-initial" : isViz ? "viz-lazy" : "other-lazy",
    rawKiB: (buf.length / 1024).toFixed(1),
    gzipKiB: (gzipBytes / 1024).toFixed(1),
  });
}

const readingKiB = readingEntryGzipBytes / 1024;
const vizKiB = vizLazyGzipBytes / 1024;

console.table(report);
console.log(
  `Reading initial JS gzip: ${readingKiB.toFixed(1)} KiB (route-isolated, sanity ceiling <= ${READING_SANITY_CEILING_KIB} KiB)`,
);
console.log(
  `Monitor/Viz lazy JS gzip: ${vizKiB.toFixed(1)} KiB (sanity ceiling <= ${VIZ_SANITY_CEILING_KIB} KiB)`,
);

let failed = false;
if (hasEchartsInInitial) {
  console.error("FAIL: ECharts leaked into initial Reading entry bundle.");
  failed = true;
}
if (readingKiB > READING_SANITY_CEILING_KIB) {
  console.error(
    `FAIL: Reading initial JS (${readingKiB.toFixed(1)} KiB) exceeds sanity ceiling (${READING_SANITY_CEILING_KIB} KiB).`,
  );
  failed = true;
}
if (vizKiB > VIZ_SANITY_CEILING_KIB) {
  console.error(
    `FAIL: Viz lazy JS (${vizKiB.toFixed(1)} KiB) exceeds sanity ceiling (${VIZ_SANITY_CEILING_KIB} KiB).`,
  );
  failed = true;
}

if (failed) process.exit(1);
console.log("PASS: Route-level isolation & sanity bundle guardrails satisfied.");
