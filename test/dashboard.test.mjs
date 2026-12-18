import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { request, Server } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dashboard, snapshot } from '../src/dashboard.mjs?server';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-ui-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('history tolerates missing, partial and damaged runs and cannot select paths outside history', t => {
  const root = temp(t);
  const params = new URLSearchParams({ run: '../outside', job: '../../private' });
  assert.deepEqual(snapshot(join(root,'absent'), params, {}).history, []);
  const job = join(root,'window','job');
  mkdirSync(job, { recursive: true });
  mkdirSync(join(root, 'empty'));
  writeFileSync(join(root,'window','blocked.jsonl'), '{"error":"denied"}\n');
  const events = join(job,'events.jsonl');
  writeFileSync(events, '{"event":"started"}\n{');
  const live = snapshot(root, params, { id:'window', job:'job' });
  assert.equal(live.id, 'window');
  assert.equal(live.job, 'job');
  assert.equal(live.events[1].event, 'Incomplete journal entry');
  assert.equal(live.blocked[0].error, 'denied');
  assert.equal(live.warning, undefined);
  writeFileSync(events, '{"event":"blocked","status":"Blocked"}\n');
  for (const corrupt of [false,true]) {
    if (corrupt) writeFileSync(join(job,'state.sqlite'), 'not a database');
    const result = snapshot(root, new URLSearchParams(), { id:'window', job:'job' });
    assert.equal(result.status, 'Blocked');
    assert.match(result.warning, /unavailable/);
  }
  assert.equal(snapshot(root, new URLSearchParams(), { id:'empty' }).job, undefined);
});

test('HTTP assets, local-only controls, concurrent starts and worker lifecycle', async t => {
  const previous = process.cwd();
  t.after(() => process.chdir(previous));
  const root = temp(t);
  process.chdir(root);
  const workers = [];
  const spawn = t.mock.method(child, 'spawn', (exe, args, options) => {
    assert.equal(exe, process.execPath);
    assert.deepEqual(args, ['src/cli.mjs','nightly']);
    assert.equal(options.env.DOCTOR_DASHBOARD, '1');
    const worker = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    workers.push(worker);
    return worker;
  });
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
  const server = dashboard();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(origin + path);
  const state = async () => (await (await get('/data')).json()).shift;
  const start = (site = origin) => fetch(origin + '/start', { method:'POST', headers:{ origin:site, 'X-Doctor':'start' } });
  for (const [path, type] of [['/','text/html'],['/app.js','text/javascript'],['/style.css','text/css']]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').startsWith(type));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.ok((await response.text()).length > 100);
  }
  const req = request(origin + '/data', { headers: { Host: 'other.invalid' } });
  req.end();
  const [forbidden] = await once(req,'response');
  forbidden.resume();
  assert.equal(forbidden.statusCode, 403);
  assert.equal((await fetch(origin + '/', { method:'PUT' })).status, 405);
  assert.equal((await start('https://other.invalid')).status, 403);
  assert.equal((await start()).status, 400);
  assert.equal(workers.length, 0);
  mkdirSync('config');
  for (const file of ['queue','trust']) writeFileSync(`config/${file}.local.json`, '[]');
  assert.equal((await start()).status, 202);
  assert.equal((await start()).status, 409);
  assert.equal(workers.length, 1);
  const worker = workers[0];
  worker.stdout.write('worker output\n@window current\n');
  assert.equal((await state()).id, 'current');
  worker.stdout.write('@job example\n');
  assert.equal((await state()).job, 'example');
  worker.stdout.write('@idle 0\n');
  assert.match((await state()).message, /Waiting/);
  worker.stdout.write('@idle 1\n');
  assert.match((await state()).message, /failed/);
  worker.emit('close', 1);
  assert.equal((await state()).running, false);
  assert.equal((await start()).status, 202);
  workers[1].emit('close', 0);
  assert.equal((await state()).message, 'Shift ended');
  writeFileSync('runs', 'not a directory');
  const errors = t.mock.method(console,'error', () => {});
  assert.equal((await get('/data')).status, 500);
  assert.equal(errors.mock.callCount(), 1);
});

test('dashboard entry point binds only IPv4 loopback', async t => {
  const previous = process.argv[1];
  process.argv[1] = resolve('src/dashboard.mjs');
  t.after(() => { process.argv[1] = previous; });
  const listen = t.mock.method(Server.prototype, 'listen', (port, host, ready) => {
    assert.equal(host, '127.0.0.1');
    assert.equal(port, 4173);
    ready();
  });
  await import('../src/dashboard.mjs');
  assert.equal(listen.mock.callCount(), 1);
});
