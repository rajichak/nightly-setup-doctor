import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import { parseHTML } from 'linkedom';

test('dashboard renders the actual page, follows selections and handles stale and failed requests', async t => {
  const { document } = parseHTML(readFileSync('dashboard/index.html', 'utf8'));
  const el = id => document.getElementById(id);
  const text = id => el(id).textContent;
  // Linkedom has a read-only select.value and no Option constructor.
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', { writable: true, value: '' });
  }
  globalThis.document = document;
  globalThis.Option = function(label, value) {
    const option = document.createElement('option');
    option.textContent = label;
    option.value = value;
    return option;
  };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  let tick;
  t.mock.method(globalThis, 'setInterval', (callback, ms) => {
    assert.equal(ms, 1000);
    tick = callback;
  });
  const empty = { history: [], shift: { running: false, message: 'Idle' } };
  const requests = [];
  let respond = () => Response.json(empty);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return respond(url);
  });
  await import('../dashboard/app.js');
  await settle();
  assert.match(text('logs'), /No events/);
  assert.match(text('timeline'), /No checkpoints/);
  assert.equal(text('duration'), '—');
  const at = '2026-01-01T00:00:00Z';
  const job = '0123456789abcdef012345';
  const data = {
    id: 'test-run', job, history: [{ id: 'test-run', jobs: [job, 'second'] }, { id: 'other', jobs: [] }],
    shift: { running: true, id: 'test-run', job, message: 'Working' },
    repo: 'sample', demo: false, events: [{ at, event: 'started', key: 'original' }]
  };
  const update = async () => { tick(); await settle(); };
  respond = () => Response.json(data);
  await update();
  assert.equal(text('diagnose'), 'Running');
  assert.equal(text('verify'), 'Not started');
  assert.equal(el('start').disabled, true);
  assert.match(text('live'), /LIVE/);
  assert.equal(el('jobLabel').hidden, false);
  data.events.push({ at, event: 'checkpoint', completed: ['diagnose','handoff'] },
    { at, event: 'recovery', completed: ['diagnose','handoff'] });
  await update();
  assert.equal(text('verify'), 'Running');
  assert.match(text('timeline'), /resumed after handoff/);
  data.events.push({ at, event: 'completed', key: 'test', result: { command: 'npm test', code: 0, start: at, end: at, stdout: '<script>bad()</script>' } },
    { at, event: 'checkpoint', completed: ['diagnose','handoff','verify'], phase: 'finished' },
    { at: '2026-01-01T00:00:03Z', event: 'finished' });
  Object.assign(data, { status: 'Verified', original: 'before', corrected: 'after', finding: { patch: '+after' }, shift: empty.shift });
  el('follow').checked = true;
  await update();
  assert.equal(text('duration'), '3.00 s');
  assert.equal(text('tests'), 'Passed');
  assert.equal(el('logs').querySelector('script'), null);
  assert.match(text('receipts'), /<script>bad/);
  el('receipts').firstChild.open = true;
  await update();
  assert.equal(el('receipts').firstChild.open, true);
  for (const button of document.querySelectorAll('nav button')) {
    button.click();
    assert.equal(el(button.dataset.panel).hidden, false);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
  }
  assert.deepEqual(['before','after','patch'].map(text), ['before','after','+after']);
  assert.match(text('approval'), /Review/);
  data.events[3].result.code = 1;
  data.status = 'Rejected: npm test';
  data.blocked = [{ at, path: 'unknown', error: 'Untrusted' }];
  el('jobs').value = 'second';
  el('jobs').onchange();
  await settle();
  assert.equal(requests.at(-1).url, '/data?run=test-run&job=second');
  assert.equal(text('verify'), 'Rejected');
  assert.equal(text('tests'), 'Failed');
  assert.match(text('blocked'), /Untrusted/);
  data.events = [{ at, event: 'checkpoint', completed: [], phase: 'failed' }, { at, event: 'blocked', status: 'Blocked' }];
  data.status = 'Blocked';
  await update();
  assert.equal(text('diagnose'), 'Blocked');
  assert.match(text('timeline'), /Workflow failed/);
  const late = Promise.withResolvers();
  respond = () => late.promise;
  tick();
  respond = () => new Response('offline', { status: 503 });
  el('runs').value = 'other';
  el('runs').onchange();
  await settle();
  assert.equal(requests.at(-1).url, '/data?run=other');
  late.resolve(Response.json(empty));
  await settle();
  assert.match(text('error'), /offline/);
  await el('start').onclick();
  assert.equal(el('start').disabled, false);
  assert.equal(text('error'), 'offline');
  respond = url => url === '/start' ? new Response('Started', { status: 202 }) : Response.json(empty);
  await el('start').onclick();
  await settle();
  assert.equal(requests.at(-2).init.headers['X-Doctor'], 'start');
  assert.equal(requests.at(-1).url, '/data?');
  assert.equal(text('error'), '');
});
