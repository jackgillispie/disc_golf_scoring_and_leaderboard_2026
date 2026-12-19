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
| 22 | Netlify proxy can't reach the backend (timeout after 20 s, Google HTML page), or the proxy secret is wrong | The app gets `"error"`, keeps the hole *pending* and retries. If the backend had saved a timed-out score, the resend is an identical row (#2). Turning `REQUIRE_PROXY` off lets waiting phones through if the secret is the problem (see [`deployment.md`](deployment.md#4-netlify-proxy-secret)). | Handled | unit (`score-proxy.test.js`, `do-post.test.js`) |

## Data

| # | Failure | Defined behaviour | Status | Tested |
|---|---|---|---|---|
| 11 | Duplicate submission for a hole (same or different device) | The first to reach the server counts. A different later score is listed in **Resubmissions** as *needs review* until a TD corrects it (then *corrected*). | Handled | unit, smoke |
| 12 | Out-of-range values (hole, score, par) | Hole must be on the course and score 1–12 (the app's limit), or the submission is **rejected** and logged in **Review**. Par and distance come from the course, never the phone. | Handled | unit (`do-post.test.js`), smoke |
| 13 | A field fails validation | Scoring fields (token, group, hole, score) **reject** the submission, and the app tells the player. Cosmetic fields (players, tournament) are stored blank and noted in Review as *accepted, fields cleared*. | Handled | unit, smoke |
| 14 | Player or team names changed mid-round | Each row keeps the names it was sent with. The leaderboard shows the names from the group's most recent **new** hole. | Partial: per-player identity (Phase 3) | unit (`aggregateLeaderboard`) |
| 15 | App and backend token lists drift apart | Player links and QR codes are signed by the backend itself, so there's no list to drift. Unit tests check that every generated link verifies for its group and player, and that the app's legacy team-name list is accepted by the backend until it's removed. | Handled | unit (`player-links.test.js`, `backend.test.js`) |

## Server / ops

| # | Failure | Defined behaviour | Status | Tested |
|---|---|---|---|---|
| 16 | Apps Script quota exhausted | See [Quotas](#quotas) below. The most likely limit is **trigger runtime**: a free Gmail account gets 90 min/day, and a rebuild every minute can exceed it. When a quota runs out, `doPost` answers `"error"` and phones retry. Scores aren't lost while phones keep retrying. | Ops | — |
| 17 | Concurrent writes, or a rebuild while scores arrive | `appendRow` is atomic, so scores never interleave. The per-minute rebuild, Recalculate leaderboard and Correct a score share one script lock. A busy trigger run **skips** (the next minute catches up), while a TD's action waits up to 30 s and then asks them to try again. A rebuild reads a snapshot, so a score that arrives mid-rebuild appears on the next one. | Handled | unit (`withScriptLock`), smoke |
| 18 | Sheet renamed, columns moved, or Raw Scores edited by hand | Raw Scores, Corrections and Review have **warning-only protection**: a hand edit shows a warning, but TDs can still proceed and scripts are never blocked. If the first columns of Raw Scores or Corrections no longer match the expected headers, rebuilds and corrections **stop with an error** naming the column, instead of publishing a wrong leaderboard. Scores keep being saved. Extra columns to the right are fine. A **renamed** sheet is recreated empty on the next score, so the old data drops off the leaderboard: rename it back and merge the rows. | Handled (renaming: Ops) | unit (`failure-modes.test.js`), smoke |
| 19 | A bad deployment | See [Rollback](#rollback) below. | Ops | — |
| 20 | Netlify free-tier limits | **Happened 2026-11-30:** CI's production deploys used up the month's 300 credits (see [Quotas](#quotas)). Deploys now skip when the built site is already live; at 0 credits a deploy fails at **Deploy Netlify app** and the sites may be paused until the billing cycle resets. Phase 3's proxy adds function compute: estimate in the Phase 3 design. | Handled (CI skip); Ops (credit budget) | unit (`deploy-netlify.test.js`) |
| 21 | Venue internet outage (leaderboard display) | The leaderboard page needs internet. Phones keep scoring offline and sync later (#1). Bring a backup hotspot for the display. | Ops | — |

## Quotas

Apps Script limits are per Google account and change from time to time. Check the [current quotas](https://developers.google.com/apps-script/guides/services/quotas) before an event. The ones that matter here:

- **Trigger total runtime: 90 min/day on a free Gmail account** (6 h on Google Workspace). The `rebuildSteps` trigger runs as whoever created it. Every minute means 1,440 runs a day, so at 4 s per run that's about 96 minutes, over the limit. Use **every minute only on event days**, and switch it to every 5–10 minutes, or delete it, afterwards. Once exhausted, the trigger fails with *"Service using too much computer time for one day"*, and the leaderboard stops updating until the quota resets (24 h after the first run). Scores are still saved, because `doPost` isn't a trigger.
- **One execution: 6 min.** A rebuild of a few hundred rows takes seconds.
- **Simultaneous executions** are limited per account. A burst beyond that gets `"error"` and phones retry with jitter (#3).

### Netlify credits

The Netlify account is on the **Free** plan: **300 credits a month**, and **every production deploy costs 15** ([how credits work](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/how-credits-work/)). Both of our sites deploy with `--prod`, so a merge that deploys both costs **30 credits**. When the balance reaches 0, **every site on the account is paused** (production included, "Site not available") and every deploy fails, until the next billing cycle starts; sites then resume on their own ([resume paused projects](https://docs.netlify.com/manage/accounts-and-billing/billing/resume-paused-projects/)). The Free plan can't buy more credits: the only way out early is a paid plan.

**What happened (2026-11-30):** the workflow deployed both sites on every merge, including merges that only changed Apps Script or docs, because the page is rebuilt whenever `apps_script/` or `scripts/` changes. 20 production deploys between 24 and 30 November (14 staging, 6 production) × 15 = 300 credits. The production deploy for PR #25 then failed with `JSONHTTPError: Forbidden`.

**Since then:**

- `deploy-netlify.js` hashes the built site and records the hash in the deploy message (`content:<hash>`). If the live deploy already has that hash, the deploy is **skipped** ("unchanged … saving 15 Netlify credits"). Only merges that change the page, `netlify.toml` or (Phase 3) the functions cost credits. `NETLIFY_FORCE_DEPLOY=1` deploys anyway.
- Failed deploys and rollbacks to an earlier deploy cost nothing; deploy previews and branch deploys cost 0, but our sites don't use them.

**Budget, roughly:** each merge that changes the app = 30 credits; an event's traffic and (after Phase 3) proxy compute = about 50. Before an event, check the credit balance on the team's usage/billing page in the Netlify dashboard (or the billing emails) and avoid app merges in the last week if the balance is under about 100. Batch app changes into fewer merges where possible.

**If it happens again:** merging still deploys Apps Script, but **Deploy Netlify app** fails, and the run shows red. The sites keep their last page while they're up. Wait for the cycle to reset, then re-run the failed job (or merge again).

**Workaround in use (since 2026-12-10):** both sites were recreated in a second Netlify account, at https://disc-golf-placeholder-staging.netlify.app and https://disc-golf-placeholder-prod.netlify.app. See [`deployment.md` → Environments](deployment.md#environments) for what changed and how to switch back. The skip above applies there too, so the new account's first deploy costs 30 credits and later unchanged deploys cost nothing.

## Rollback

- **Apps Script web app:** in the project, **Deploy → Manage deployments → ✏️ Edit → Version**, pick the previous version, then **Deploy**. Or `clasp redeploy <deploymentId> -V <previous version>` from a folder whose `.clasp.json` points at that project. The URL doesn't change. The next CI deploy rolls forward again, so revert the commit on `main` as well.
- **Bound TD Tools script and library:** the sheet script uses the backend in development mode (latest pushed code), so roll back by reverting on `main` and redeploying.
- **Netlify:** in the site's **Deploys** list, open the previous deploy and choose **Publish deploy**.
