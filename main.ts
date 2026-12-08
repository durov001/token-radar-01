// main.ts — TICKERLESS token launch radar (comp token-radar-01).
//
// Reads the sealed DefiLlama snapshot, fits the size curve and the
// token-odds model from the snapshot's own figures, ranks the 198
// tokenless protocols by implied value, costs a 7-step farm plan for
// each, and writes the board, the dashboard data, and the dossier.
//
//   node main.ts [--input <snapshot.json|dir>] [--output <dir>]
//   --input defaults to /input; --output defaults to MAKEFUN_OUTPUT_DIR
//   or /output. The repository root is resolved from import.meta.url,
//   never from the working directory.
//
// Outputs (all deterministic — two runs write identical bytes):
//   /output/board.json   {"rows": [...]} — the ranked board
//   /output/data.js      window.RADAR=<compact JSON>;
//   /output/dashboard/   copied from the repository
//   /output/screenshots/ copied from the repository (>= 3 images)
//   /output/dossier.json built with buildDossier from vendor/makefun-board.ts
//
// Node 22, standard library only.

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRadar } from "./lib/board.ts";
import type { RadarData } from "./lib/board.ts";
import { parseSnapshot } from "./lib/snapshot.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const DOSSIER_CAPS = {
  text_max_bytes: 65536,
  screenshots: { max: 4, max_bytes: 524288 },
  dashboard: { max_files: 400, max_bytes: 4194304 },
};

const SCREENSHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const MAX_SCREENSHOT_BYTES = 524288;
const MAX_SCREENSHOT_LONG_SIDE = 1440;
const MIN_SCREENSHOT_SHORT_SIDE = 800;

function repoRoot(): string {
  return resolve(fileURLToPath(new URL(".", import.meta.url)));
}

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = "/input";
  let output = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && i + 1 < argv.length) input = argv[++i];
    else if (arg.startsWith("--input=")) input = arg.slice("--input=".length);
    else if (arg === "--output" && i + 1 < argv.length) output = argv[++i];
    else if (arg.startsWith("--output=")) output = arg.slice("--output=".length);
    else throw new Error(`main: unknown argument ${JSON.stringify(arg)}`);
  }
  return { input, output };
}

function readSnapshot(inputPath: string): unknown {
  let file = inputPath;
  if (existsSync(inputPath) && statSync(inputPath).isDirectory()) {
    file = join(inputPath, "snapshot.json");
  }
  if (!existsSync(file)) {
    throw new Error(`main: snapshot not found at ${file}`);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Read PNG (IHDR) or JPEG (SOF) dimensions; null when unrecognised. */
function imageDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1];
      const length = bytes.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

function checkScreenshots(dir: string): string[] {
  if (!existsSync(dir)) throw new Error(`main: screenshots directory missing: ${dir}`);
  const names = readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort();
  if (names.length < 3) {
    throw new Error(`main: need at least 3 screenshots, found ${names.length}`);
  }
  for (const name of names) {
    if (!SCREENSHOT_NAME.test(name)) {
      throw new Error(`main: invalid screenshot name ${JSON.stringify(name)}`);
    }
    const path = join(dir, name);
    const bytes = readFileSync(path);
    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      throw new Error(`main: screenshot ${name} is ${bytes.length} bytes (max ${MAX_SCREENSHOT_BYTES})`);
    }
    const dims = imageDimensions(bytes);
    if (dims === null) {
      throw new Error(`main: screenshot ${name} is not a readable PNG or JPEG`);
    }
    const longSide = Math.max(dims.width, dims.height);
    const shortSide = Math.min(dims.width, dims.height);
    if (longSide > MAX_SCREENSHOT_LONG_SIDE) {
      throw new Error(`main: screenshot ${name} long side ${longSide}px (max ${MAX_SCREENSHOT_LONG_SIDE})`);
    }
    if (shortSide < MIN_SCREENSHOT_SHORT_SIDE) {
      throw new Error(`main: screenshot ${name} short side ${shortSide}px (min ${MIN_SCREENSHOT_SHORT_SIDE})`);
    }
  }
  return names;
}

/** The gate self-check: exit non-zero on any failure. Returns the failures. */
function gateCheck(radar: RadarData): string[] {
  const failures: string[] = [];
  const rows = radar.rows;
  if (rows.length < 100) failures.push(`board has ${rows.length} rows (need >= 100)`);
  const watchlistRows = rows.filter((r) => r.lane === "watchlist").length;
  if (radar.validation.coverageWatchlist !== `${radar.counts.watchlist} / ${radar.counts.watchlist}`) {
    failures.push(`watchlist coverage ${radar.validation.coverageWatchlist} (need ${radar.counts.watchlist} / ${radar.counts.watchlist})`);
  }
  if (watchlistRows !== radar.counts.watchlist) {
    failures.push(`watchlist rows ${watchlistRows} != ${radar.counts.watchlist}`);
  }
  if (!radar.validation.ranksOk) failures.push("ranks are not 1..N in order");
  if (!radar.validation.impliedNonIncreasing) failures.push("implied values rise somewhere down the board");
  if (!radar.validation.impliedPositiveIntegers) failures.push("an implied value is not a positive integer");
  if (!radar.validation.gateKeysOk) failures.push("a row lacks the snake_case gate keys (implied_value_usd / farm_steps)");
  if (!radar.validation.farmStepsOk) {
    failures.push("a farm plan has the wrong number of steps or a step outside 20-600 chars");
  }
  if (radar.validation.laneSum !== radar.counts.protocols) {
    failures.push(`lanes sum to ${radar.validation.laneSum}, protocols total ${radar.counts.protocols}`);
  }
  if (!radar.row1.matchesBoard) failures.push("row 1 hand-check does not match board.json");
  const sum = rows.reduce((total, r) => total + r.impliedValueUsd, 0);
  if (sum !== radar.boardSumUsd) failures.push(`board sum mismatch: rows sum ${sum}, reported ${radar.boardSumUsd}`);
  return failures;
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function main(): void {
  const { input, output } = parseArgs(process.argv.slice(2));
  const root = repoRoot();

  const snapshot = parseSnapshot(readSnapshot(input));
  const radar = buildRadar(snapshot);

  const failures = gateCheck(radar);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`GATE FAIL: ${failure}`);
    process.exit(1);
  }

  mkdirSync(output, { recursive: true });

  // board.json — the ranked board.
  const boardJson = JSON.stringify({ rows: radar.rows });
  writeFileSync(join(output, "board.json"), boardJson, "utf8");

  // data.js — the dashboard's data, at the output root (not in the dossier).
  const dataJs = `window.RADAR=${JSON.stringify(radar)};\n`;
  writeFileSync(join(output, "data.js"), dataJs, "utf8");

  // dashboard/ — the page Worker B wrote; index.html + app.css + app.js.
  const dashboardSrc = join(root, "dashboard");
  for (const required of ["index.html", "app.css", "app.js"]) {
    if (!existsSync(join(dashboardSrc, required))) {
      throw new Error(`main: dashboard/${required} missing in the repository`);
    }
  }
  cpSync(dashboardSrc, join(output, "dashboard"), { recursive: true });

  // screenshots/ — at least 3, valid names, sizes and dimensions.
  const screenshotNames = checkScreenshots(join(root, "screenshots"));
  cpSync(join(root, "screenshots"), join(output, "screenshots"), { recursive: true });

  // dossier.json — built from the output directory as it now stands.
  const dossier = buildDossier(output, DOSSIER_CAPS);
  writeFileSync(join(output, "dossier.json"), dossier);

  // --- Run report (stdout; nothing here enters the outputs). ---
  const sc = radar.model.sizeCurve;
  const odds = radar.model.odds;
  console.log(`board: ${radar.rows.length} rows, watchlist ${radar.validation.coverageWatchlist}`);
  console.log(`lanes: ranked ${radar.counts.ranked} (watchlist ${radar.counts.watchlist}, early ${radar.counts.early}, off-list ${radar.counts.offList}), comps ${radar.counts.comps}, no-cap ${radar.counts.noCap}, products ${radar.counts.products}, peers ${radar.counts.peers}`);
  console.log(`size curve: ln(mcap) = ${sc.a.toFixed(4)} + ${sc.b.toFixed(4)} * ln(tvl), n=${sc.n}, R2=${sc.r2.toFixed(4)}, mean-abs miss x${sc.meanAbsMultiple.toFixed(2)}, LOO x${sc.looMiss.toFixed(2)}, walk-forward x${sc.walkForwardMiss.toFixed(2)} vs flat x${sc.flatMiss.toFixed(2)}`);
  console.log(`odds: base ${odds.baseRate.toFixed(4)}, Brier ${odds.brier.toFixed(4)} vs base ${odds.brierBase.toFixed(4)}, walk-forward ${odds.walkForwardBrier.toFixed(4)}, category-out ${odds.categoryOutBrier.toFixed(4)} (n=${odds.categoryOutN}), controls base ${odds.controls.baseRate.toFixed(4)} / TVL-only ${odds.controls.tvlOnly.toFixed(4)} / random ${odds.controls.random.toFixed(4)}`);
  console.log(`odds coefs: intercept ${odds.coefs.intercept.toFixed(4)}, ageYears ${odds.coefs.ageYears.toFixed(4)}, change7d ${odds.coefs.change7d.toFixed(4)}, categoryShare ${odds.coefs.categoryShare.toFixed(4)}, lnTvl ${odds.coefs.lnTvl.toFixed(4)}`);
  console.log(`verdicts: FARM ${radar.verdictCounts.FARM}, THIN ${radar.verdictCounts.THIN}, SKIP ${radar.verdictCounts.SKIP}`);
  console.log(`board sum: ${money(radar.boardSumUsd)}`);
  console.log("top 10:");
  for (const row of radar.rows.slice(0, 10)) {
    console.log(`  #${row.rank} ${row.slug} ${money(row.impliedValueUsd)} (odds ${row.odds.toFixed(3)}, launch ${money(row.launchValueUsd)}, ${row.verdict})`);
  }
  console.log(`screenshots: ${screenshotNames.join(", ")}`);
  console.log(`dossier: ${dossier.length} bytes`);
  console.log("gate: PASS");
}

main();
