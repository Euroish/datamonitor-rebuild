import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const distDir = path.resolve(import.meta.dirname, "../dist");
const assetsDir = path.join(distDir, "assets");
const indexHtmlPath = path.join(distDir, "index.html");

/**
 * Informational build chunk diagnostics.
 * Keeps visibility into initial vs lazy chunks without imposing visual- or library-choking hard caps.
 */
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
let initialGzipBytes = 0;
let lazyGzipBytes = 0;

const report = [];
for (const file of allJsFiles) {
  const buf = fs.readFileSync(path.join(assetsDir, file));
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  const isInitial = initialJsFiles.has(file);
  if (isInitial) {
    initialGzipBytes += gzipBytes;
  } else {
    lazyGzipBytes += gzipBytes;
  }
  report.push({
    file,
    group: isInitial ? "initial" : "lazy",
    rawKiB: (buf.length / 1024).toFixed(1),
    gzipKiB: (gzipBytes / 1024).toFixed(1),
  });
}

console.table(report);
console.log(
  `Initial JS gzip: ${(initialGzipBytes / 1024).toFixed(1)} KiB | Lazy JS gzip: ${(lazyGzipBytes / 1024).toFixed(1)} KiB`,
);
console.log("PASS: Build chunk diagnostics recorded.");
