# Morning report · Nightly Setup Doctor

> **Verified · pending human approval**
>
> Generated **2026-12-21T21:24:00.688Z UTC** (Dec 22, 2026, 2:54 AM IST) · 1 job · Model workflow

This is a Markdown rendering of the actual agent-generated overnight HTML report. The personal home-directory prefixes have been redacted; the original timestamps, outputs, commit and verdict are retained. The original HTML remains private.

## Summary

- **Reviewed sample commit:** `7db1a5154b1ce352f4d5d324cc848d1afdc3d5ee`
- **Sample:** `[user-home]\nightly-setup-doctor\runs\demo-2026-12-17T04-10-59.870Z\sample`
- **Diagnosis:** No root package.json; test script lives in app.
- **Original command:** `npm test` failed (exit 4294963238, ENOENT).
- **Correction:** change into `app`, install pinned dependencies, build and test. All three corrected commands exited 0.
- **Approval:** human review required; no changes published.

## 01 / Original failure

````text
npm test · exit 4294963238
[user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\original
2026-12-21T13:24:42.485Z → 2026-12-21T13:24:45.051Z
npm error code ENOENT
npm error syscall open
npm error path [user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\original\package.json
npm error errno -4058
npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '[user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\original\package.json'
npm error enoent This is related to npm not being able to find a file.
npm error enoent
npm error A complete log of this run can be found in: [user-home]\AppData\Local\npm-cache\_logs\2026-12-21T13_24_44_880Z-debug-0.log
````

## 02 / Corrected evidence

### Install

````text
npm ci --ignore-scripts · exit 0
[user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\corrected\app
2026-12-21T13:25:41.686Z → 2026-12-21T13:25:54.275Z
up to date in 8s
````

### Build

````text
npm run build · exit 0
[user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\corrected\app
2026-12-21T13:25:54.309Z → 2026-12-21T13:25:56.293Z
> tiny-calculator@1.0.0 build
> node --check add.cjs
````

### Test

````text
npm test · exit 0
[user-home]\AppData\Local\Temp\nightly-doctor-HsETdl\corrected\app
2026-12-21T13:25:56.312Z → 2026-12-21T13:25:59.763Z
> tiny-calculator@1.0.0 test
> node --test
✔ adds signed integers (2.4174ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 216.9126
````

## Recovery history

Recovery history · 0. The overnight run did not need to resume this job. A separate Dec 17 forced-stop test demonstrated recovery after handoff.

## Pending approvals

Human review required. No changes published.

### Proposed README diff

````diff
diff --git a/README.md b/README.md
index 40700bf..50d1382 100644
--- a/README.md
+++ b/README.md
@@ -3,5 +3,8 @@
From the repository root, run:
```powershell
+cd app
+npm ci --ignore-scripts
+npm run build
npm test
```
````

## SonarQube status at report generation

2026-12-17T14:38:05.386Z · Not run: configure SONAR_HOST_URL and SONAR_TOKEN

**Later submission evidence (not part of the original report):** the Dec 22 project scan passed the quality gate. See [SonarQube Cloud](https://sonarcloud.io/dashboard?id=rajichak_nightly-setup-doctor), the [timestamped overnight run log](night-shift-endurance-redacted.jsonl), and the [demo video](https://youtu.be/QqpksBqPdM4).
