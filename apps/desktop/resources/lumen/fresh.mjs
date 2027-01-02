// Keeps Lumen's server on the code that is on disk. An AgentX update replaces these files while the server runs; the old
// server then handed out new files that asked for modules it did not know, and no drawing loaded until Lumen was opened again.
// So the app starts a small keeper, the keeper starts the server, and the server ends itself when its files have changed.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const CHANGED = 75, LOOK_MS = +process.env.LUMEN_LOOK_MS || 2000, QUICK_MS = 10000, TRIES = 10;

/** Names, sizes and times of the files here, as one text. '' while they cannot be read, as in the middle of an update. */
export function build(dir) {
  try { return fs.readdirSync(dir).filter(f => /\.(m?js|html)$/.test(f)).sort().map(f => { const s = fs.statSync(path.join(dir, f)); return `${f}:${s.size}:${Math.round(s.mtimeMs)}`; }).join('|'); } catch (e) { if (e.code !== 'ENOENT') process.stderr.write(`files: ${e.message}\n`); return ''; }
}

/** Ends the server once the files have changed and then stayed the same for one look, and nothing is being played. */
export function endWhenChanged(dir, busy) {
  const was = build(dir); let last = was;
  setInterval(() => { const now = build(dir); if (now && now !== was && now === last && !busy()) { process.stderr.write('the files have changed: starting again\n'); process.exit(CHANGED); } last = now; }, LOOK_MS).unref();
  return was;
}

/** True in the keeper, which then only keeps a server running. The server ends with its keeper, however that ends. */
export function keeping() {
  if (process.env.LUMEN_KEPT) { process.on('disconnect', () => process.exit()); return false; }
  let child, quick = 0, over = false;
  const run = () => {
    const at = Date.now();
    child = spawn(process.execPath, process.argv.slice(1), {env: {...process.env, LUMEN_KEPT: '1'}, stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
    child.on('error', e => { process.stderr.write(`server: ${e.message}\n`); process.exit(1); });
    child.on('exit', code => {
      if (over) return;
      if (code === CHANGED) return run();
      quick = Date.now() - at < QUICK_MS ? quick + 1 : 1;
      if (quick > TRIES) process.exit(code || 1);
      setTimeout(run, 1000);
    });
  };
  const end = () => { over = true; child.kill(); process.exit(); };
  process.on('SIGTERM', end).on('SIGINT', end);
  // Lumen.app holds the other end of our input: when the app ends, however it ends, so do we.
  process.stdin.on('end', end).on('error', end).resume();
  run();
  return true;
}
