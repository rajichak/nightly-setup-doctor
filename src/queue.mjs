import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { now, redact, trust } from './execution.mjs';
import { runJob } from './workflow.mjs';

export function dueAt(value) {
  if (value === undefined) return 0;
  const match = typeof value === 'string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(?:Z|\+00:00)$/.exec(value);
  const seconds = match && Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(seconds) || new Date(seconds).toISOString() !== `${match[1]}.000Z`) {
    throw Error('Invalid notBefore: expected a UTC timestamp such as 2030-01-01T12:00:00Z');
  }
  // Round sub-millisecond timestamps up so an entry never starts early.
  return seconds + Math.ceil(Number((match[2] ?? '').padEnd(9, '0')) / 1000000);
}

export function shiftLog(root, event, fields = {}) {
  const line = JSON.stringify({ at: now(), event, ...fields });
  appendFileSync(join(root, 'shift.jsonl'), line + '\n');
  console.log(line);
}

export async function drain(root, queue, allowed, demo = false, clock = Date.now) {
  const seen = new Set();
  let failed = false;
  for (const job of queue) {
    let attempt;
    try {
      const due = dueAt(job.notBefore);
      if (clock() < due) continue;
      trust(job, allowed);
      const id = createHash('sha256').update(JSON.stringify([job.path, job.commit])).digest('hex');
      if (seen.has(id)) continue;
      seen.add(id);
      const identity = { id, path: redact(job.path), commit: job.commit };
      const status = await runJob(join(root, id), job, allowed, demo, undefined, source => {
        attempt = { ...identity, source };
        if (source !== 'cached') {
          shiftLog(root, 'job-start', attempt);
          if (process.env.DOCTOR_DASHBOARD) console.log('@job', id);
        }
      });
      shiftLog(root, attempt.source === 'cached' ? 'cached-result' : 'job-end', { ...attempt, status });
      if (!status.startsWith('Verified')) failed = true;
    } catch (error) {
      const entry = { at: now(), path: redact(job?.path), error: redact(error.message) };
      appendFileSync(join(root, 'blocked.jsonl'), JSON.stringify(entry) + '\n');
      shiftLog(root, attempt ? 'job-end' : 'queue-blocked', { ...attempt, ...entry, status: 'Blocked' });
      failed = true;
    }
  }
  return failed;
}
