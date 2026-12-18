import { AgentWorkflowRunner, OmegaRuntime, ToolRegistry } from '@future-agi/omega-core';
import { InMemoryMemoryStore } from '@future-agi/omega-memory';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { checkout, now, redact, trust } from './execution.mjs';
import { diagnose, verify } from './agents.mjs';

const runs = resolve('runs');
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

function journalDirectory(input) {
  const destination = resolve(input);
  const suffix = relative(runs, destination);
  const parts = suffix.split(sep);
  if (isAbsolute(suffix) || parts.some(part => !/^[\w-]+(?:\.[\w-]+)*$/.test(part) || reserved.test(part))) {
    throw Error('Expected a journal directory inside runs');
  }
  // Walk from the fixed root: resolving dot segments alone does not catch NTFS junctions.
  let dir = runs;
  for (const part of ['', ...parts]) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error('Unsafe journal directory inside runs');
  }
  for (const name of ['state.sqlite', 'state.sqlite-journal', 'state.sqlite-wal', 'state.sqlite-shm', 'events.jsonl', 'README.diff']) {
    const stat = lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Unsafe journal file inside runs');
  }
  return dir;
}

export function journal(input) {
  const dir = journalDirectory(input);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'state.sqlite'));
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)');
  const get = key => JSON.parse(db.prepare('SELECT value FROM state WHERE key=?').get(key)?.value ?? 'null');
  const put = (key, value) => db.prepare('INSERT OR REPLACE INTO state VALUES (?,?)').run(key, JSON.stringify(value));
  function log(event, details = {}) {
    appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ at: now(), event, ...details }) + '\n');
  }
  async function once(key, work) {
    const saved = get(key);
    if (saved?.done) return saved.value;
    if (saved) throw Error(`Uncertain outcome: ${key}; review required`);
    db.prepare('INSERT INTO state VALUES (?,?)').run(key, JSON.stringify({ started: now() }));
    log('started', { key });
    const value = await work();
    put(key, { done: true, value });
    log('completed', { key, ...(value?.command ? { result: value } : {}) });
    return value;
  }
  return { dir, get, put, log, once, close: () => db.close() };
}
const stages = ['diagnose', 'handoff', 'verify'];
const graph = { id: 'doctor', name: 'Nightly Setup Doctor',
  nodes: stages.map(id => ({ id, kind: 'tool', config: { tool: id } })),
  edges: stages.slice(1).map((target, i) => ({ id: `e${i}`, source: stages[i], target })) };

export async function runJob(dir, job, allowed, demo = false, onCheckpoint, onDispatch) {
  trust(job, allowed);
  const state = journal(dir);
  const { get, put, once, log } = state;
  try {
    const identity = JSON.stringify([job.path, job.commit, demo]);
    if (get('identity') && get('identity') !== identity) throw Error('Job identity mismatch');
    const savedStatus = get('status');
    if (savedStatus) {
      onDispatch?.('cached');
      return savedStatus;
    }
    onDispatch?.(get('identity') ? 'resumed' : 'fresh');
    if (get('identity')) log('recovery', { completed: get('checkpoint')?.completedNodeIds ?? [] });
    put('identity', identity);
    const work = await once('workspace', () => mkdtempSync(join(tmpdir(), 'nightly-doctor-')));
    const memory = new InMemoryMemoryStore();
    if (get('record')?.done) {
      await memory.importPortableState({ records: [get('record').value], blocks: [], links: [], operations: [] });
    }
    const patch = join(state.dir, 'README.diff');
    const steps = {
      async diagnose() {
        const root = await once('clone-a', () => checkout(job, join(work, 'original')));
        const finding = get('finding')?.value ?? await diagnose(root, demo, once);
        put('finding', { done: true, value: finding });
        return { reason: finding.reason };
      },
      async handoff() {
        const finding = get('finding').value;
        const record = await once('record', async () => {
          writeFileSync(patch, finding.patch);
          return memory.put({ scope: 'global', content: JSON.stringify(finding), tags: [job.commit], importance: 1 });
        });
        return { id: record.id };
      },
      async verify() {
        const record = await memory.get(get('record').value.id);
        const root = await once('clone-b', () => checkout(job, join(work, 'corrected')));
        const result = await verify(root, JSON.parse(record.content), patch, demo, once);
        put('verdict', result);
        return { result };
      }
    };
    const tools = new ToolRegistry();
    for (const name of stages) tools.register({ name, description: name, inputSchema: { type: 'object' },
      execute: async () => {
        try { return await steps[name](); }
        catch (error) { put('failure', redact(error.message)); throw error; }
      } });
    const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), journal: false,
      onEvent(event) {
        if (!event.checkpoint) return;
        put('checkpoint', event.checkpoint);
        log('checkpoint', { completed: event.checkpoint.completedNodeIds, phase: event.checkpoint.phase });
        onCheckpoint?.(event.checkpoint);
      } });
    const checkpoint = get('checkpoint');
    if (checkpoint?.phase !== 'finished') {
      const input = { input: { revision: job.commit } };
      const result = checkpoint ? await runner.resume(graph, input, { checkpoint }) : await runner.run(graph, input);
      if (result.status !== 'succeeded') throw Error(get('failure') || `Workflow ${result.status}`);
    }
    if (!get('verdict')) throw Error(get('failure') || 'No verification evidence');
    put('status', get('verdict'));
    log('finished', { status: get('status') });
    try { rmSync(work, { recursive: true, force: true }); }
    catch (error) { log('cleanup failed', { message: redact(error.message) }); }
  } catch (error) {
    put('status', `Blocked: ${redact(error.message)}`);
    log('blocked', { status: get('status') });
  } finally { state.close(); }
  const saved = journal(dir);
  try { return saved.get('status'); } finally { saved.close(); }
}
