import { appendFileSync, cpSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { activeWindow } from './schedule.mjs';
import { DatabaseSync } from 'node:sqlite';
import { git, json, now, redact, trust } from './execution.mjs';

if (existsSync('.env')) process.loadEnvFile('.env');
Object.assign(process.env, { OMEGA_TELEMETRY: '0', OMEGA_FI_TRACING: 'off', DO_NOT_TRACK: '1' });
const { runJob } = await import('./workflow.mjs');
const { report } = await import('./report.mjs');
const [mode, arg] = process.argv.slice(2);
const runs = resolve('runs');
mkdirSync(runs, { recursive: true });
const stamp = () => now().replaceAll(':', '-');
function sample(root) {
  const path = join(root, 'sample');
  if (!existsSync(path)) {
    cpSync('samples/broken-onboarding', path, { recursive: true });
    git(path, 'init');
    git(path, 'add', '.');
    git(path, '-c', 'user.name=Doctor', '-c', 'user.email=doctor@example.invalid', 'commit', '-m', 'Sample onboarding');
  }
  return { path: realpathSync(path), commit: git(path, 'rev-parse', 'HEAD').trim() };
}
async function tick(root, demo) {
  mkdirSync(root, { recursive: true });
  const lock = new DatabaseSync(join(root, 'worker.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  try {
    const queue = demo ? [sample(root)] : json('config/queue.local.json');
    const allowed = demo ? queue : json('config/trust.local.json');
    const seen = new Set();
    for (const job of queue) {
      try {
        trust(job, allowed);
        const id = createHash('sha256').update(JSON.stringify([job.path, job.commit])).digest('hex');
        if (seen.has(id)) continue;
        seen.add(id);
        if (process.env.DOCTOR_DASHBOARD) console.log('@job', id);
        const status = await runJob(join(root, id), job, allowed, demo);
        console.log(now(), job.path, status);
        if (!status.startsWith('Verified')) process.exitCode = 1;
      } catch (error) {
        const entry = { at: now(), path: redact(job?.path), error: redact(error.message) };
        appendFileSync(join(root, 'blocked.jsonl'), JSON.stringify(entry) + '\n');
        console.error(entry);
        process.exitCode = 1;
      }
    }
    report(root);
    console.log(join(root, 'morning.html'));
  } finally { lock.close(); }
}
if (mode === 'nightly') {
  const window = activeWindow(runs);
  while (Date.now() < window.deadline) {
    if (process.env.DOCTOR_DASHBOARD) console.log('@window', window.id);
    const worker = spawnSync(process.execPath, [process.argv[1], 'once', window.id], { stdio: 'inherit' });
    if (worker.error) console.error(now(), worker.error.message);
    if (process.env.DOCTOR_DASHBOARD) console.log('@idle', worker.status);
    await sleep(Math.min(60000, Math.max(0, window.deadline - Date.now())));
  }
} else if (['once', 'demo'].includes(mode)) {
  const id = mode === 'demo' ? `demo-${stamp()}` : (arg ?? 'manual');
  if (mode === 'demo' && existsSync(join(runs, id))) throw Error('Demo directory already exists');
  if (!/^[\w-]+(?:\.\d+Z)?$/.test(id)) throw Error('Invalid run name');
  await tick(join(runs, id), mode === 'demo');
} else if (mode === 'report') {
  report(resolve(arg));
} else throw Error('Expected demo, once, nightly or report');
