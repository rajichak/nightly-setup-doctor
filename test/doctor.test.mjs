import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { git, read, redact, trust } from '../src/execution.mjs';
import { endpoint, plan } from '../src/agents.mjs';
import { runJob, journal } from '../src/workflow.mjs';
import { activeWindow } from '../src/schedule.mjs';
import { dashboard, snapshot } from '../src/dashboard.mjs';
import { escape, report } from '../src/report.mjs';

const root = resolve('runs', `test-${Date.now()}`);
mkdirSync(root, { recursive: true });
function sample(name, fail = false) {
  const target = join(root, name);
  cpSync('samples/broken-onboarding', target, { recursive: true });
  if (fail) writeFileSync(join(target, 'app/add.cjs'), 'module.exports = () => 0;\n');
  git(target, 'init');
  git(target, 'add', '.');
  git(target, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Fixture');
  return { path: realpathSync(target), commit: git(target, 'rev-parse', 'HEAD').trim() };
}

test('deny untrusted revisions, external endpoints and unsafe HTML', () => {
  assert.throws(() => trust({ commit: 'a'.repeat(40), path: root }, []), /Untrusted/);
  delete process.env.APPROVED_MODEL_URL;
  process.env.MODEL_URL = 'https://example.invalid';
  assert.throws(endpoint, /approval/);
  delete process.env.MODEL_URL;
  assert.equal(endpoint().hostname, '127.0.0.1');
  assert.equal(escape('<script>&'), '&lt;script&gt;&amp;');
  assert.ok(!redact('token=hidden').includes('hidden'));
  assert.deepEqual(plan({ locked: true, path: 'sub', scripts: ['test'] }), ['cd sub','npm ci --ignore-scripts','npm test']);
});

test('scheduled ticks retain the original deadline and rotate at eight hours', () => {
  const start = Date.now();
  const first = activeWindow(root, start);
  assert.deepEqual(activeWindow(root, start + 6 * 3600000), first);
  assert.equal(first.deadline - start, 8 * 3600000);
  assert.notEqual(activeWindow(root, first.deadline).id, first.id);
});

test('unknown receipts never replay', async () => {
  const db = journal(join(root, 'uncertain'));
  db.put('test', { started: new Date().toISOString() });
  await assert.rejects(db.once('test', () => assert.fail()), /Uncertain/);
  db.close();
});

test('process interruption restores Omega handoff and never repeats completed commands', async () => {
  const job = sample('good');
  const dir = join(root, 'recovered');
  const child = spawnSync(process.execPath, ['test/crash.mjs', dir, JSON.stringify(job)], { encoding: 'utf8', timeout: 180000 });
  assert.ifError(child.error);
  assert.equal(child.status, 71, child.stderr || 'Expected crash after handoff');
  const selection = new URLSearchParams({ run: root.split(/[\\/]/).at(-1), job: 'recovered' });
  const interrupted = snapshot(resolve('runs'), selection, {});
  assert.deepEqual(interrupted.events.at(-1).completed, ['diagnose', 'handoff']);
  assert.equal(interrupted.finding, undefined);
  assert.equal(interrupted.status, undefined);
  assert.match(await runJob(dir, job, [job], true), /^Verified/);
  assert.match(await runJob(dir, job, [job], true), /^Verified/);
  const events = read(join(dir, 'events.jsonl')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(e => e.event === 'recovery').length, 1);
  assert.deepEqual(events.filter(e => e.result).map(e => e.key), ['original','install','build','test']);
  assert.notEqual(events.find(e => e.key === 'original' && e.result).result.code, 0);
  assert.equal(git(job.path, 'status', '--porcelain'), '');
  report(root);
  assert.match(read(join(root, 'morning.html')), /Recovery history · 1/);

  const server = dashboard(resolve('runs'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const data = await (await fetch(`${origin}/data?${selection}`)).json();
    assert.equal(data.job, 'recovered');
    assert.equal(data.shift.running, false);
    assert.deepEqual(data.events, events);
    assert.match(data.status, /^Verified/);
    assert.doesNotMatch(data.original, /npm ci/);
    assert.match(data.corrected, /npm ci --ignore-scripts/);
    assert.equal((await fetch(`${origin}/start`, { method: 'POST' })).status, 403);
    assert.equal((await fetch(`${origin}/.env`)).status, 404);
  } finally { server.close(); }
});

test('failed tests veto approval', async () => {
  const job = sample('bad', true);
  assert.match(await runJob(join(root, 'rejected'), job, [job], true), /^Rejected: npm test/);
});

test('both SDK agents receive grounded sample evidence via an offline provider stub', async t => {
  const roles = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.hostname, '127.0.0.1');
    const { messages } = JSON.parse(options.body);
    roles.push(messages[0].content);
    const value = roles.length === 1 ? { path: 'app', reason: 'Nested manifest' } : { accept: true };
    return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
  });
  const job = sample('sdk');
  assert.match(await runJob(join(root, 'model'), job, [job]), /^Verified/);
  assert.equal(roles.length, 2);
  assert.match(roles[1], /Independently/);
});
