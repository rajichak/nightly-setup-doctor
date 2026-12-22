# Nightly Setup Doctor

A Windows-first WeMakeDevs Night Shift Hackathon project. The Diagnostician reproduces a documented `npm test` failure. The Verifier applies a README-only diff in a second clean clone of the same commit and checks the corrected setup. Output is local evidence for a human reviewer, never a push, PR, merge or publish.

## Quick start (PowerShell)

Use Node 24+ (tested with Node 26), Git for Windows and npm. Run from this directory. `npm.cmd` avoids PowerShell's npm.ps1 execution policy. No elevated terminal or symlinks required.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run demo
npm.cmd test
```

Open the printed `runs/demo-.../morning.html` in a browser. The demo creates a standalone Git repo from `samples/broken-onboarding`, with only `app/package.json`. It uses **explicit deterministic rules, not AI**, for package selection and approval checks. It executes real npm processes and uses the same Omega workflow, memory handoff and recovery code. No model, API key or external repo is needed. Only run a reviewed copy of the bundled sample.

The supported onboarding pattern is a fenced, standalone `npm test` from a repository root with no manifest. The selected subdirectory needs a committed npm lockfile and a test script. The patch inserts `cd`, `npm ci --ignore-scripts` and, if present, `npm run build` before `npm test`. Other layouts are blocked, not guessed. Target npm operations run offline; dependencies must already be cached. Symlinks and alternate shrinkwrap locks are unsupported. Keep the OS temporary directory outside other npm projects.

## Two model-backed agents

```powershell
Copy-Item .env.example .env
Copy-Item config/queue.example.json config/queue.local.json
Copy-Item config/trust.example.json config/trust.local.json
```

Start your own local OpenAI-compatible Chat Completions service and set `MODEL_URL`, `MODEL_NAME` and optionally `MODEL_KEY` in `.env`. The default points at IPv4 loopback. Only literal `127.0.0.1` and `[::1]` count as local. Use a genuinely local model, not a forwarding proxy. External endpoints are denied unless you explicitly set `APPROVED_MODEL_URL` to the exact same normalized HTTPS URL. Leave it blank for local-only work. Redirects are forbidden. Remote approval permits sending README excerpts, paths, package/script metadata and command output. Never put credentials in URLs. Omega telemetry and FI tracing are disabled in the CLI.

For a sample-only model run, use the `sample` directory beside the demo report:

```powershell
$repo = (Resolve-Path (Read-Host 'Path to the demo sample directory')).Path
$sha = git -C $repo rev-parse HEAD
$repo
$sha
```

Enter the canonical path (escape backslashes in JSON) and full SHA as a `path`/`commit` object in the queue array. Independently review the exact revision, including scripts, dependencies and npm configuration, before adding the same entry to the trust array. Empty trust denies everything. The worker never executes free-form model or README commands. Separate checkouts protect the source tree, **not your computer**. npm scripts still run as your OS account. Use a low-privilege isolated machine without sensitive files or network access for additional protection. Never queue untrusted code.

```powershell
npm.cmd start                     # one pass; stable runs/manual identity
npm.cmd run nightly               # eight-hour window, recheck queue every minute
node src/cli.mjs once review-2    # explicit new run after manual review
```

The model-backed path uses `@future-agi/omega-sdk` runAgent for each role. The Diagnostician selects a package and explains the evidence. Code validates the selection and renders a bounded diff. The Verifier independently reviews the corrected instructions and receipts; it can veto, never override command failure. Model unavailability blocks review; there is no silent demo fallback.

## Due times and a short rehearsal

Each `config/queue.local.json` entry may include `notBefore`, for example `"2030-01-01T12:03:00.000Z"`. Use UTC (`Z` or `+00:00`) with seconds and optional fractional seconds. Omit it to run immediately. Invalid dates are blocked. A worker skips future entries before deduplication: any due entry for the same canonical path and commit can run. The timestamp is neither an approval nor part of the cache key. Nightly checks again on the next pass, not at an exact guaranteed second.

For a rehearsal, use **two distinct, independently reviewed synthetic Git repositories** (such as two standalone copies of the bundled sample). Review each HEAD and its scripts, then manually put only the approved canonical `path` and full `commit` pairs in `config/trust.local.json`. Start your local model. Back up your existing queue; do not mix production jobs into this rehearsal.

In PowerShell, generate queue text only. Compare both SHAs against your review and paste the array into `config/queue.local.json` as UTF-8 before the second time arrives. This does not modify trust.

```powershell
$base = [DateTime]::UtcNow
$entries = foreach ($i in 0,1) {
  $repo = (Resolve-Path (Read-Host "Reviewed synthetic repo $i")).Path
  $sha = git -C $repo rev-parse HEAD
  if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve HEAD' }
  [ordered]@{path=$repo; commit=$sha; notBefore=$base.AddMinutes(3*$i).ToString('o')}
}
ConvertTo-Json -InputObject $entries
```

Use the same new window for all three single passes. Run the first promptly; if necessary wait for the second due time. No overnight supervisor is started.

```powershell
$window = 'rehearsal-' + $base.ToString('yyyyMMdd-HHmmss')
node src/cli.mjs once $window
while ([DateTime]::UtcNow -lt $base.AddMinutes(3)) { Start-Sleep -Seconds 1 }
node src/cli.mjs once $window
node src/cli.mjs once $window
Get-Content "runs/$window/shift.jsonl"
```

Expect one fresh job on the first pass, one cached and one fresh on the second, then two cached results. Check actual `status` values, including blocked or rejected outcomes. Restore your previous queue afterward. Each `at` is actual UTC, not the scheduled time. The log pairs `pass-start`/`pass-end` and `job-start`/`job-end` (fresh or resumed); `cached-result` is a lookup, not another execution. Nightly also records `shift-start`/`shift-end`. A killed process may leave an unmatched start; no end time is invented.

## Local dashboard

Run `npm.cmd run dashboard` and open http://localhost:4173. History reads local `runs/` journals (including labeled test fixtures); select a window and job to inspect its receipts. **Start Night Shift** starts the existing eight-hour `nightly` supervisor, not a demo. Review the local queue, trust list and model configuration above first. Don't start another supervisor separately. Keep the terminal open; closing the browser does not stop the shift. Use Ctrl+C in the terminal to stop. Live agent activity tracks dashboard-launched workers; other unfinished journals are not presumed active. Command output appears when each receipt is written. Approval remains manual.

## Durability and operations

Inspired by [Omega cookbook 39](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/39-crash-safe-workflow/index.mjs) and [cookbook 41](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/41-nightly-scheduled-agent/index.mjs). The three direct npm dependencies are pinned to `@future-agi` 1.4.2. Do not install `@omega` packages.

- `src/workflow.mjs`: Omega Core `AgentWorkflowRunner` executes diagnose → handoff → verify. Each checkpoint is persisted to SQLite and passed to `resume` after interruption. Omega Memory records are stored with their IDs and restored through `importPortableState`, avoiding Windows symlink locks.
- `src/schedule.mjs` and `src/cli.mjs`: local SQLite windows and a supervised worker implement the due/drain pattern. A run is keyed by window, canonical path and commit. Duplicate entries share one result. An exclusive worker lock serializes a window. The parent relaunches a failed worker at the next tick. Restarting the supervisor during the window reuses its deadline. For unattended reboot recovery configure Windows Task Scheduler yourself: launch `node.exe` with arguments `src/cli.mjs nightly`, set **Start in** to this directory, trigger nightly, restart on failure, and keep the machine awake. No task is registered by this project.
- `runs/<window>/<job>/`: `state.sqlite`, `events.jsonl` and proposed `README.diff`. Completed commands are replayed from receipts, not re-executed. An interrupted operation without a durable result is held for inspection, never presumed successful. A blocked or rejected job is terminal within its window. Preserve the state and temp checkouts during recovery. After the window ends, resume an old window explicitly with `node src/cli.mjs once <window>`; a new window is a new audit.
- `morning.html` compares recorded results and shows recovery history and pending approvals. Rebuild with `node src/cli.mjs report runs/manual`. No approval action, target edit or publication is automatic. Treat logs, diffs and SQLite as sensitive even with best-effort redaction. `.env`, local configs, coverage, scanner state and runs are ignored by Git. Do not commit runtime artifacts.

## Verification and SonarQube

`npm.cmd test` exercises real sample checkouts, process interruption after handoff, failed tests, trust, privacy, scheduling and an offline stub for both model responses. `npm.cmd run coverage` also emits `coverage/lcov.info`. To soak-test, run `npm.cmd run nightly` with the trusted sample and local model, allow at least six hours, and compare actual worker times and receipts. Accelerated clock tests are not a soak test.

Install SonarScanner CLI separately and configure `SONAR_HOST_URL` and `SONAR_TOKEN` in `.env` for your authorized server. Run `npm.cmd run coverage` then `npm.cmd run sonar`. This explicitly sends Doctor source and test analysis, not queued project files, to your server. The scanner waits for the quality gate; failure or missing settings return nonzero. The next report shows the most recent project scan status and timestamp, not a per-target gate.

## AI coding tools and hackathon evidence

Tirion was the primary coding agent for the implementation. OpenAI ChatGPT/Codex assistance was used for planning guidance, troubleshooting, review, and submission preparation.

The [redacted endurance log](runs/night-shift-endurance-redacted.jsonl) records the actual Dec 21–22, 2026 eight-hour window (UTC 13:24:01.134 to 21:24:01.145): 445 completed passes, one fresh verified job, and 444 cache lookups. After an earlier gap of about 5m 42s, the regular checks span 6h 00m 31.872s (15:23:28.817 to 21:24:00.689 UTC). Cached results are not new agent executions. Only the absolute local project directory prefix in the path fields is redacted; timestamps and events are unchanged. All other runtime artifacts and original raw logs remain private and ignored by Git.

The [SonarQube Cloud report](https://sonarcloud.io/dashboard?id=rajichak_nightly-setup-doctor) shows the passing project quality gate. On Dec 17, the actual forced-stop rehearsal resumed after the diagnose and handoff checkpoints and verified the proposed README correction in 15.004 seconds from resumption. No changes were published by the workflow.
