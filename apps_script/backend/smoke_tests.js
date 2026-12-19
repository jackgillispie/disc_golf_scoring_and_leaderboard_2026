// ============================================================
// SMOKE TESTS — run against the real Apps Script services.
//
// Staging only: refuses to run unless Script Property ENVIRONMENT=staging.
// Run from the staging backend project's editor: select `runSmokeTests`,
// click Run, then read the execution log. Test rows are tagged with a
// unique Tournament marker and removed afterwards.
//
// Pure logic is covered by Jest (tests/unit); these checks cover what
// Jest can't: real Sheets I/O, doPost/doGet wiring and permissions.
// ============================================================

// Staging only: logs a signed player link (group 1A, player 1, valid until
// tomorrow) to try the app's ?t= links before the TD link generator exists.
// Scores sent with it land in the staging sheet as group 1A: delete them after.
function logStagingTestLink(group, slot) {
  if (getEnvironmentName() !== 'staging') throw new Error('Test links are only made in staging.');
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('TOKEN_KEY'), eventId = props.getProperty('EVENT_ID');
  if (!key || !eventId) throw new Error('Set up staging first: run setUpTokenKey, and set Script Property EVENT_ID.');
  const expires = Utilities.formatDate(new Date(Date.now() + 24 * 3600 * 1000), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const token = signToken({ event: eventId, group: group || '1A', slot: slot || 1, issue: 1, expires }, key);
  const link = 'https://' + getAppBaseUrl() + '/?t=' + token;
  console.log(link);
  return link;
}

function runSmokeTests() {
  if (getEnvironmentName() !== 'staging') {
    throw new Error('Smoke tests only run in staging (set Script Property ENVIRONMENT=staging).');
  }

  const ss = getEventSpreadsheet();
  ensureSheets(ss);
  const raw = ss.getSheetByName(SHEET_SCORES);
  const marker = 'SMOKE ' + Date.now(); // allowed by the Tournament allow-list
  const results = [];

  const check = (name, fn) => {
    try {
      fn();
      results.push('PASS  ' + name);
    } catch (err) {
      results.push('FAIL  ' + name + ': ' + err.message);
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  // Sends the secret like the Netlify proxy does, so this works with
  // REQUIRE_PROXY on or off.
  const proxySecret = (PropertiesService.getScriptProperties().getProperty('PROXY_SECRET') || '').trim() || undefined;
  showProxySecretFingerprint(); // should match the Netlify Deploy log
  const post = (payload) => JSON.parse(
    doPost({ postData: { contents: JSON.stringify(Object.assign({ ProxySecret: proxySecret }, payload)) } }).getContent()
  );
  const markerRows = () => raw.getDataRange().getValues().slice(1).filter(r => r[1] === marker);
  const review = ss.getSheetByName(SHEET_REVIEW);
  const reviewRows = () => review.getDataRange().getValues().slice(1).filter(r => String(r[5]).indexOf(marker) !== -1);
  const submission = (overrides) => Object.assign({
    Tournament: marker, Group: '99Z', Token: VALID_TOKENS[1], Players: 'Smoke Test',
    Hole: 1, Par: 3, Dist: 276, Score: 3, VsPar: 0, Timestamp: new Date().toISOString(),
  }, overrides);

  try {
    check('doGet health check responds', () => {
      const res = JSON.parse(doGet().getContent());
      assert(res.status === 'alive', 'status was ' + res.status);
    });

    check('APP_BASE_URL is set and is not the production site', () => {
      const url = getAppBaseUrl(); // throws if unset
      assert(url !== 'disc-golf-placeholder-prod.netlify.app',
        'staging group links / QR codes would point at the production site');
    });

    check('player links: 144 signed links for this event that the backend accepts', () => {
      const settings = playerLinkSettings(ss); // throws if TOKEN_KEY, EVENT_ID or EVENT_DATE is missing
      const links = buildPlayerLinks(settings);
      assert(links.length === 144, links.length + ' links');
      const bad = links.filter(p => {
        const token = p.link.split('?t=')[1];
        // today far in the past: checks signature, event and revocation, not expiry
        const res = verifyToken(token, { key: settings.key, eventId: settings.eventId, today: '0000-00-00', revoked: settings.revoked });
        return !res.claims || res.claims.group !== p.group || res.claims.slot !== p.slot;
      });
      assert(!bad.length, 'refused: ' + bad.map(playerLabel).join(', '));
      assert(links.every(p => p.link.indexOf('https://' + getAppBaseUrl() + '/?t=v1.') === 0), 'links point elsewhere');
    });
    check('ensureSheets creates all sheets', () => {
      [SHEET_SCORES, SHEET_LEADERBOARD, SHEET_HOLES, SHEET_CORRECTIONS, SHEET_REVIEW].forEach(name =>
        assert(ss.getSheetByName(name), 'missing sheet ' + name));
    });

    check('record sheets have a warning-only protection, and the score layout check passes', () => {
      protectRecordSheets(ss);
      [SHEET_SCORES, SHEET_CORRECTIONS, SHEET_REVIEW].forEach(name => {
        const p = ss.getSheetByName(name).getProtections(SpreadsheetApp.ProtectionType.SHEET);
        assert(p.length && p[0].isWarningOnly(), name + ' has no warning-only protection');
      });
      readScoreSheets(ss); // throws if Raw Scores / Corrections columns moved
    });

    check('doPost with a valid token appends one row', () => {
      const res = post(submission({}));
      assert(res.status === 'ok', 'response: ' + JSON.stringify(res));
      assert(markerRows().length === 1, 'expected 1 row, found ' + markerRows().length);
    });

    check('a submission with a wrong proxy secret is refused when REQUIRE_PROXY is on', () => {
      if (PropertiesService.getScriptProperties().getProperty('REQUIRE_PROXY') !== 'on') return;
      const before = markerRows().length;
      const res = post(submission({ Hole: 7, ProxySecret: 'wrong' }));
      assert(res.status === 'error', 'response: ' + JSON.stringify(res));
      assert(markerRows().length === before, 'a row was written');
    });

    check('doPost with an invalid token is rejected and writes nothing', () => {
      const before = markerRows().length;
      const res = post(submission({ Token: 'Not A Team' }));
      assert(res.status === 'rejected', 'response: ' + JSON.stringify(res));
      assert(markerRows().length === before, 'a row was written');
      assert(reviewRows().some(r => r[1] === 'rejected' && String(r[4]).indexOf('Token') === 0),
        'no "rejected" row for the bad token in Review');
    });

    check('doPost rejects an out-of-range score, writes nothing to Raw Scores and logs it', () => {
      const before = markerRows().length;
      const res = post(submission({ Hole: 3, Score: 0 }));
      assert(res.status === 'rejected', 'response: ' + JSON.stringify(res));
      assert(markerRows().length === before, 'a row was written');
      assert(reviewRows().some(r => r[1] === 'rejected' && String(r[4]).indexOf('Score') === 0),
        'no "rejected" row for the bad score in Review');
    });

    check('doPost stores a script-injection Players value as blank', () => {
      post(submission({ Hole: 2, Players: '<img src=x onerror=alert(1)>' }));
      const row = markerRows().find(r => Number(r[4]) === 2);
      assert(row, 'row for hole 2 not found');
      assert(row[3] === '', 'Players stored as ' + JSON.stringify(row[3]));
      assert(reviewRows().some(r => r[1] === 'accepted, fields cleared'), 'cleared Players not noted in Review');
    });

    check('rebuildLeaderboard lists the smoke-test group', () => {
      rebuildLeaderboard(ss);
      const groups = ss.getSheetByName(SHEET_LEADERBOARD).getDataRange().getValues().slice(1).map(r => r[1]);
      assert(groups.includes('99Z'), 'group 99Z not on leaderboard');
    });

    const resubmission = () => ss.getSheetByName(SHEET_RESUBMISSIONS).getDataRange().getValues()
      .slice(1).find(r => r[0] === '99Z' && Number(r[1]) === 1);

    check('a hole resubmitted with a different score is flagged; the first score still counts', () => {
      post(submission({ Hole: 1, Score: 4 })); // hole 1 was first submitted as 3
      rebuildResubmissions(ss);
      const r = resubmission();
      assert(r, '99Z hole 1 not in ' + SHEET_RESUBMISSIONS);
      assert(Number(r[2]) === 3 && Number(r[4]) === 3 && r[5] === 'needs review',
        'row was ' + JSON.stringify(r));
    });

    check('applyCorrection appends a correction, leaves Raw Scores alone, and the leaderboard uses it', () => {
      const corrections = ss.getSheetByName(SHEET_CORRECTIONS);
      const before = corrections.getLastRow();
      const result = applyCorrection(ss, '99Z', 1, 5); // hole 1 was submitted as 3
      assert(!result.error, result.error);
      assert(corrections.getLastRow() === before + 1, 'no Corrections row appended');
      assert(Number(markerRows().find(r => Number(r[4]) === 1)[7]) === 3, 'Raw Scores was edited');
      const lb = ss.getSheetByName(SHEET_LEADERBOARD).getDataRange().getValues().slice(1).find(r => r[1] === '99Z');
      assert(lb && Number(lb[3]) === 8, 'leaderboard total for 99Z: ' + (lb && lb[3]) + ', expected 8 (5 + 3)');
    });

    check('the correction marks the resubmission "corrected" with the corrected score', () => {
      const r = resubmission(); // applyCorrection rebuilt the sheet
      assert(r && r[5] === 'corrected' && Number(r[4]) === 5, 'row was ' + JSON.stringify(r));
    });
    check('a signed player link is recorded with its group and player; a forged one is rejected', () => {
      const props = PropertiesService.getScriptProperties();
      const key = props.getProperty('TOKEN_KEY'), eventId = props.getProperty('EVENT_ID');
      assert(key && eventId, 'set up staging first: run setUpTokenKey, and set Script Property EVENT_ID');
      const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
      const token = signToken({ event: eventId, group: '99Z', slot: 1, issue: 1, expires: today }, key);
      const res = post(submission({ Hole: 5, Group: '1A', Token: token }));
      assert(res.status === 'ok', 'response: ' + JSON.stringify(res));
      const row = markerRows().find(r => Number(r[4]) === 5);
      assert(row && row[2] === '99Z' && Number(row[10]) === 1 && row[9] === 'v1 99Z player 1 issue 1',
        'row was ' + JSON.stringify(row));
      const forged = token.slice(0, -1) + (token.slice(-1) === 'A' ? 'B' : 'A');
      assert(post(submission({ Hole: 6, Token: forged })).status === 'rejected', 'forged token was accepted');
    });
  } finally {
    // Remove test rows (bottom-up so indexes stay valid) and rebuild.
    const values = raw.getDataRange().getValues();
    for (let i = values.length - 1; i >= 1; i--) {
      if (values[i][1] === marker) raw.deleteRow(i + 1);
    }
    const corrections = ss.getSheetByName(SHEET_CORRECTIONS);
    const corrValues = corrections.getDataRange().getValues();
    for (let i = corrValues.length - 1; i >= 1; i--) {
      if (corrValues[i][1] === '99Z') corrections.deleteRow(i + 1);
    }
    const reviewValues = review.getDataRange().getValues();
    for (let i = reviewValues.length - 1; i >= 1; i--) {
      if (String(reviewValues[i][5]).indexOf(marker) !== -1) review.deleteRow(i + 1);
    }
    rebuildLeaderboard(ss);
    rebuildHoleSummary(ss);
    rebuildResubmissions(ss);
  }

  console.log(results.join('\n'));
  const failed = results.filter(r => r.startsWith('FAIL'));
  if (failed.length) {
    throw new Error(failed.length + ' smoke test(s) failed:\n' + failed.join('\n'));
  }
  return results;
}
