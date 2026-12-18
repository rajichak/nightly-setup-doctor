const $ = id => document.getElementById(id);
const text = (id, value, tone = '') => {
  $(id).textContent = value;
  $(id).className = tone;
};
const clock = at => at ? new Date(at).toLocaleTimeString() : '—';
const elapsed = ms => Number.isFinite(ms) && ms >= 0 ? `${(ms / 1000).toFixed(2)} s` : '—';
const element = (tag, value, tone = '') => {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = tone;
  return node;
};
function options(id, values, selected, label) {
  const select = $(id);
  if (JSON.stringify(values) !== select.dataset.values) {
    select.replaceChildren(...values.map(v => new Option(label(v), v)));
    select.dataset.values = JSON.stringify(values);
  }
  select.value = selected || '';
}
function journal(events, blocked) {
  const logs = $('logs'), timeline = $('timeline'), receipts = $('receipts');
  logs.replaceChildren(); timeline.replaceChildren(); receipts.replaceChildren();
  for (const e of events) {
    const r = e.result;
    const description = [e.event, e.key, e.phase, e.completed?.join(' → '), e.status, e.message,
      r && `${r.command} · exit ${r.code ?? 'unknown'}`].filter(Boolean).join('  ');
    const line = element('div', description, r ? (r.code === 0 ? 'good' : 'bad') : '');
    line.prepend(element('time', clock(e.at)));
    logs.append(line);
    if (r) {
      const output = [r.stdout,r.stderr,r.error,r.signal].filter(Boolean).join('\n').trim();
      logs.append(element('div', output));
      const detail = element('details', '');
      detail.append(element('summary', `${e.key} · ${r.command} · exit ${r.code ?? 'unknown'} · ${elapsed(Date.parse(r.end)-Date.parse(r.start))}`), element('pre', output));
      receipts.append(detail);
    }
    if (['checkpoint','recovery','blocked'].includes(e.event)) {
      const recovery = e.event === 'recovery';
      const stage = e.completed?.at(-1) || 'startup';
      const title = recovery ? `Crash recovery · resumed after ${stage}` : e.status || (e.phase === 'finished' ? 'Workflow finished' : e.phase === 'failed' ? `Workflow failed after ${stage}` : `Checkpoint · ${stage}`);
      const item = element('div', title, recovery ? 'recovery' : '');
      item.append(element('time', clock(e.at)));
      timeline.append(item);
    }
  }
  for (const b of blocked) logs.append(element('div', `${clock(b.at)}  Queue blocked · ${b.path} · ${b.error}`, 'bad'));
  if (!logs.childElementCount) logs.textContent = 'No events recorded.';
  if (!timeline.childElementCount) timeline.textContent = 'No checkpoints recorded.';
  if ($('follow').checked) logs.scrollTop = logs.scrollHeight;
}
let previous, selection = new URLSearchParams(), version = 0;
function render(data) {
  const { shift, history, id, job, events = [], blocked = [], status, finding } = data;
  const active = Boolean(job && shift.running && shift.id === id && shift.job === job && !status);
  const done = events.findLast(e => e.completed)?.completed || [];
  const final = events.findLast(e => ['finished','blocked'].includes(e.event));
  const start = Date.parse(events[0]?.at);
  text('duration', elapsed((final ? Date.parse(final.at) : active ? Date.now() : Number.NaN) - start));
  const signature = JSON.stringify(data);
  if (signature === previous) return;
  previous = signature;
  text('shift', shift.message);
  $('start').disabled = shift.running;
  options('runs', history.map(w => w.id), id, v => v.startsWith('test-') ? `Test fixture · ${v}` : v);
  const jobs = history.find(w => w.id === id)?.jobs || [];
  options('jobs', jobs, job, v => v.length > 16 ? v.slice(0,12) : v);
  $('jobLabel').hidden = jobs.length < 2;
  text('meta', [data.warning, data.repo, data.commit?.slice(0,10), data.repo && (data.demo ? 'Rules' : 'Model workflow'), events.length && new Date(start).toLocaleString()].filter(Boolean).join(' · ') || 'No job evidence yet');
  for (const stage of ['diagnose','verify']) {
    const ready = stage === 'diagnose' || done.includes('handoff');
    if (done.includes(stage)) text(stage, stage === 'verify' && status?.startsWith('Rejected') ? 'Rejected' : 'Completed', status?.startsWith('Rejected') && stage === 'verify' ? 'bad' : 'good');
    else text(stage, !ready ? 'Not started' : status ? 'Blocked' : active ? 'Running' : events.length ? 'Incomplete' : 'Idle');
  }
  const test = events.find(e => e.key === 'test' && e.result)?.result;
  text('tests', !test ? 'No receipt' : test.code === 0 ? 'Passed' : 'Failed', !test ? '' : test.code === 0 ? 'good' : 'bad');
  text('live', active ? '● LIVE' : 'JOURNAL');
  journal(events, blocked);
  text('before', data.original ?? 'No original snapshot recorded.');
  text('after', data.corrected ?? 'No corrected snapshot recorded.');
  text('patch', finding?.patch || 'No patch recorded.');
  text('status', status || (active ? 'In progress' : 'No final verdict recorded'));
  text('reason', [finding?.reason, finding?.analysis].filter(Boolean).join(' '));
  const pending = status?.startsWith('Verified');
  text('count', pending ? '· 1 pending' : '');
  text('approval', pending ? 'Review the proposed README change and test receipts for this job. No changes published.' : 'No verified patch awaiting approval for this job.');
  text('blocked', blocked.map(b => `${b.at} · ${b.path}: ${b.error}`).join('\n'));
}
async function refresh(current) {
  const response = await fetch(`/data?${selection}`);
  if (!response.ok) throw Error(await response.text());
  const data = await response.json();
  if (current !== version) return;
  render(data);
  if ($('error').dataset.connection) { text('error',''); delete $('error').dataset.connection; }
}
function requestRefresh() {
  const current = ++version;
  refresh(current).catch(error => {
    if (current !== version) return;
    $('error').dataset.connection = 'lost';
    text('error', `Refresh failed · displayed data may be stale. ${error.message}`);
  });
}
$('runs').onchange = () => { selection = new URLSearchParams({run:$('runs').value}); requestRefresh(); };
$('jobs').onchange = () => { selection = new URLSearchParams({run:$('runs').value,job:$('jobs').value}); requestRefresh(); };
$('start').onclick = async () => {
  $('start').disabled = true;
  try {
    const response = await fetch('/start', {method:'POST',headers:{'X-Doctor':'start'}});
    if (!response.ok) throw Error(await response.text());
    selection = new URLSearchParams(); text('error',''); requestRefresh();
  } catch (error) { text('error', error.message); $('start').disabled = false; }
};
for (const button of document.querySelectorAll('nav button')) button.onclick = () => {
  for (const tab of document.querySelectorAll('nav button')) {
    tab.setAttribute('aria-pressed', tab === button);
    $(tab.dataset.panel).hidden = tab !== button;
  }
  if ($('follow').checked) $('logs').scrollTop = $('logs').scrollHeight;
};
requestRefresh();
setInterval(requestRefresh, 1000);
