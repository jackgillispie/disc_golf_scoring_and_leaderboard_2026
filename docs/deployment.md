# Environments and deployment

## Environments

All IDs live in [`apps_script/environments.json`](../apps_script/environments.json).

| Environment | Scoring app (Netlify) | Backend project | Leaderboard project | Spreadsheet |
|---|---|---|---|---|
| **staging** | https://disc-golf-placeholder-staging.netlify.app *(temporary, see below)* | Disc 2026 Backend (staging) | Disc 2026 Leaderboard (staging) | Disc 2026 Staging |
| **production** | https://disc-golf-placeholder-prod.netlify.app *(temporary, see below)* | Disc 2026 Archive | Disc 2026 Leaderboard | *not set yet* (comes with the next event, phase 4) |

> **Temporary Netlify account (since 2026-12-10).** The original account ran out of credits on 2026-11-30 (see [`failure-modes.md` → Netlify credits](failure-modes.md#netlify-credits)), so both sites were recreated in a second Netlify account:
>
> | Environment | Current (temporary) site | Original site (old account) |
> |---|---|---|
> | staging | https://disc-golf-placeholder-staging.netlify.app | https://lknitpdiscgolfstaging.netlify.app |
> | production | https://disc-golf-placeholder-prod.netlify.app | https://lknitpdiscgolf.netlify.app |
>
> What changed for the switch: `netlify` site IDs and URLs in `environments.json`, the environment `url:`s in the workflow, the `NETLIFY_AUTH_TOKEN` secret (a token from the new account) in both GitHub environments, `APP_BASE_URL` on both backend projects, and the production host in the smoke tests. Group URLs and QR codes must be **regenerated** after changing `APP_BASE_URL`, because links made earlier point at the original sites.
>
> The original sites were loading again on 2026-12-11. They serve their last page from before the switch, which submits to the same backend, so old links work. To switch back, revert the switch commit, put back the old account's token and the old `APP_BASE_URL` values, and regenerate the links and QR codes.

> **Private-site trap (open as of 2026-12-11: both temporary sites are still private).** The sites in the second account were set to **private**, so anyone not signed in to that Netlify account gets a Netlify login page (HTTP **401**, "Login Redirect") instead of the scoring app. Nothing warns you: the deploy passes, and the page looks normal in a browser that's signed in to Netlify. On the Free plan only the team owner can see a private project.
>
> - **Fix, per site:** in Netlify, **Project configuration → General → Visitor access → Project visibility → Public**, at least for production deploys (CI publishes both sites, staging included, as production deploys). See [project visibility](https://docs.netlify.com/manage/security/secure-access-to-sites/project-visibility/).
> - **Check:** open the site in a **private window**, or run `curl -s -o /dev/null -w "%{http_code}" <site URL>`. It must be `200`, not `401`.
> - **Before handing out links or QR codes:** do this check on the production site. Until it's public, no player can open it.
> - Check it whenever a site is created or moved to another account.

> The `.clasp.json` in each `apps_script/<project>/` folder points at **staging**. A plain `clasp push` from a project folder therefore can never touch production. Production is only deployed through the scripts or workflow below.

## How code reaches Google and Netlify

```
PR merged to main
  └─ GitHub Actions "Deploy"
       ├─ checks      lint + unit tests
       ├─ staging     both Apps Script projects, then the staging Netlify site (automatic)
       └─ production  both Apps Script projects, then the production Netlify site (waits for your approval)
```

Neither Netlify site is connected to Git. Only this workflow publishes them, so nothing reaches the live site without your approval.

The same scripts work by hand (they need `clasp login` / `netlify login`):

```sh
node scripts/deploy-apps-script.js staging                 # both projects
node scripts/deploy-apps-script.js staging --project backend
node scripts/deploy-netlify.js staging                     # build + publish the scoring app
node scripts/deploy-apps-script.js production              # only if you really mean it
```

`deploy-apps-script.js` copies each project folder to a temp dir, writes a `.clasp.json` for the target environment and runs `clasp push`. If the environment's project has a `deploymentId` in `environments.json`, it also creates a version and updates that web-app deployment, so the URL doesn't change. With `deploymentId: null` it only pushes code.

`deploy-netlify.js` builds the scoring app with `scripts/build-app.js`:
1. It copies `app_files_for_netlify/` to `dist/netlify-<env>/`.
2. It replaces the `__APPS_SCRIPT_URL__` placeholder in the proxy function (`netlify/functions/score.js`) with that environment's backend web-app URL, `https://script.google.com/macros/s/<backend deploymentId>/exec`.
3. It copies the `PROXY_SECRET` environment variable, if set, to the site's environment variables through the Netlify API (so it needs `NETLIFY_AUTH_TOKEN`, even locally). The value is never put on a command line or printed. The log shows only its fingerprint, the first 8 hex characters of its SHA-256.
4. It publishes the page and the function to the environment's site (`netlify.siteId`).

If the environment has no backend `deploymentId` yet, the Netlify deploy is **skipped**. That way the live site is never replaced by a page with no backend.

The deploy is also **skipped when the built site is already live**: each production deploy costs 15 of the free plan's 300 monthly Netlify credits, and at 0 every site is paused. The build's hash goes into the deploy message (`content:<hash>`) and is compared with the live deploy's. Set `NETLIFY_FORCE_DEPLOY=1` to deploy anyway. Dot-files and dot-folders in `app/` (e.g. `netlify dev`'s `.netlify/` database) are never copied. See [`failure-modes.md` → Netlify credits](failure-modes.md#netlify-credits).

To try the app locally against staging, run `node scripts/build-app.js staging`, then `cd dist/netlify-staging && netlify dev`.

**`netlify link` isn't needed for deploys.** `deploy-netlify.js` always passes `--site <siteId>` from `environments.json`, so it uses whichever account you're logged into with `netlify login` (or `NETLIFY_AUTH_TOKEN`), and that account must own the site. A link only matters for ad-hoc CLI commands like `netlify status`, `netlify open` or `netlify env:list`. If you want one, run `netlify link --id <siteId>` in `app_files_for_netlify/`. It writes the git-ignored `app_files_for_netlify/.netlify/state.json`, and `netlify unlink` there removes it. Don't link inside `dist/`, which is rebuilt on every deploy.

## One-time setup

### 1. Script Properties (all four projects)

Both projects find their spreadsheet through `getEventSpreadsheet()` (`apps_script/*/environment.js`). In each project open **Project Settings → Script Properties** and add:

| Project | `SPREADSHEET_ID` | `ENVIRONMENT` | `APP_BASE_URL` |
|---|---|---|---|
| Disc 2026 Backend (staging) | staging sheet ID (in `environments.json`) | `staging` | `disc-golf-placeholder-staging.netlify.app` (temporary; originally `lknitpdiscgolfstaging.netlify.app`) |
| Disc 2026 Leaderboard (staging) | staging sheet ID | `staging` | not needed |
| Disc 2026 Archive | production sheet ID (when it exists) | `production` | `disc-golf-placeholder-prod.netlify.app` (temporary; originally `lknitpdiscgolf.netlify.app`) |
| Disc 2026 Leaderboard | production sheet ID (when it exists) | `production` | not needed |

A sheet ID is the long string in its URL: `docs.google.com/spreadsheets/d/<ID>/edit`.

`APP_BASE_URL` is the address of the player scoring app (Netlify). The backend's **TD Tools → Generate player links**, **Create QR codes** and **Re-issue a player link** build each player's link from it. `https://` and a trailing `/` are optional. There is no default: if it isn't set, those tools stop with an error instead of handing out production links from staging. The smoke tests check that it's set, and in staging that it isn't the production site.

**Signed player links (Phase 3)** need four more properties on each **backend** project (not the leaderboard):

| Property | Value | Notes |
|---|---|---|
| `TOKEN_KEY` | created by running **`setUpTokenKey`** once in the project's editor | The secret that signs player links. Different per environment, so a staging link can't score in production. Never copy it anywhere else. `setUpTokenKey` never overwrites an existing key: a new key invalidates every printed link. |
| `EVENT_ID` | a short ID, lowercase letters, digits and `-`, up to 16 characters (e.g. `bb26`) | Links carry it; a link for another event is refused. |
| `EVENT_DATE` | the event day, `YYYY-MM-DD` (e.g. `2026-05-16`) | Links expire at the end of the next day (event time zone). Needed by Generate player links, Create QR codes and the smoke tests. |
| `LEGACY_TOKENS` | leave unset, or `off` | Unset (or anything but `off`): the old team-name links (`?g=…`) still work. Set `off` once the new per-player links are handed out. |

Until `TOKEN_KEY` and `EVENT_ID` are set, signed links answer "error" and the app keeps retrying; old team-name links are unaffected. Revoked links are listed in the hidden **Revoked** sheet (group, slot, lowest valid issue), written by **TD Tools → Re-issue a player link**; changes take effect within a minute.

**Changing `EVENT_ID`, `EVENT_DATE` or `TOKEN_KEY` changes every link**, so every QR sheet must be reprinted: set them before printing. Re-running Generate or Create QR codes with nothing changed gives the same links, and re-issuing a player changes only that player's link.

### 2. Deploy account for GitHub Actions

CI logs in to clasp as a **dedicated Google account**, not a personal one. If the secret ever leaks, the damage stays limited to these projects.

1. Create a Google account for deployments (e.g. a "disc golf deploy bot").
2. Signed in as that account, turn on the Apps Script API: https://script.google.com/home/usersettings
3. Share the **four standalone Apps Script projects** and each environment's **spreadsheet** with it as **Editor**. (The sheet's bound TD Tools script comes with the spreadsheet's sharing.) Pushing code needs edit access to the projects, and there's no narrower role. The spreadsheets need sharing because the live web apps **run as the deploy account** (see "Web app deployments").
4. On your machine, log clasp in as the bot, copy its credentials, then switch back:
   ```sh
   clasp logout
   clasp login            # sign in as the deploy account
   clasp list             # should list the shared projects
   cat ~/.clasprc.json    # copy the whole JSON (PowerShell: Get-Content $HOME\.clasprc.json -Raw | Set-Clipboard)
   clasp logout
   clasp login            # sign back in as yourself
   ```
5. In GitHub go to **Settings → Environments** and create two environments:
   - `staging`: add secret **`CLASPRC_JSON`** = the copied JSON.
   - `production`: add the same **`CLASPRC_JSON`** secret. Under **Deployment protection rules**, tick **Required reviewers** and add yourself. Production deploys then wait for your approval.

### 3. Netlify token for GitHub Actions

Both sites must be in a team that one Netlify user can reach.

1. In Netlify, open your avatar → **User settings → Applications → Personal access tokens → New access token**. Give it a clear description and an expiry (e.g. 1 year, with a calendar reminder), and copy it.
2. In GitHub, add it as the secret **`NETLIFY_AUTH_TOKEN`** in **both** the `staging` and `production` environments.

The token can reach every site of that Netlify user, so keep only event sites there. If it leaks, delete it in Netlify and add a new one.

Until `CLASPRC_JSON` or `NETLIFY_AUTH_TOKEN` is set, that part of the deploy is skipped with a warning instead of failing.

### 4. Netlify proxy secret

The app posts scores to its own site at `/api/score`. The proxy function there drops junk, adds a shared secret and forwards to the backend. With `REQUIRE_PROXY` on, the backend refuses every submission without that secret, so knowing the backend URL is no longer enough to submit.

**Per environment** (use a different secret for staging and production):

1. Create a secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Letters and digits only, at least 32.
2. In GitHub, add it as the secret **`PROXY_SECRET`** in that environment (next to `NETLIFY_AUTH_TOKEN`).
3. On that environment's **backend** project, add the same value as the Script Property **`PROXY_SECRET`**.
4. Run the **Deploy** workflow (Actions → Deploy → Run workflow). Functions only see a new value after a deploy, so a changed secret is never skipped as "unchanged". It costs 15 credits per site.
5. Submit a test score through the site and check it reaches the sheet.
6. Set the Script Property **`REQUIRE_PROXY`** = `on`. It applies at once, without a deploy. Submit another score to check, and delete both test rows.

| `REQUIRE_PROXY` | Submissions without the right secret |
|---|---|
| unset, or anything but `on` | accepted (the default, so merging the proxy changes nothing by itself) |
| `on` | refused with `"error"` and **not** logged in Review. Phones keep the score and retry, so a wrong secret never loses one |

**Before turning it on in production:** the original `lknitpdiscgolf` site still serves the old page, which posts straight to the backend. Its scores are refused from then on. So first make sure the current production site is **public**, and that players have links to it.

**If scores stop arriving** after turning it on, set `REQUIRE_PROXY` to `off`: waiting phones get through on their next retry. Then compare the two copies of the secret by fingerprint, without opening either: the Deploy log prints `PROXY_SECRET fingerprint <8 hex>` for the site, and running `showProxySecretFingerprint` in the backend's Apps Script editor prints the same line for its Script Property (`runSmokeTests` prints it too, in staging). If they differ, set both to the same value and re-run Deploy.

**Never print the secret itself** in scripts or logs, not even masked. Print `fingerprint()` from `deploy-netlify.js` (or `secretFingerprint()` in the backend) instead.

### 5. Authorise and run the smoke tests (staging)

1. Open **Disc 2026 Backend (staging)** in the Apps Script editor.
2. Select `runSmokeTests` and click **Run**. The first run asks for permissions (Sheets, script properties); approve them.
3. The execution log lists `PASS`/`FAIL` per check. The run fails if any check fails. Test rows are deleted afterwards.

Run the smoke tests after each staging deploy that changes backend behaviour, until they are automated.

## Where each URL lives

The scoring app (Netlify) and the Apps Script backend each need the other's address.

| Link | Set in | Staging | Production |
|---|---|---|---|
| Backend → scoring app (group links, QR codes) | Script Property `APP_BASE_URL` on the backend project | `disc-golf-placeholder-staging.netlify.app` (temporary) | `disc-golf-placeholder-prod.netlify.app` (temporary) |
| Scoring app → backend (score submissions, through the proxy at `/api/score`) | backend `deploymentId` in `environments.json`, filled into the proxy function at deploy time | staging backend deployment | none yet: with no production deployment, the production site isn't redeployed |
| Leaderboard page | leaderboard `deploymentId` in `environments.json` (`…/macros/s/<id>/exec`) | staging leaderboard deployment | none yet |

The page only knows `/api/score`. The proxy holds the backend address on the server, and the browser never sees it. The address is still in this public repo and its history: `REQUIRE_PROXY` is what protects the backend, not a hidden URL.

## TD Tools menu (bound sheet script)

The **TD Tools** menu (Initialize sheets, Generate player links, Create QR codes, Re-issue a player link, Recalculate leaderboard, Correct a score) lives in `apps_script/sheet_menu/`: a tiny script **bound** to each event spreadsheet. A standalone project can't add a menu to a sheet or show its dialogs, so the bound script does that and forwards every item to the backend, which it uses as the Apps Script library **`Backend`**.

- **Same spreadsheet as the web app:** the backend code runs as a library, so it reads the **backend's** Script Properties (`SPREADSHEET_ID` etc.). The bound script needs no properties of its own.
- **Always current:** the library is in *development mode*, so it runs the backend's latest pushed code (what CI deploys). The trade-off: **everyone who uses the menu needs Editor on that environment's backend project.**
- **Per environment:** the committed `appsscript.json` points `Backend` at the staging backend. `deploy-apps-script.js` repoints it at the target environment's backend, and pushes it after the backend (`sheet_menu` comes after `backend` in `environments.json`). A project with `scriptId: null` is skipped.
- **First use:** each TD gets a one-time Google permissions prompt the first time they click a menu item.
- **Correct a score** never edits **Raw Scores**. It appends a row to the **Corrections** sheet (time, group, hole, new score, previous score) and rebuilds the leaderboard. For each group + hole, the first submission to reach the server counts unless there's a correction, and then the latest correction wins. To undo a correction, correct the score back. Don't edit or delete rows in Raw Scores or Corrections by hand: they are the audit trail.
- **Review sheet:** the server **rejects** a submission whose token, group, hole or score is invalid: a score must be a whole number from 1 to 12, the most the app allows. Nothing goes into Raw Scores, the row is logged in **Review** with the problem and the raw payload, and the app tells the player that hole wasn't accepted. A bad player or tournament name never costs a score: it's stored blank and noted in Review as *accepted, fields cleared*. Par, distance and vs par are taken from the course, not from the phone. Check Review during the event. Until Phase 3, the backend URL is public, so junk posts can land there too; each payload is capped at 1,000 characters.
- **Resubmissions sheet:** lists every group + hole that was submitted again with a **different** score (identical resends, e.g. retries after a network drop, aren't listed). It shows the first score, the later scores, the score that counts and a status. **Needs review** rows come first: the first score still counts, so decide which one is right and use **Correct a score** if it isn't the first. The row then shows **corrected**. The sheet is rebuilt with the leaderboard (the `rebuildSteps` trigger, Recalculate leaderboard, or a correction), so don't edit it by hand.
- **Finding a sheet's bound script ID:** in the sheet, **Extensions → Apps Script → Project Settings → Script ID**. Opening Extensions → Apps Script on a sheet without one creates it.

## Web app deployments

Both manifests use `"access": "ANYONE_ANONYMOUS"`, because players and spectators aren't signed in to Google. After phase 3, only the proxy needs access. Both also use `"executeAs": "USER_DEPLOYING"`.

**Which account the web app runs as.** "User deploying" means whoever last updated the deployment. After the first CI deploy, that's the **deploy account**, and the deploy account then reads and writes the spreadsheet. Two things follow:

- The deploy account needs **Editor on that environment's spreadsheet**.
- The deploy account must **approve the project's permissions once**. Until it does, anonymous visitors get a Google **"Access Denied"** page (*"You need access"*), even though nothing is wrong with the code. The same page appears when anyone deploys a project they haven't approved. If a web app suddenly shows "Access Denied" after a deploy, check this first.

To approve permissions as the deploy account, open a private window and sign in **only** as the deploy account. Go to https://script.google.com/home → **Shared with me** and open the project. Pick a function (backend: `doGet`; leaderboard: `getLeaderboardData`) and click **Run**. Then click **Review permissions**, pick the deploy account, and choose **Advanced → Go to … (unsafe)** → **Allow**. ("Unsafe" only means Google hasn't verified the app; it's this repo's code.) One approval covers the whole project until its permissions change.

> **Wrong-account trap.** When several Google accounts are signed in to one browser, the Apps Script editor can **Run** (and create triggers) as the browser's *default* account, even when the page header shows the one you picked. The approval then goes to the wrong account: nothing errors, but the web app still shows "Access Denied". This happened during the production go-live: the backend worked after approval, the leaderboard didn't, because its approval ran as the owner. Use a private window signed in **only** to the intended account. To check, reload the web app's `/exec` URL in a signed-out window; it should load, not show "You need access".

Staging and production both have deployments for both projects, and the deploy account has approved all four.

## Production go-live checklist

Production went live on 2026-11-27 by following these steps. They stay here for a fresh environment or a rebuild. Without a backend `deploymentId`, a production deploy only pushes Apps Script code, and the Netlify step skips with *"production has no backend deploymentId"*. To bring production live (before an event):

**1. Production spreadsheet** (comes with the event, phase 4)
1. Create the event spreadsheet.
2. Share it with the deploy account as **Editor**.

**2. Script Properties** on **Disc 2026 Archive** and **Disc 2026 Leaderboard**

| Property | Disc 2026 Archive | Disc 2026 Leaderboard |
|---|---|---|
| `SPREADSHEET_ID` | the new sheet's ID | the new sheet's ID |
| `ENVIRONMENT` | `production` | `production` |
| `APP_BASE_URL` | the production site's host: `disc-golf-placeholder-prod.netlify.app` while on the temporary account | not needed |

**3. TD Tools menu**
1. In the production sheet, open **Extensions → Apps Script**. This creates the sheet's bound script. Copy its **Script ID** from **Project Settings**.
2. Put it in `environments.json` as `production.projects.sheet_menu.scriptId` (same PR as step 6).
3. Give every TD who will use the menu **Editor** on **Disc 2026 Archive** (see "TD Tools menu" above).

After the approved deploy, reload the sheet: **TD Tools** appears in the menu bar.

**4. Approve permissions**
1. As **yourself (the owner)**, approve both projects: open each one, Run `doGet` / `getLeaderboardData`, and Allow. The first deployment is yours, so this keeps it working until CI takes over.
2. As the **deploy account**, approve both projects in the same way (see "Which account the web app runs as" above). Use a private window signed in only as the deploy account: see the **wrong-account trap** there.

**5. Create the two web-app deployments** (once, as the owner)

The latest code must already be in production, which a normal approved deploy does. Then, for each project, in an empty temp folder:
```sh
# .clasp.json: {"scriptId": "<production scriptId from environments.json>", "rootDir": ""}
clasp create-version "production initial web app"
clasp create-deployment -V <version number printed above> -d "production web app"
```
Each command prints a deployment ID starting with `AKfy…`. Alternatively, in the editor use **Deploy → New deployment → Web app**, with "Execute as: Me" and "Who has access: Anyone".

**6. Record the IDs**

In `apps_script/environments.json`, set `production.projects.backend.deploymentId`, `production.projects.leaderboard.deploymentId` and `production.projects.sheet_menu.scriptId` (step 3). Open a PR and merge it.

**7. Approve the production deploy**

The merge starts the "Deploy" workflow. When production asks for approval, approve it. It then:
- pushes the TD Tools script to the production sheet.
- updates both production web apps to the latest code. From now on they run as the deploy account, which step 3 prepared.
- builds the scoring app with the production backend URL and publishes it to the production site (https://lknitpdiscgolf.netlify.app at go-live). This is the first time the production site is deployed by the workflow.

**8. Check it works**
- `https://script.google.com/macros/s/<backend deploymentId>/exec` returns `{"status":"alive",…}`.
- `https://script.google.com/macros/s/<leaderboard deploymentId>/exec` shows the leaderboard, not "Access Denied".
- The production site (currently https://disc-golf-placeholder-prod.netlify.app) loads in a private window, and its page source contains no `script.google.com` address.
- Submit one test score through `https://disc-golf-placeholder-prod.netlify.app/?g=<a group token>`, check it reaches the production sheet, then delete that row. (`runSmokeTests` only runs in staging.)

**9. Keep the leaderboard up to date**

`doPost` only appends to Raw Scores. The Leaderboard and Hole Summary sheets, which the leaderboard page reads, are rebuilt by `rebuildSteps()`. In **Disc 2026 Archive**, open **Triggers** (clock icon) → **Add Trigger**: function `rebuildSteps`, event source **Time-driven**, e.g. every minute **during the event only**: a free Gmail account gets 90 minutes of trigger runtime a day, which a per-minute rebuild can use up (see [`failure-modes.md`](failure-modes.md#quotas)). Switch it to every 5–10 minutes, or delete it, afterwards. The trigger runs as whoever creates it, so that account needs Editor on the sheet and must have approved the project's permissions. Create it in a private window signed in only as that account (see the **wrong-account trap** above), and check the trigger list shows the account you expect. Staging needs the same trigger if you want its leaderboard to update on its own.

**10. Hand out links**

In the production sheet, run **TD Tools → Generate player links** and **TD Tools → Create QR codes**. They make two signed links per group (144 for 72 groups): the **Player Links** tab lists them, and the **QR Codes** tab is the print sheet (each group's two codes side by side, labelled e.g. `3B · Player 1`). They use `APP_BASE_URL`, so every link points at the production site (currently https://disc-golf-placeholder-prod.netlify.app). Run them again whenever `APP_BASE_URL` changes, e.g. when switching Netlify accounts: links made earlier keep the old address.

- **Lost phone, or a link shared where it shouldn't be:** **TD Tools → Re-issue a player link**, then enter the group and player. Their old link stops working within a minute. The new link is shown and both tabs are updated (its label says `issue 2`, so it's easy to tell from the old print).
- **QR images come from quickchart.io.** Each player link is sent to that service to draw its code, as the old team-name links were. Until the links expire (the day after the event), anyone who can read that service's logs could use them. Re-issue any link you think leaked.
- **The old team-name QR codes keep working** until `LEGACY_TOKENS` is set to `off`. Do that once every group has its new codes, before the event.

