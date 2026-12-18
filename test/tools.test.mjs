import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const cli = resolve('src/cli.mjs');
const sample = resolve('samples/broken-onboarding');
const read = path => readFileSync(path, 'utf8');
function workspace(t) {
  const previous = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'doctor-tools-'));
  process.chdir(dir);
  t.after(() => {
    process.chdir(previous);
    rmSync(dir, { recursive: true, force: true });
  });
}
function interceptSpawn(t, handler) {
  const mock = t.mock.method(child, 'spawnSync', handler);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('coverage preparation creates its output folder without destroying previous reports', async t => {
  workspace(t);
  await import('../scripts/prepare-coverage.mjs');
  writeFileSync('coverage/keep', 'existing');
  await import('../scripts/prepare-coverage.mjs?again');
  assert.equal(read('coverage/keep'), 'existing');
});

test('scanner wrapper records missing configuration, success, gate failure and failed launch without network', async t => {
  workspace(t);
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  for (const key of ['SONAR_TOKEN','SONAR_HOST_URL']) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const outcomes = [0, 2, null];
  interceptSpawn(t, (command, args, options) => {
    assert.match([command,...args].join(' '), /sonar-scanner/);
    assert.equal(options.timeout, 600000);
    return { status: outcomes.shift() };
  });
  await import('../scripts/sonar.mjs?missing');
  assert.equal(process.exitCode, 1);
  assert.match(read('runs/sonar.txt'), /Not run/);
  assert.equal(outcomes.length, 3);
  writeFileSync('.env', 'SONAR_HOST_URL=https://example.invalid\nSONAR_TOKEN=fixture\n');
  for (const [code, message] of [[0,/gate passed/],[2,/exit 2/],[1,/exit unknown/]]) {
    process.exitCode = 0;
    await import(`../scripts/sonar.mjs?case=${code}`);
    assert.equal(process.exitCode, code);
    assert.match(read('runs/sonar.txt'), message);
  }
  assert.equal(outcomes.length, 0);
});

test('CLI rejects unsafe windows, records queue errors, regenerates report and executes bundled demo', { timeout: 300000 }, t => {
  workspace(t);
  mkdirSync('config');
  writeFileSync('.env', 'DOCTOR_DASHBOARD=1\n');
  writeFileSync('config/trust.local.json', '[]');
  writeFileSync('config/queue.local.json', JSON.stringify([{ path: '<bad>', commit: 'a'.repeat(40) }]));
  const run = (...args) => child.spawnSync(process.execPath, [cli,...args], { encoding: 'utf8', timeout: 180000 });
  assert.match(run('once','../other').stderr, /Invalid run name/);
  assert.match(run('unknown').stderr, /Expected demo/);
  assert.equal(run('once').status, 1);
  const log = read('runs/manual/shift.jsonl').trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.map(e => e.event), ['pass-start','queue-blocked','pass-end']);
  const report = 'runs/manual/morning.html';
  rmSync(report);
  assert.equal(run('report','runs/manual').status, 0);
  assert.match(read(report), /&lt;bad&gt;/);
  cpSync(sample, 'samples/broken-onboarding', { recursive: true });
  const result = run('demo');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /@job [0-9a-f]{64}/);
  const demo = readdirSync('runs').find(name => name.startsWith('demo-'));
  assert.match(read(join('runs',demo,'morning.html')), /Rules demo/);
  assert.equal(existsSync('runs/manual/blocked.jsonl'), true);
});

test('supervisor handles a failed worker and stops at the existing deadline with a controlled clock', async t => {
  workspace(t);
  const argv = process.argv;
  const original = process.env.DOCTOR_DASHBOARD;
  process.argv = [process.execPath, cli, 'nightly'];
  process.env.DOCTOR_DASHBOARD = '1';
  t.after(() => {
    process.argv = argv;
    if (original === undefined) delete process.env.DOCTOR_DASHBOARD;
    else process.env.DOCTOR_DASHBOARD = original;
  });
  let clock = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => clock);
  const output = t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  interceptSpawn(t, (command, args) => {
    clock += 8 * 3600000;
    assert.equal(command, process.execPath);
    assert.deepEqual(args, [cli, 'once', '2026-01-01T00-00-00.000Z']);
    return { status: 1, error: Error('failed worker') };
  });
  await import('../src/cli.mjs?controlled');
  assert.equal(errors.mock.calls[0].arguments[1], 'failed worker');
  assert.deepEqual(output.mock.calls.slice(1,3).map(c => c.arguments[0]), ['@window','@idle']);
  const log = read('runs/2026-01-01T00-00-00.000Z/shift.jsonl');
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).event), ['shift-start','shift-end']);
});
