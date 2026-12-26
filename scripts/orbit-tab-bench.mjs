// Orbit tab-opening smoke benchmark (macOS + Google Chrome).
// Start Orbit listening, mute other assistants, and keep all Chrome windows idle.
// Run: node scripts/orbit-tab-bench.mjs BUILD_LABEL 5 > baseline.json
// Repeat with the same voice, volume, hardware and environment on each build.
// --self-test simulates a tab without speaking to Orbit.
// Timing starts when say exits and ends at the first observed tab-count increase.
// The fixture window remains open. Other automation can contaminate results.

import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";

const selfTest = process.argv[2] === "--self-test";
const label = process.argv[2];
const trials = selfTest ? 1 : Number(process.argv[3] ?? 5);
if (process.platform !== "darwin" || !label || !Number.isInteger(trials) || trials < 1 || trials > 50) { console.error("Usage on macOS: node scripts/orbit-tab-bench.mjs BUILD_LABEL [1-50] or --self-test"); process.exit(2); }
if (!selfTest && !process.stdin.isTTY) { console.error("Interactive terminal required for real trials."); process.exit(2); }
const osa = (...lines) => execFileSync("osascript", lines.flatMap(line => ["-e", line]), { encoding: "utf8" }).trim();
const git = (...args) => { try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
const id = Number(osa('tell application "Google Chrome"', "activate", "set w to make new window", "return id of w", "end tell"));
if (!Number.isInteger(id) || id <= 0) throw new Error("Could not identify the fixture window");
const testId = selfTest ? Number(osa('tell application "Google Chrome"', "set w to make new window", "return id of w", "end tell")) : null;
const count = () => { const n = Number(osa('tell application "Google Chrome"', `if not (exists window id ${id}) then error "Fixture window closed"`, "set total to 0", "repeat with w in windows", "set total to total + (count tabs of w)", "end repeat", "return total", "end tell")); if (!Number.isInteger(n) || n < 1) throw new Error("Invalid tab count"); return n; };
const focus = () => osa('tell application "Google Chrome"', "activate", `set index of window id ${id} to 1`, "end tell");
const prompt = selfTest ? null : createInterface({ input: process.stdin, output: process.stderr });
const results = [];

const runTrial = async (i) => {
const before = count();
if (!selfTest) await prompt.question(`Trial ${i}/${trials}: start Orbit listening, then press Enter. Fixture window ${id}; keep it isolated. `);
focus();
await delay(500);
const baseline = count();
let start;
if (selfTest) { start = performance.now(); osa(`tell application "Google Chrome" to make new tab at end of tabs of window id ${testId}`); } else { execFileSync("say", ["-r", "175", "Please open a new tab in Google Chrome."], { stdio: "ignore" }); start = performance.now(); }
let observed = null;
let after = baseline;
while (performance.now() - start < 30000) {
after = count();
if (after > baseline) { observed = performance.now() - start; break; }
await delay(100);
}
if (observed !== null) { await delay(2000); after = count(); }
return { trial: i, baseline, after, observedMs: observed === null ? null : Math.round(observed), status: observed === null ? "timeout" : after === baseline + 1 ? "ok" : "unexpected-count" };
};

for (let i = 1; i <= trials; i++) {
    const row = await runTrial(i).catch(e => ({ trial: i, status: "error", error: String(e.message) }));
    results.push(row);
    if (row.status !== "ok") { console.error("Stopping after a failed trial to avoid late-result contamination."); break; }
    }
    if (testId) osa('tell application "Google Chrome"', `if exists window id ${testId} then close window id ${testId}`, "end tell");
    if (prompt) prompt.close();
    const times = results.filter(r => r.status === "ok").map(r => r.observedMs).sort((a, b) => a - b);
    const percentile = p => times.length ? times[Math.ceil(p * times.length) - 1] : null;
    const dirty = git("status", "--porcelain");
    console.log(JSON.stringify({
    kind: selfTest ? "cross-window-self-test-not-Orbit" : "orbit-tab-smoke",
    label, gitCommit: git("rev-parse", "HEAD"), worktreeDirty: dirty === null ? null : dirty.length > 0,
    platform: process.platform, release: os.release(), arch: os.arch(), node: process.version,
    method: "say exit to first observed net tab-count increase across Chrome windows; polling overhead included",
    caveat: "One scenario only; unrelated Chrome activity can cause false positives, and simultaneous closures can hide an increase. Not a general Orbit score.",
    fixtureWindowId: id, phrase: "Please open a new tab in Google Chrome.", sayRate: 175, voice: "system default",
    timeoutMs: 30000, pollDelayMs: 100, settleMs: 2000, requested: trials, attempted: results.length, successful: times.length,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), trials: results
    }, null, 2));
