import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
if (existsSync('.env')) process.loadEnvFile('.env');
mkdirSync('runs', { recursive: true });
let status = 'Not run: configure SONAR_HOST_URL and SONAR_TOKEN';
if (process.env.SONAR_HOST_URL && process.env.SONAR_TOKEN) {
  const win = process.platform === 'win32';
  const result = spawnSync(win ? process.env.ComSpec : 'sonar-scanner', win ? ['/d','/c','sonar-scanner.bat'] : [], { stdio: 'inherit', timeout: 600000 });
  status = result.status === 0 ? 'Quality gate passed' : `Scanner or gate failed (exit ${result.status ?? 'unknown'})`;
  process.exitCode = result.status ?? 1;
} else process.exitCode = 1;
const line = `${new Date().toISOString()} · ${status}`;
writeFileSync('runs/sonar.txt', line);
console.log(line);
