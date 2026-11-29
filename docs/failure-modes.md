# Failure modes

Every failure mode from [`recommendations.md`](../recommendations.md) §C, with its **defined behaviour**, its status and where it's tested. Keep this table current when the behaviour changes.

Status: **Handled** (behaviour defined and tested) · **Partial** (defined, with a known gap) · **Planned** (gap assigned to a later phase in [`PLAN.md`](../PLAN.md)) · **Ops** (handled by a procedure, not code).

Tests: `unit` = `tests/unit/`, `smoke` = `runSmokeTests` in the staging backend (`apps_script/backend/smoke_tests.js`).

## Network / client

| # | Failure | Defined behaviour | Status | Tested |
|---|---|---|---|---|
| 1 | Offline at submit time | The hole is saved on the phone as *pending* and the player moves on. Pending holes are retried on the next submission, on page load, when the phone comes back **online**, and every 30–40 s. | Handled | unit (`failure-modes.test.js`, static checks of the app) |
| 2 | Response lost, so the app resends | The resend adds a second, identical row to Raw Scores. The first submission counts, Hole Summary counts each group + hole once, and **Resubmissions** ignores identical scores, so nothing changes. An idempotency key isn't needed while this rule holds. | Handled | unit (`effectiveRows`, `findResubmissions`) |
| 3 | Burst traffic | Retries use exponential backoff with jitter (0.5–1.5×). Each phone's retry timer has its own random offset. A server error answers `"error"`, so the app retries later. `tests/stress_test_disc.py` exercises bursts. | Handled | unit (static), `do-post.test.js` |
| 4 | App closed or reloaded with unsent scores | State (scores, pending holes) lives in `localStorage`. Pending holes are sent on the next load. | Handled | manual |
| 5 | `localStorage` unavailable, full or corrupt | Storage goes through `store`, which falls back to memory. Scoring still works, and the player is told to keep the page open until every hole is sent. A corrupt saved state is discarded instead of crashing the app. Clearing site data deliberately loses only **unsent** holes; sent ones are on the server. | Handled | unit (static) |
| 6 | Device lost or swapped mid-round | Another phone can open the same group link and keep scoring. Earlier holes show as unsent there. Re-sending one with the same score is harmless, and a different score is flagged in Resubmissions. The new phone can't load the group's earlier scores. | Partial: restoring from the server is planned (Phase 3/6: token re-issue, "give users past data") | unit (Resubmissions) |
| 7 | Wrong QR scanned, or URL changes mid-round | If the link's token differs from the saved round, the app warns and keeps scoring under the saved group. Switching means clearing site data. | Partial: per-player tokens (Phase 3) | manual |
| 8 | Back button loses the URL params | Scoring continues from the saved state, which holds the token. | Partial: app UX, with Phase 3 links | manual |
| 9 | Device clock wrong | The server orders by its own receipt time (Raw Scores column A) and doesn't store the phone's timestamp, so a wrong clock has no effect. | Handled | unit (`buildScoreRow`) |
| 10 | Logo / image CDN unreachable | Logos are plain images. A failed load leaves a blank space and doesn't affect scoring. | Partial: offline logo caching is planned (offline-first constraint; Phase 7 sponsor work) | manual |

## Data

| # | Failure | Defined behaviour | Status | Tested |
|---|---|---|---|---|
| 11 | Duplicate submission for a hole (same or different device) | The first to reach the server counts. A different later score is listed in **Resubmissions** as *needs review* until a TD corrects it (then *corrected*). | Handled | unit, smoke |
| 12 | Out-of-range values (hole, score, par) | Hole must be on the course and score 1–12 (the app's limit), or the submission is **rejected** and logged in **Review**. Par and distance come from the course, never the phone. | Handled | unit (`do-post.test.js`), smoke |
| 13 | A field fails validation | Scoring fields (token, group, hole, score) **reject** the submission, and the app tells the player. Cosmetic fields (players, tournament) are stored blank and noted in Review as *accepted, fields cleared*. | Handled | unit, smoke |
| 14 | Player or team names changed mid-round | Each row keeps the names it was sent with. The leaderboard shows the names from the group's most recent **new** hole. | Partial: per-player identity (Phase 3) | unit (`aggregateLeaderboard`) |
| 15 | App and backend token lists drift apart | Unit tests fail if any token the app, group URLs or QR codes hand out isn't accepted by the backend, or if a token maps to a different group. | Handled | unit (`backend.test.js`, token lists) |

## Server / ops

| # | Failure | Defined behaviour | Status | Tested |
|---|---|---|---|---|
| 16 | Apps Script quota exhausted | See [Quotas](#quotas) below. The most likely limit is **trigger runtime**: a free Gmail account gets 90 min/day, and a rebuild every minute can exceed it. When a quota runs out, `doPost` answers `"error"` and phones retry. Scores aren't lost while phones keep retrying. | Ops | — |
| 17 | Concurrent writes, or a rebuild while scores arrive | `appendRow` is atomic, so scores never interleave. The per-minute rebuild, Recalculate leaderboard and Correct a score share one script lock. A busy trigger run **skips** (the next minute catches up), while a TD's action waits up to 30 s and then asks them to try again. A rebuild reads a snapshot, so a score that arrives mid-rebuild appears on the next one. | Handled | unit (`withScriptLock`), smoke |
| 18 | Sheet renamed, columns moved, or Raw Scores edited by hand | Raw Scores, Corrections and Review have **warning-only protection**: a hand edit shows a warning, but TDs can still proceed and scripts are never blocked. If the first columns of Raw Scores or Corrections no longer match the expected headers, rebuilds and corrections **stop with an error** naming the column, instead of publishing a wrong leaderboard. Scores keep being saved. Extra columns to the right are fine. A **renamed** sheet is recreated empty on the next score, so the old data drops off the leaderboard: rename it back and merge the rows. | Handled (renaming: Ops) | unit (`failure-modes.test.js`), smoke |
| 19 | A bad deployment | See [Rollback](#rollback) below. | Ops | — |
| 20 | Netlify free-tier limits | Today Netlify serves one static page, and no functions run. Revisit when the Phase 3 proxy moves all traffic through Netlify functions. | Planned (Phase 3) | — |
| 21 | Venue internet outage (leaderboard display) | The leaderboard page needs internet. Phones keep scoring offline and sync later (#1). Bring a backup hotspot for the display. | Ops | — |

## Quotas

Apps Script limits are per Google account and change from time to time. Check the [current quotas](https://developers.google.com/apps-script/guides/services/quotas) before an event. The ones that matter here:

- **Trigger total runtime: 90 min/day on a free Gmail account** (6 h on Google Workspace). The `rebuildSteps` trigger runs as whoever created it. Every minute means 1,440 runs a day, so at 4 s per run that's about 96 minutes, over the limit. Use **every minute only on event days**, and switch it to every 5–10 minutes, or delete it, afterwards. Once exhausted, the trigger fails with *"Service using too much computer time for one day"*, and the leaderboard stops updating until the quota resets (24 h after the first run). Scores are still saved, because `doPost` isn't a trigger.
- **One execution: 6 min.** A rebuild of a few hundred rows takes seconds.
- **Simultaneous executions** are limited per account. A burst beyond that gets `"error"` and phones retry with jitter (#3).

## Rollback

- **Apps Script web app:** in the project, **Deploy → Manage deployments → ✏️ Edit → Version**, pick the previous version, then **Deploy**. Or `clasp redeploy <deploymentId> -V <previous version>` from a folder whose `.clasp.json` points at that project. The URL doesn't change. The next CI deploy rolls forward again, so revert the commit on `main` as well.
- **Bound TD Tools script and library:** the sheet script uses the backend in development mode (latest pushed code), so roll back by reverting on `main` and redeploying.
- **Netlify:** in the site's **Deploys** list, open the previous deploy and choose **Publish deploy**.
