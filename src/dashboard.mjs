import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

function dirs(root) {
  return existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [];
}
function file(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile();
}
function lines(path) {
  if (!file(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return { event: 'Incomplete journal entry' }; }
  });
}
function jobData(dir) {
  const events = lines(join(dir, 'events.jsonl'));
  const path = join(dir, 'state.sqlite');
  // Even a read-only SQLite connection can briefly block a checkpoint commit.
  const terminal = events.findLast(e => e.event === 'finished' || e.event === 'blocked');
  if (!terminal) return { events };
  const data = { events, status: terminal.status };
  let db;
  try {
    if (!file(path)) throw Error();
    db = new DatabaseSync(path, { readOnly: true });
    const query = db.prepare('SELECT value FROM state WHERE key=?');
    const get = key => JSON.parse(query.get(key)?.value ?? 'null');
    const [repo, commit, demo] = JSON.parse(get('identity'));
    const finding = get('finding')?.value;
    Object.assign(data, { repo, commit, demo, finding, status: get('status'),
      original: get('clean-inspection')?.value?.readme, corrected: get('apply')?.value });
  } catch { data.warning = 'State unavailable; showing journal evidence only.'; }
  finally { db?.close(); }
  return data;
}
export function snapshot(root, params, shift) {
  const history = dirs(root).map(id => {
    const dir = join(root, id);
    const jobs = dirs(dir).filter(j => file(join(dir, j, 'events.jsonl')));
    const paths = [join(dir, 'blocked.jsonl'), ...jobs.map(j => join(dir, j, 'events.jsonl'))];
    return { id, jobs, time: Math.max(...paths.map(p => file(p) ? lstatSync(p).mtimeMs : 0)) };
  }).filter(w => w.time || w.id === shift.id).sort((a,b) => b.time - a.time);
  const selected = history.find(w => w.id === (params.get('run') || shift.id)) ?? history.find(w => !w.id.startsWith('test-')) ?? history[0];
  if (!selected) return { history, shift };
  const { id, jobs } = selected;
  const job = jobs.find(j => j === (params.get('job') || (id === shift.id && shift.job))) ?? jobs[0];
  const dir = join(root, id);
  return { history, shift, id, job, blocked: lines(join(dir, 'blocked.jsonl')),
    ...(job && jobData(join(dir, job))) };
}

function launch(shift) {
  const worker = spawn(process.execPath, ['src/cli.mjs', 'nightly'], {
    env: { ...process.env, DOCTOR_DASHBOARD: '1' }, stdio: ['ignore','pipe','inherit']
  });
  Object.assign(shift, { running: true, id: null, job: null, message: 'Starting supervisor' });
  createInterface({ input: worker.stdout }).on('line', line => {
    const [tag, value] = line.split(' ');
    if (tag === '@window') Object.assign(shift, { id: value, job: null, message: 'Checking queue' });
    else if (tag === '@job') Object.assign(shift, { job: value, message: 'Worker active' });
    else if (tag === '@idle') Object.assign(shift, { job: null, message: value === '0' ? 'Waiting for next tick' : 'Worker failed · check terminal and journal' });
    else console.log(line);
  });
  worker.on('error', console.error);
  worker.on('close', code => Object.assign(shift, { running: false, job: null, message: code === 0 ? 'Shift ended' : 'Supervisor stopped · check terminal' }));
}
const assets = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']], ['/style.css',['style.css','text/css']]]);
export function dashboard(root = resolve('runs'), start = launch) {
  const shift = { running: false, message: 'No active shift here' };
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const send = (code, body, type = 'text/plain') => res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8` }).end(body);
    const host = req.headers.host;
    if (!['localhost','127.0.0.1'].some(h => host === `${h}:${req.socket.localPort}`)) return send(403,'Local only');
    try {
      const url = new URL(req.url, `http://${host}`);
      if (req.method === 'POST' && url.pathname === '/start') {
        if (req.headers.origin !== `http://${host}` || req.headers['x-doctor'] !== 'start') return send(403,'Invalid origin');
        if (shift.running) return send(409,'Shift already active');
        if (!['queue','trust'].every(k => file(`config/${k}.local.json`))) return send(400,'Configure the local queue and trust list first.');
        start(shift);
        return send(202,'Started');
      }
      if (req.method !== 'GET') return send(405,'Unsupported method');
      if (url.pathname === '/data') return send(200, JSON.stringify(snapshot(root, url.searchParams, shift)), 'application/json');
      const asset = assets.get(url.pathname);
      if (!asset) return send(404,'Not found');
      send(200, readFileSync(new URL(`../dashboard/${asset[0]}`, import.meta.url)), asset[1]);
    } catch (error) { console.error(error); send(500,'Dashboard unavailable · check terminal'); }
  });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  dashboard().listen(4173, '127.0.0.1', () => console.log('http://localhost:4173'));
}
