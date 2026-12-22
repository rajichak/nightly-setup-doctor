import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { command, git, inspect, read, redact, trust, checkout } from '../src/execution.mjs';
import { diagnose, endpoint, plan, verify } from '../src/agents.mjs';
import { journal, runJob } from '../src/workflow.mjs';
import { report } from '../src/report.mjs';
import { drain } from '../src/queue.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync('samples/broken-onboarding', root, { recursive: true });
  return root;
}
function environment(t, values) {
  for (const [key,value] of Object.entries(values)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
}

test('endpoint approval is exact, HTTPS-only for remote models and forbids embedded credentials', t => {
  const approved = 'https://example.invalid/v1/chat';
  environment(t, { MODEL_URL: approved, APPROVED_MODEL_URL: approved, MODEL_KEY:'fixture-key', SONAR_TOKEN:'fixture-token' });
  assert.equal(endpoint().href, approved);
  for (const url of ['http://example.invalid/', approved + '?redirect', 'ftp://127.0.0.1/', 'http://user:pass@127.0.0.1/']) {
    process.env.MODEL_URL = url;
    assert.throws(endpoint, /approval/);
  }
  process.env.MODEL_URL = 'http://[::1]/chat';
  assert.equal(endpoint().hostname, '[::1]');
  const clean = redact('fixture-key and fixture-token\nAuthorization: Bearer hidden\nAPI_KEY = sensitive\npassword: private\nOK');
  assert.doesNotMatch(clean, /fixture-|hidden|sensitive|private/);
  assert.match(clean, /OK$/);
});

test('redaction handles long whitespace, wrapped secrets and adjacent lines', () => {
  const gap = ' '.repeat(100000);
  assert.equal(redact(`API-Key${gap}=\r\n  private\r\nTOKEN: hidden\nOK`),
    'API-Key [redacted]\r\nTOKEN [redacted]\nOK');
  const empty = 'secret' + '\n'.repeat(100000);
  assert.equal(redact(empty), empty);
  assert.equal(redact('password'), 'password');
});

test('Git and npm ignore inherited search paths and local launchers', async t => {
  const root = fixture(t);
  const app = join(root, 'app');
  environment(t, { PATH: root, ComSpec: join(root, 'missing.exe') });
  // Import after changing PATH because the execution environment is built once.
  const isolated = await import('../src/execution.mjs?isolated');
  writeFileSync(join(app, 'npm.cmd'), '@exit /b 91\r\n');
  writeFileSync(join(app, 'git.exe'), 'not an executable');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  writeFileSync(join(app, 'check.cjs'), `
    const path = require('node:path');
    if (process.env.PATH.split(path.delimiter).includes(path.dirname(process.cwd()))) process.exit(92);
  `);
  assert.match(isolated.git(app, '--version'), /git version/);
  const result = isolated.command(app, 'test');
  assert.equal(result.code, 0, result.error || result.stderr);
});

test('inspection and execution refuse unsafe packages, scripts, locks and ancestors', t => {
  const root = fixture(t);
  const app = join(root, 'app');
  assert.throws(() => command(app, 'publish'), /Unsupported operation/);
  assert.throws(() => plan({ locked:false, scripts:['test'] }), /locked/);
  assert.throws(() => plan({ locked:true, scripts:[] }), /locked/);
  writeFileSync(join(app,'npm-shrinkwrap.json'), '{}');
  assert.throws(() => command(app, 'install'), /Forbidden/);
  rmSync(join(app,'npm-shrinkwrap.json'));
  writeFileSync(join(app,'package-lock.json'), '@omega%2fpackage');
  assert.throws(() => command(app, 'install'), /Forbidden/);
  assert.throws(() => command(join(app,'missing'), 'test'), /ancestor/);
  mkdirSync(join(root,'node_modules'));
  mkdirSync(join(root,'.git'));
  assert.equal(inspect(root).packages.length, 1);
  const bad = join(root,'-bad');
  mkdirSync(bad);
  writeFileSync(join(bad,'package.json'), '{}');
  assert.throws(() => inspect(root), /Unsupported package path/);
  rmSync(bad, { recursive:true });
  symlinkSync(app, join(root,'link'), 'junction');
  assert.throws(() => inspect(root), /Symlinks/);
});

test('diagnosis requires real missing-manifest evidence and an eligible model choice', async t => {
  const root = fixture(t);
  const failure = { code:1, stderr:'ENOENT package.json' };
  for (const receipt of [{ code:0 }, { error:'timeout' }, { code:1, stderr:'ENOENT other' }, { code:1, stderr:'permission denied' }]) {
    await assert.rejects(diagnose(root, true, async () => receipt), /not reproduced/);
  }
  await assert.rejects(diagnose(root, false, async key => key === 'original' ? failure : { path:'../escape' }), /No supported/);
  environment(t, { MODEL_URL:'http://127.0.0.1:11434/v1/chat/completions', MODEL_KEY:'local-test' });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer local-test');
    assert.equal(options.redirect, 'error');
    return new Response('unavailable', { status:503 });
  });
  await assert.rejects(diagnose(root, false, async (key, work) => key === 'original' ? failure : work()), /Model HTTP 503/);
  rmSync(join(root,'app/package-lock.json'));
  await assert.rejects(diagnose(root, true, async () => failure), /Unexpected sample layout/);
  writeFileSync(join(root,'README.md'), 'npm test\n');
  await assert.rejects(diagnose(root,true,assert.fail), /Unsupported onboarding/);
  writeFileSync(join(root,'package.json'), '{}');
  await assert.rejects(diagnose(root,true,assert.fail), /Unsupported onboarding/);
});

test('verification refuses tampering, unexpected output, command errors and model vetoes', async t => {
  const root = fixture(t);
  const file = join(root,'README.diff');
  writeFileSync(file, 'changed');
  const finding = { path:'app', patch:'expected' };
  const run = async (_,work) => work();
  await assert.rejects(verify(root, { path:'absent' }, file, true, run), /Missing target/);
  await assert.rejects(verify(root, finding, file, true, run), /changed after handoff/);
  const pkg = { path:'app', locked:true, scripts:['test'] };
  const receipts = { 'clean-inspection': { packages:[pkg], readme:'npm test\r\n' }, apply:'wrong' };
  const replay = async key => receipts[key];
  const check = () => verify(root, finding, file, false, replay);
  assert.equal(await check(), 'Rejected: unexpected patch');
  receipts.apply = 'cd app\r\nnpm ci --ignore-scripts\r\nnpm test\r\n';
  receipts.install = { error:'timeout', code:0 };
  assert.equal(await check(), 'Rejected: npm ci --ignore-scripts');
  Object.assign(receipts, { install:{code:0}, test:{code:0}, review:{accept:'true'} });
  assert.equal(await check(), 'Rejected: independent review');
});

test('blocked and incomplete workflows retain evidence without replaying uncertain operations', async t => {
  const repo = realpathSync(fixture(t));
  git(repo,'init');
  git(repo,'add','.');
  git(repo,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Fixture');
  const job = { path:repo, commit:git(repo,'rev-parse','HEAD').trim() };
  const alias = { ...job, path:repo + '/.' };
  assert.throws(() => trust(alias,[alias]), /canonical/);
  assert.throws(() => checkout({ ...job, commit:'0'.repeat(40) },repo), /mismatch/);
  assert.throws(() => git(repo,'rev-parse','--verify','missing-ref'), /revision|reference/i);
  const root = mkdtempSync(resolve('runs','test-edges-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const dir = join(root,'interrupted');
  const db = journal(dir);
  db.put('identity', JSON.stringify([repo, job.commit, true]));
  db.put('workspace', { done:true, value:repo });
  db.put('clone-a', { started:'2026-01-01T00:00:00Z' });
  db.log('started', {key:'clone-a'});
  db.close();
  report(root);
  assert.match(read(join(root,'morning.html')), /Interrupted/);
  const status = await runJob(dir, job, [job], true);
  assert.match(status, /^Blocked: Uncertain outcome: clone-a/);
  const prior = read(join(dir,'events.jsonl'));
  assert.equal(await runJob(dir, job, [job], true), status);
  assert.equal(read(join(dir,'events.jsonl')), prior);
  const corrupt = journal(join(root,'corrupt'));
  corrupt.put('checkpoint', { phase:'finished' });
  corrupt.put('workspace', { done:true, value:repo });
  corrupt.close();
  assert.match(await runJob(join(root,'corrupt'), job, [job], true), /No verification evidence/);
  const invalid = join(root,'invalid');
  mkdirSync(invalid);
  mkdirSync(join(invalid,'state.sqlite'));
  assert.throws(() => journal(invalid), /Unsafe journal file/);
  assert.equal(await drain(root,[{...job, notBefore:'tomorrow'}],[job]), true);
  assert.match(read(join(root,'blocked.jsonl')), /Invalid notBefore/);
});
