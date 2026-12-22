import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { delimiter, join, relative, dirname } from 'node:path';

export const now = () => new Date().toISOString();
export const read = file => readFileSync(file, 'utf8');
export const json = file => JSON.parse(read(file));
export function redact(value) {
  const input = String(value);
  const labels = /authorization:|password|secret|token|api[_-]?key/gi;
  let text = '';
  let offset = 0;
  for (let match; (match = labels.exec(input)); ) {
    const start = labels.lastIndex;
    let end = start;
    // Skip whitespace (including wrapped values) and at most one separator.
    while (end < input.length && /\s/.test(input[end])) end++;
    if (input[end] === ':' || input[end] === '=') {
      end++;
      while (end < input.length && /\s/.test(input[end])) end++;
    }
    while (end < input.length && input[end] !== '\r' && input[end] !== '\n') end++;
    while (end > start && (input[end - 1] === '\r' || input[end - 1] === '\n')) end--;
    if (end === start) continue;
    text += input.slice(offset, start) + ' [redacted]';
    offset = labels.lastIndex = end;
  }
  text += input.slice(offset);
  for (const key of ['MODEL_KEY', 'SONAR_TOKEN']) {
    if (process.env[key]) text = text.replaceAll(process.env[key], '[redacted]');
  }
  return text;
}
const windows = process.platform === 'win32';
const nodeDir = dirname(process.execPath);
const gitDir = 'C:\\Program Files\\Git\\cmd';
const systemDir = 'C:\\Windows\\System32';
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(temp|tmp|userprofile|home|localappdata|appdata)$/i.test(k)));
env.PATH = (windows ? [nodeDir, gitDir, systemDir] : [nodeDir, '/usr/local/bin', '/usr/bin', '/bin']).join(delimiter);
if (windows) Object.assign(env, {
  SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', ComSpec: join(systemDir, 'cmd.exe'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD', NoDefaultCurrentDirectoryInExePath: '1'
});
Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  npm_config_audit: 'false', npm_config_fund: 'false', npm_config_offline: 'true' });
const options = { env, encoding: 'utf8', timeout: 120000, maxBuffer: 2 ** 20, windowsHide: true };
export function git(cwd, ...args) {
  const p = spawnSync(windows ? join(gitDir, 'git.exe') : '/usr/bin/git', ['-c', 'core.autocrlf=false', ...args], { ...options, cwd });
  if (p.status !== 0) throw Error(redact(p.error || p.stderr));
  return p.stdout;
}
export function trust(job, allowed) {
  if (!/^[a-f0-9]{40}$/.test(job.commit) || !allowed.some(a => a.path === job.path && a.commit === job.commit)) {
    throw Error('Untrusted repository or revision');
  }
  if (realpathSync(job.path) !== job.path) throw Error('Use canonical absolute repository path');
}
export function checkout(job, dir) {
  if (!existsSync(dir)) {
    git(job.path, 'clone', '--local', '--no-hardlinks', '--no-checkout', '--', job.path, dir);
    git(dir, 'checkout', '--detach', job.commit);
  }
  if (git(dir, 'rev-parse', 'HEAD').trim() !== job.commit) throw Error('Checkout mismatch');
  return dir;
}
export function inspect(root) {
  const packages = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error('Symlinks unsupported');
      if (['.git', 'node_modules'].includes(entry.name)) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name === 'package.json') {
        const manifest = json(file);
        const path = relative(root, dirname(file)).replaceAll('\\', '/') || '.';
        if (!/^[\w./-]+$/.test(path) || path.startsWith('-')) throw Error('Unsupported package path');
        packages.push({ path, scripts: Object.keys(manifest.scripts ?? {}), locked: existsSync(join(dir, 'package-lock.json')) });
      }
    }
  }
  walk(root);
  return { packages, readme: read(join(root, 'README.md')) };
}
export function command(cwd, action) {
  const args = { install: ['ci', '--ignore-scripts'], build: ['run', 'build'], test: ['test'] }[action];
  if (!Array.isArray(args)) throw Error('Unsupported operation');
  if (action === 'install') {
    const lock = read(join(cwd, 'package-lock.json'));
    if (/@omega(?:\/|%2f)/i.test(lock + read(join(cwd, 'package.json'))) || existsSync(join(cwd, 'npm-shrinkwrap.json'))) throw Error('Forbidden dependency or unsupported lock');
  }
  if (!existsSync(join(cwd, 'package.json'))) {
    for (let parent = dirname(cwd); ; parent = dirname(parent)) {
      if (existsSync(join(parent, 'package.json')) || existsSync(join(parent, 'node_modules'))) throw Error('Unsafe npm ancestor');
      if (dirname(parent) === parent) break;
    }
  }
  const start = now();
  // Invoke npm through Node directly, without shell or working-directory lookup.
  const npm = windows ? join(nodeDir, 'node_modules/npm/bin/npm-cli.js') : join(nodeDir, 'npm');
  const p = spawnSync(process.execPath, [npm, ...args], { ...options, cwd });
  return { cwd, command: `npm ${args.join(' ')}`, start, end: now(), code: p.status,
    signal: p.signal, error: p.error ? redact(p.error.message) : null,
    stdout: redact(p.stdout ?? ''), stderr: redact(p.stderr ?? '') };
}
