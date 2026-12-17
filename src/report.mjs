import { existsSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { journal } from './workflow.mjs';
import { read, now } from './execution.mjs';

export const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function receipt(r) {
  if (!r) return '';
  return `<details open><summary>${escape(r.command)} · exit ${escape(r.code ?? 'unknown')}</summary>
    <small>${escape(r.cwd)}<br>${escape(r.start)} → ${escape(r.end)}</small>
    <pre>${escape([r.stdout, r.stderr, r.error, r.signal].filter(Boolean).join('\n'))}</pre></details>`;
}
function card(dir) {
  const db = journal(dir);
  try {
    const { get } = db;
    const [repo, sha, demo] = JSON.parse(get('identity'));
    const events = read(join(dir, 'events.jsonl')).trim().split('\n').filter(Boolean).map(JSON.parse);
    const recoveries = events.filter(e => e.event === 'recovery');
    const status = get('status') || 'Interrupted';
    const finding = get('finding')?.value;
    return `<article><small>${escape(sha)} · ${demo ? 'Rules demo' : 'Model workflow'}</small><h2>${escape(repo)}</h2>
      <strong>${escape(status)}</strong><p>${escape(finding?.reason)}</p>
      <section><div><h3>01 / Original</h3>${receipt(get('original')?.value) || 'No receipt'}</div>
      <div><h3>02 / Corrected</h3>${['install','build','test'].map(k => receipt(get(k)?.value)).join('') || 'No receipts'}</div></section>
      <h3>Recovery history · ${recoveries.length}</h3>${recoveries.map(e => `<p>${escape(e.at)} · resumed after ${escape(e.completed.join(', ') || 'startup')}</p>`).join('')}
      <h3>Pending approvals</h3>${status.startsWith('Verified') ? 'Human review required. No changes published.' : 'No verified patch.'}
      <details><summary>Proposed README diff</summary><pre>${escape(finding?.patch)}</pre></details></article>`;
  } finally { db.close(); }
}
export function report(root) {
  const cards = readdirSync(root).map(name => join(root, name)).filter(dir => existsSync(join(dir, 'events.jsonl'))).map(card);
  if (existsSync(join(root, 'blocked.jsonl'))) {
    cards.push(`<article><h2>Queue rejections</h2><pre>${escape(read(join(root, 'blocked.jsonl')))}</pre></article>`);
  }
  writeFileSync(join(root, 'morning.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Morning · Nightly Setup Doctor</title>
  <style>body{margin:5vw auto;width:90%;max-width:1200px;background:#10182b;color:#edf5fc;font:16px/1.6 system-ui;overflow-wrap:anywhere}h1{font-size:clamp(32px,5vw,64px);margin:0;letter-spacing:-.05em}article{background:#192640;padding:3%;border-radius:24px;margin:28px 0}small{color:#a8bdd6}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:20px}div{min-width:0}strong,h3{color:#59e3cb}div:first-child h3{color:#ffae92}details{padding:14px;background:#10182b;border-radius:12px;margin:12px 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;max-height:320px;overflow:auto}</style>
  <strong>NIGHT SHIFT / WEMAKEDEVS</strong><h1>Nightly Setup Doctor</h1><small>Morning report · ${now()} · ${cards.length} jobs · SonarQube: ${escape(existsSync(join(root,'..','sonar.txt')) ? read(join(root,'..','sonar.txt')) : 'not run')}</small>${cards.join('')}</html>`);
}
