// ============================================================
// Brackett's Bluff — Live Tournament Scoring Backend
// Google Apps Script — deploy as Web App
//
// SETUP:
// 1. script.google.com → New Project → paste this file
// 2. Deploy → New Deployment → Web App
//    Execute as: Me | Who has access: Anyone
// 3. Copy deployment URL → paste into bracketts_bluff_scorer.html
//
//5.4 Pulling out rebuildLeaderboard and rebuildHoleSummary
// to improve speed on POST
// POST should recieve data and write it to file only
// ============================================================

const SHEET_SCORES      = 'Raw Scores';
const SHEET_LEADERBOARD = 'Leaderboard';
const SHEET_HOLES       = 'Hole Summary';
const SHEET_GROUPS      = 'Group Tokens';
const SHEET_CORRECTIONS = 'Corrections';
const SHEET_REVIEW      = 'Review';
const SHEET_RESUBMISSIONS = 'Resubmissions';

// Column layouts the code reads by position. Extra columns to the RIGHT
// are fine; anything else stops the rebuilds (see checkHeaders).
const SCORE_HEADERS = ['Timestamp','Tournament','Group','Players','Hole','Par','Dist (ft)','Score','vs Par','Token','Player'];
const CORRECTION_HEADERS = ['Timestamp','Group','Hole','Score','Previous Score'];

// Brackett's Bluff layout (hole number, distance in ft, par).
// Moves to per-event config in phase 4.
const COURSE_HOLES = [
  {n:1,dist:276,par:3},{n:2,dist:181,par:3},{n:3,dist:383,par:4},
  {n:4,dist:252,par:3},{n:5,dist:268,par:3},{n:6,dist:246,par:3},
  {n:7,dist:298,par:3},{n:8,dist:357,par:3},{n:9,dist:333,par:3},
  {n:10,dist:274,par:3},{n:11,dist:125,par:3},{n:12,dist:223,par:3},
  {n:13,dist:208,par:3},{n:14,dist:202,par:3},{n:15,dist:239,par:3},
  {n:16,dist:279,par:3},{n:17,dist:181,par:3},{n:18,dist:242,par:3}
];

// 5.16 testing if no spaces works on DuckDuckGo
// Valid tokens — must match GROUP_TOKENS in the HTML file
const VALID_TOKENS = ['Aceless-Briars', 'Anhyzer-Anvils', 'Ankle-Biters-Anonymous', 'Bark-Biters', 'Basket-Boggarts', 'Basket-Breakers', 'Basket-Bearers', 'Basket-Hanging-Hoodlums', 'Birdie-Bandits', 'Bonsai-Brigade', 'Bramble-Boys', 'Caddy-Cap-Crusaders', 'Chain-Bangers', 'Chain-Bang-Chums', 'Cobblestone-Kings', 'Compact-Commandos', 'Dahlia-Drivers', 'Double-Grip-Dwarves', 'Fairway-Faeries', 'Fairway-Felons', 'Fiends-of-Fairway', 'Foxglove-Flickers', 'Fun-Sized-Force', 'Garden-Gate-Gliders', 'Gnomish-Gentry', 'Granite-Gliders', 'Grass-Top-Gliders', 'Gravel-Pit-Putters', 'Grip-Lock-Goblins', 'Ground-Level-Grifters', 'Half-Pint-Phantoms', 'High-Speed-Hobgoblins', 'Inch-High-Imps', 'Knee-High-Knockouts', 'Knee-High-Knucklers', 'Leaf-Litter-Legion', 'Little-League-Legends', 'Loft-Shot-Lads', 'Low-Profile-Pros', 'Micro-Stature-Marauders', 'Miniature-Mountain-Men', 'Mithril-Midrangers', 'Mossy-Midrangers', 'Mound-Bound-Marauders', 'Mycelium-Marauders', 'Noggin-Gnomes', 'Overstable-Ogres', 'Pebble-Pushers', 'Petite-Power-Players', 'Petunia-Putters', 'Picket-Fence-Putters', 'Pint-Sized-Putters', 'Pipe-Puffers', 'Pocket-Sized-Putters', 'Porch-Sitters', 'Putter-Prowlers', 'Putter-Pocket-Pranksters', 'Rose-Thorn-Rollers', 'Scramble-Scoundrels', 'Shadow-Shortened-Scoundrels', 'Shank-Shifters', 'Shin-Height-Shufflers', 'Short-Range-Sharpshooters', 'Slightly-Small-Saboteurs', 'Small-Batch-Boys', 'Speckled-Spores', 'Spore-Sprouts', 'Stump-Hitters', 'Tee-Box-Terrors', 'Teeny-Tiny-Titans', 'The-Ace-Runners', 'The-Chains-Chasers', 'The-Grass-Stain-Gang', 'The-Low-Down-Dirty-Dogs', 'The-Minuscule-Misfits', 'The-Plastic-Heavyweights', 'The-Roller-Rebels', 'The-Thicket-Throwers', 'Tomahawk-Trolls', 'Trellis-Tossers', 'Turbo-Putt-Trolls', 'Turnover-Trowels', 'Verticality-Challenged', 'Wee-Folk-Warriors', 'Wheelbarrow-Wingers', 'Windy-Wizards', ];

// ============================================================
// ENTRY POINT — POST from scorecard app
// ============================================================
// Responses: {status:"ok"} recorded; {status:"rejected", errors} will
// never be accepted as sent (logged to the Review sheet, the app stops
// retrying); {status:"error"} something went wrong here, retry later.
function doPost(e) {
  const body = e && e.postData ? e.postData.contents : '';
  let data = null;
  try {
    data = JSON.parse(body);
  } catch {
    // data stays null: refused below
  }

  // Before anything is logged: a flood of direct calls must not fill Review.
  // "error", not "rejected", so a phone never drops a score because of a
  // wrong secret or an old copy of the page; it retries.
  const refused = takeProxySecret(data);
  if (refused) return respond({ status: 'error', message: refused });

  if (!data || typeof data !== 'object') {
    return rejectSubmission(body, [{ field: 'body', message: 'is not a JSON object' }]);
  }

  // Who is scoring: a signed player link (v1.…), whose group overrides any
  // group in the body, or during the changeover an old team-name link.
  let player = '';
  if (isSignedToken(data.Token)) {
    let check;
    try {
      check = checkSignedToken(data.Token, getEventSpreadsheet());
    } catch (err) {
      return respond({ status: 'error', message: err.toString() });
    }
    // Server not set up (no TOKEN_KEY): not the phone's fault, so it retries.
    if (check.config) return respond({ status: 'error', message: check.error });
    if (check.error) return rejectSubmission(data, [{ field: 'Token', message: 'rejected: ' + check.error }], check.error);
    data = Object.assign({}, data, { Group: check.claims.group });
    player = check.claims.slot;
  } else if (!legacyTokensAllowed() || !isValidToken(data.Token)) {
    return rejectSubmission(data, [{ field: 'Token', message: 'is not a valid group token' }], 'Invalid group token');
  }

  const result = validateSubmission(data, COURSE_HOLES);
  if (result.errors.length) return rejectSubmission(data, result.errors);
  result.clean.Player = player;
  result.clean.Token = describeToken(data.Token);

  try {
    const ss = getEventSpreadsheet();
    ensureSheets(ss);
    writeScore(ss, result.clean);
    // The leaderboard is rebuilt by the time-driven rebuildSteps trigger.
  } catch (err) {
    // Not the phone's fault (e.g. Sheets unavailable): the app retries.
    return respond({ status: 'error', message: err.toString() });
  }

  if (result.cleared.length) {
    try {
      logReview(getEventSpreadsheet(), 'accepted, fields cleared', data,
        result.cleared.map(f => ({ field: f, message: 'was not allowed and was stored blank' })));
    } catch (err) {
      // The score is saved; an "error" here would make the app resend it.
      console.error('Could not log cleared fields: ' + err);
    }
  }
  return respond({ status: 'ok', message: `Score for hole ${result.clean.Hole} recorded` });
}

// Log a rejected submission (best effort) and tell the app not to retry.
function rejectSubmission(data, errors, message) {
  try {
    logReview(getEventSpreadsheet(), 'rejected', data, errors);
  } catch (err) {
    console.error('Could not log rejected submission: ' + err);
  }
  return respond({
    status: 'rejected',
    message: message || 'Submission rejected: ' + describeProblems(errors),
    errors: errors,
  });
}

function logReview(ss, outcome, data, problems) {
  ensureSheets(ss);
  ss.getSheetByName(SHEET_REVIEW).appendRow(buildReviewRow(new Date().toISOString(), outcome, data, problems));
}

function doGet() {
  return respond({ status: 'alive', time: new Date().toISOString() });
}

// ============================================================
// PURE HELPERS — no Apps Script services; unit-tested with Jest
// (see tests/unit). Keep Sheets/Content calls out of these.
// ============================================================

// True when the token is present and on the allow-list.
function isValidToken(token) {
  return Boolean(token) && VALID_TOKENS.includes(token);
}

// The app sends Players as "<name 1> & <name 2>" (name 2 may be empty).
// Letters in any language (incl. accents), digits, spaces, apostrophes,
// hyphens and periods, joined by "&". It must START with a letter or digit,
// which keeps out spreadsheet formulas (= + - @) and markup (<). Each name
// is checked by the same rule in the app (NAME_PATTERN in index.html).
const PLAYERS_PATTERN = /^[\p{L}\p{M}0-9][\p{L}\p{M}0-9 &'’.-]{0,99}$/u;

// Allow-list each submitted field (mitigates leaderboard XSS and
// formula injection in Sheets). Invalid fields become null.
// Token is passed through: it is checked by isValidToken() first.
function sanitizeSubmission(data) {
  return {
    "Tournament": /^[A-Za-z0-9 ]+$/.test(data.Tournament) ? data.Tournament : null, // only A-Z 0-9 whitespace
    "Group": /^[0-9]+[A-Z]$/.test(data.Group) ? data.Group : null, // "1A"
    "Token": data.Token, // verified earlier, e.g. "Anhyzer Anvils"
    "Players": PLAYERS_PATTERN.test(data.Players) ? data.Players : null, // "O'Brien & José"
    "Hole": /^\d+$/.test(data.Hole) ? data.Hole : null, // 1
    "Par": /^\d+$/.test(data.Par) ? data.Par : null, // 3
    "Dist": /^\d+$/.test(data.Dist) ? data.Dist : null, // 276
    "Score": /^\d+$/.test(data.Score) ? data.Score : null, // 3
    "VsPar": /^[0-9-]+$/.test(data.VsPar) ? data.VsPar : null, // 0
    "Timestamp": !isNaN(Date.parse(data.Timestamp)) ? data.Timestamp : null // "2026-05-14T20:37:52.641Z"
  };
}

// Highest score the app lets a player enter (changeScore in index.html).
const MAX_SCORE = 12;

// The scoring fields decide what's recorded, so a bad value REJECTS the
// whole submission (errors: [{field, message}]). Par, Dist and vs Par come
// from the course, not the phone. Cosmetic fields (Tournament, Players,
// Timestamp) never cost a score: a bad value is stored blank and listed
// in `cleared`.
function validateSubmission(data, holes) {
  const errors = [];
  const group = /^[0-9]+[A-Z]$/.test(data.Group) ? String(data.Group) : null;
  if (!group) errors.push({ field: 'Group', message: 'must look like "3B"' });

  const hole = /^\d+$/.test(data.Hole) ? holes.find(h => h.n === Number(data.Hole)) : undefined;
  if (!hole) errors.push({ field: 'Hole', message: `must be a hole on this course (1-${holes.length})` });

  const score = /^\d+$/.test(data.Score) ? Number(data.Score) : NaN;
  if (!(score >= 1 && score <= MAX_SCORE)) {
    errors.push({ field: 'Score', message: `must be a whole number from 1 to ${MAX_SCORE}` });
  }
  if (errors.length) return { errors, cleared: [], clean: null };

  const soft = sanitizeSubmission(data);
  const cleared = ['Tournament', 'Players', 'Timestamp']
    .filter(f => data[f] !== undefined && data[f] !== null && data[f] !== '' && soft[f] === null);
  return {
    errors: [],
    cleared,
    clean: {
      Tournament: soft.Tournament,
      Group: group,
      Token: data.Token,
      Players: soft.Players,
      Hole: hole.n,
      Par: hole.par,
      Dist: hole.dist,
      Score: score,
      VsPar: score - hole.par,
      Timestamp: soft.Timestamp,
    },
  };
}

function describeProblems(problems) {
  return problems.map(p => `${p.field} ${p.message}`).join('; ');
}

// A cell value Sheets won't run as a formula.
function safeCell(value) {
  const s = value === undefined || value === null ? '' : String(value);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// Review sheet row: [Received At, Outcome, Group, Hole, Problems, Payload].
// Everything from the phone is untrusted, so it goes through safeCell, and
// the payload is capped so junk posts can't bloat the sheet.
const REVIEW_PAYLOAD_MAX = 1000;
function buildReviewRow(receivedAt, outcome, data, problems) {
  const isObj = data && typeof data === 'object';
  // A valid signed token is a credential: log its description, not the token.
  let payload = isObj
    ? JSON.stringify(isSignedToken(data.Token) ? Object.assign({}, data, { Token: describeToken(data.Token) }) : data)
    : String(data === undefined || data === null ? '' : data);
  if (payload.length > REVIEW_PAYLOAD_MAX) payload = payload.slice(0, REVIEW_PAYLOAD_MAX) + '…';
  return [
    receivedAt,
    outcome,
    safeCell(isObj ? data.Group : ''),
    safeCell(isObj ? data.Hole : ''),
    safeCell(describeProblems(problems)),
    safeCell(payload),
  ];
}

// Row layout for the Raw Scores sheet (matches ensureSheets headers).
// receivedAt is when the server got it, not when the phone sent it.
function buildScoreRow(clean, receivedAt) {
  return [
    receivedAt,
    clean.Tournament,
    clean.Group,
    clean.Players,
    clean.Hole,
    clean.Par,
    clean.Dist,
    clean.Score,
    clean.VsPar,
    clean.Token,
    clean.Player === undefined ? '' : clean.Player
  ];
}

// "E" for even, "+n" over par, "-n" under par.
function formatVsPar(diff) {
  return diff === 0 ? 'E' : diff > 0 ? `+${diff}` : `${diff}`;
}

// Aggregate Raw Scores rows (header removed) into ranked groups.
// Only the FIRST row per group + hole counts (sheet order = server
// arrival order); later resubmissions are ignored.
function aggregateLeaderboard(rows) {
  const groups = {};
  rows.forEach(row => {
    // Rows from before validation may have a blank group: not a team.
    if (row[2] === '' || row[2] === null || row[2] === undefined) return;
    const group   = String(row[2]);
    const players = String(row[3]);
    const par     = Number(row[5]);
    const score   = Number(row[7]);
    const hole    = Number(row[4]);

    if (!groups[group]) {
      groups[group] = { group, players, totalScore: 0, totalPar: 0, holes: new Set() };
    }

    if (!groups[group].holes.has(hole)) {
      groups[group].holes.add(hole);
      groups[group].totalScore += score;
      groups[group].totalPar   += par;
      // Keep latest players string
      groups[group].players = players;
    }
  });

  return Object.values(groups)
    .sort((a, b) => (a.totalScore - a.totalPar) - (b.totalScore - b.totalPar))
    .map(g => ({
      group: g.group,
      players: g.players,
      totalScore: g.totalScore,
      totalPar: g.totalPar,
      diff: g.totalScore - g.totalPar,
      holesPlayed: g.holes.size
    }));
}

// Corrections row: [Timestamp, Group, Hole, Score, Previous Score]
function groupHoleKey(group, hole) {
  return String(group) + '|' + Number(hole);
}

// The score that counts for each group + hole, as Raw Scores-shaped rows:
// the FIRST submission to reach the server, with Score and vs Par taken
// from the LATEST correction for that group + hole, if any. Corrections
// are appended, never edited, so sheet order is correction order.
// Keeps first-arrival order; ignores corrections with no submission.
function effectiveRows(rows, corrections) {
  const latest = {};
  (corrections || []).forEach(c => { latest[groupHoleKey(c[1], c[2])] = Number(c[3]); });

  const seen = new Set();
  const out = [];
  rows.forEach(row => {
    const key = groupHoleKey(row[2], row[4]);
    if (seen.has(key)) return; // resubmission: first one counts
    seen.add(key);
    if (key in latest) {
      row = row.slice();
      row[7] = latest[key];                   // Score
      row[8] = latest[key] - Number(row[5]);  // vs Par
    }
    out.push(row);
  });
  return out;
}

// Group + holes that were submitted again with a DIFFERENT score, for a TD
// to review. The first submission still counts (see effectiveRows); an
// identical resend (e.g. a retry after a network drop) isn't flagged.
// Rows: [Group, Hole, First Score, Later Scores, Counted Score, Status],
// "needs review" first, then in order of first arrival. A group + hole
// with a correction is "corrected": a TD has already decided it.
function findResubmissions(rows, corrections) {
  const byKey = {};
  const order = [];
  rows.forEach(row => {
    if (row[2] === '' || row[2] === null || row[2] === undefined) return;
    const key = groupHoleKey(row[2], row[4]);
    if (!byKey[key]) {
      byKey[key] = { group: String(row[2]), hole: Number(row[4]), first: Number(row[7]), later: [] };
      order.push(key);
    } else {
      const s = Number(row[7]);
      if (s !== byKey[key].first && byKey[key].later.indexOf(s) === -1) byKey[key].later.push(s);
    }
  });

  const counted = {};
  effectiveRows(rows, corrections).forEach(r => { counted[groupHoleKey(r[2], r[4])] = Number(r[7]); });
  const corrected = new Set((corrections || []).map(c => groupHoleKey(c[1], c[2])));

  const flagged = order
    .filter(key => byKey[key].later.length)
    .map(key => {
      const e = byKey[key];
      return [e.group, e.hole, e.first, e.later.join(', '), counted[key],
        corrected.has(key) ? 'corrected' : 'needs review'];
    });
  return flagged
    .filter(r => r[5] === 'needs review')
    .concat(flagged.filter(r => r[5] === 'corrected'));
}

// Validate a TD's correction against the scores on record. Returns
// { error } or { row }, where row is the Corrections row to append.
function buildCorrection(group, hole, score, rows, corrections, at) {
  group = String(group).trim().toUpperCase();
  hole  = String(hole).trim();
  score = String(score).trim();
  if (!/^\d+$/.test(hole))  return { error: 'Hole must be a whole number.' };
  if (!/^\d+$/.test(score) || Number(score) < 1) {
    return { error: 'Score must be a whole number of at least 1.' };
  }
  const key = groupHoleKey(group, hole);
  const current = effectiveRows(rows, corrections).find(r => groupHoleKey(r[2], r[4]) === key);
  if (!current) {
    return { error: `No score found for ${group} hole ${hole}. Check the group and hole number.` };
  }
  if (Number(current[7]) === Number(score)) {
    return { error: `${group} hole ${hole} is already ${score}. Nothing changed.` };
  }
  return { row: [at, group, Number(hole), Number(score), Number(current[7])] };
}

// Per-hole statistics rows for the Hole Summary sheet. Pass
// effectiveRows() so each group + hole counts once, with corrections.
function summarizeHoles(rows, holes) {
  return holes.map(h => {
    const scores = rows
      .filter(r => Number(r[4]) === h.n)
      .map(r => Number(r[7]));

    if (scores.length === 0) {
      return [h.n, h.par, h.dist, 0, '—', '—', 0];
    }

    const avg     = scores.reduce((a, b) => a + b, 0) / scores.length;
    const best    = Math.min(...scores);
    const birdies = scores.filter(s => s <= h.par - 1).length;

    return [
      h.n, h.par, h.dist, scores.length,
      Math.round(avg * 10) / 10,
      best,
      birdies
    ];
  });
}

function respond(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
// ENSURE SHEETS EXIST
// ============================================================
function ensureSheets(ss) {
  setupSheet(ss, SHEET_SCORES, SCORE_HEADERS, '#1a2e1a', '#8bc34a');
  addMissingHeaders(ss.getSheetByName(SHEET_SCORES), SCORE_HEADERS); // e.g. Player, added in Phase 3

  setupSheet(ss, SHEET_LEADERBOARD, [
    'Place','Group','Players','Total Strokes','vs Par','Holes Played','Last Updated'
  ], '#1a2e1a', '#8bc34a');

  setupSheet(ss, SHEET_HOLES, [
    'Hole','Par','Dist (ft)','Submissions','Avg Score','Best Score','Eagles/Birdies'
  ], '#1a2e1a', '#8bc34a');

  setupSheet(ss, SHEET_GROUPS, [
    'Token','Group','URL','Status'
  ], '#1a2e1a', '#8bc34a');

  // Append-only: written by correctScore(), never edited.
  setupSheet(ss, SHEET_CORRECTIONS, CORRECTION_HEADERS, '#1a2e1a', '#8bc34a');

  // Submissions the server rejected, or accepted with fields cleared.
  setupSheet(ss, SHEET_REVIEW, [
    'Received At','Outcome','Group','Hole','Problems','Payload'
  ], '#1a2e1a', '#8bc34a');

  // Rebuilt with the leaderboard: holes resubmitted with a different score.
  setupSheet(ss, SHEET_RESUBMISSIONS, [
    'Group','Hole','First Score','Later Scores','Counted Score','Status'
  ], '#1a2e1a', '#8bc34a');
}

// Sheets made before a column was added (e.g. Player) lack its header.
// Returns {col (1-based), values} to write when the cells from the first
// blank one to the end are ALL blank; otherwise null (a changed header is
// left for headerMismatch to report).
function missingHeaders(row, expected) {
  const blank = v => v === '' || v === null || v === undefined;
  const first = expected.findIndex((_, i) => blank(row[i]));
  if (first === -1 || expected.slice(first).some((_, i) => !blank(row[first + i]))) return null;
  return { col: first + 1, values: expected.slice(first) };
}

function addMissingHeaders(sheet, expected) {
  const fix = missingHeaders(sheet.getRange(1, 1, 1, expected.length).getValues()[0], expected);
  if (fix) sheet.getRange(1, fix.col, 1, fix.values.length).setValues([fix.values]);
}

// null if a sheet's header row starts with `expected` (extra columns to the
// right are allowed; case and surrounding spaces are ignored), else a
// message saying what changed.
function headerMismatch(sheetName, actual, expected) {
  const norm = v => String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  const bad = expected.findIndex((h, i) => norm(actual[i]) !== norm(h));
  if (bad === -1) return null;
  return `The "${sheetName}" sheet's columns changed (column ${bad + 1} is ` +
    `"${actual[bad] === undefined ? '' : actual[bad]}", expected "${expected[bad]}"). ` +
    `Restore the header row: ${expected.join(' | ')}. Scores are still being saved, ` +
    'but the leaderboard is not updated until then.';
}

// Raw Scores and Corrections rows (headers removed). Throws if either
// sheet's columns were moved, so a rebuild fails loudly instead of
// publishing a wrong leaderboard.
function readScoreSheets(ss) {
  const values = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  const scoreProblem = headerMismatch(SHEET_SCORES, values[0] || [], SCORE_HEADERS);
  if (scoreProblem) throw new Error(scoreProblem);

  const corr = ss.getSheetByName(SHEET_CORRECTIONS);
  const corrValues = corr ? corr.getDataRange().getValues() : [CORRECTION_HEADERS];
  const corrProblem = headerMismatch(SHEET_CORRECTIONS, corrValues[0] || [], CORRECTION_HEADERS);
  if (corrProblem) throw new Error(corrProblem);

  return { rows: values.slice(1), corrections: corrValues.slice(1) };
}

// Hand edits to the record sheets (Raw Scores, Corrections, Review) get a
// "you're editing a protected sheet" warning. Warning only: TDs can still
// go ahead, and scripts are never blocked. Idempotent.
function protectRecordSheets(ss) {
  [SHEET_SCORES, SHEET_CORRECTIONS, SHEET_REVIEW].forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) return;
    sheet.protect()
      .setDescription('Scoring record: edit only through TD Tools (see docs/deployment.md)')
      .setWarningOnly(true);
  });
}

// Raw Scores with resubmissions dropped and corrections applied.
function readEffectiveRows(ss) {
  const { rows, corrections } = readScoreSheets(ss);
  return effectiveRows(rows, corrections);
}

function setupSheet(ss, name, headers, bgColor, fgColor) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    const range = sheet.getRange(1, 1, 1, headers.length);
    range.setValues([headers]);
    range.setBackground(bgColor).setFontColor(fgColor).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ============================================================
// WRITE SCORE — appends every submission (nothing is deleted)
// The old mockFunction() XSS payloads now live in tests/unit.
// ============================================================

// `clean` is validateSubmission()'s output. Timestamp = when it hits the server.
function writeScore(ss, clean) {
  ss.getSheetByName(SHEET_SCORES).appendRow(buildScoreRow(clean, new Date().toISOString()));
}

// ============================================================
// REBUILD LEADERBOARD
// ============================================================
//
// 5.4 appears to change players names for team ONLY when a new hole is pushed
// hole score does not seem to get updated here
// effectively changing players midway breaks intended purpose
// only if a hole submission is for a unique hole does it affect the ranking calculation
// need a way to resubmit the same hole and update the results
//
function rebuildLeaderboard(ss) {
  const lb  = ss.getSheetByName(SHEET_LEADERBOARD);
  const sorted = aggregateLeaderboard(readEffectiveRows(ss));

  // Clear old data
  if (lb.getLastRow() > 1) {
    lb.getRange(2, 1, lb.getLastRow() - 1, 7).clearContent().clearFormat();
  }

  const now = new Date().toISOString();

  sorted.forEach((g, i) => {
    const diff = g.diff;
    lb.appendRow([
      i + 1, g.group, g.players, g.totalScore, formatVsPar(diff), g.holesPlayed, i === 0 ? now : ''
    ]);

    // Color formatting
    const vsParCell = lb.getRange(i + 2, 5);

    if (i === 0) lb.getRange(i + 2, 1, 1, 7).setBackground('#fff8e1');

    if (diff < 0)      vsParCell.setFontColor('#2e7d32').setFontWeight('bold');
    else if (diff > 0) vsParCell.setFontColor('#e65100').setFontWeight('bold');
    else               vsParCell.setFontColor('#424242');
  });

  // Update timestamp in header
  lb.getRange(1, 7).setValue('Last updated: ' + now);
}

// ============================================================
// REBUILD HOLE SUMMARY
// ============================================================
function rebuildHoleSummary(ss) {
  const hs   = ss.getSheetByName(SHEET_HOLES);
  const rows = readEffectiveRows(ss);

  if (hs.getLastRow() > 1) {
    hs.getRange(2, 1, hs.getLastRow() - 1, 7).clearContent();
  }

  summarizeHoles(rows, COURSE_HOLES).forEach(row => hs.appendRow(row));
}

// ============================================================
// REBUILD RESUBMISSIONS — holes for a TD to review
// ============================================================
function rebuildResubmissions(ss) {
  ensureSheets(ss); // sheets from before this tab existed
  const sheet = ss.getSheetByName(SHEET_RESUBMISSIONS);
  const { rows, corrections } = readScoreSheets(ss);
  const flagged = findResubmissions(rows, corrections);

  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).clearContent().clearFormat();
  }
  if (flagged.length) {
    sheet.getRange(2, 1, flagged.length, 6).setValues(flagged);
    flagged.forEach((r, i) => {
      if (r[5] === 'needs review') sheet.getRange(i + 2, 6).setFontColor('#e65100').setFontWeight('bold');
    });
  }
}

// ============================================================
// COLOR vs PAR COLUMN (col 9 = index 8)
// ============================================================
function colorVsParColumn(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  for (let i = 2; i <= lastRow; i++) {
    const v    = Number(sheet.getRange(i, 9).getValue());
    const cell = sheet.getRange(i, 9);
    if (v < 0)      cell.setFontColor('#2e7d32').setFontWeight('bold');
    else if (v > 0) cell.setFontColor('#e65100').setFontWeight('normal');
    else            cell.setFontColor('#424242').setFontWeight('normal');
  }
}

// ============================================================
// POPULATE GROUP TOKENS SHEET
// TD runs this once to generate the URL reference sheet
// ============================================================

//TODO Add QR function somewhere in here

function populateGroupTokens() {
  const ss    = getEventSpreadsheet();
  ensureSheets(ss);
  const sheet = ss.getSheetByName(SHEET_GROUPS);

  // Clear existing data rows
  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).clearContent();
  }

  // Scoring app address for this environment (Script Property APP_BASE_URL)
  const BASE_URL = getAppBaseUrl();
// 5.16 testing if no spaces works on DuckDuckGo

  const tokens = [{'token': 'Anhyzer-Anvils', 'group': '1A'}, {'token': 'Ankle-Biters-Anonymous', 'group': '1B'}, {'token': 'Bark-Biters', 'group': '1C'}, {'token': 'Basket-Boggarts', 'group': '1D'}, {'token': 'Basket-Breakers', 'group': '2A'}, {'token': 'Basket-Bearers', 'group': '2B'}, {'token': 'Basket-Hanging-Hoodlums', 'group': '2C'}, {'token': 'Birdie-Bandits', 'group': '2D'}, {'token': 'Bonsai-Brigade', 'group': '3A'}, {'token': 'Bramble-Boys', 'group': '3B'}, {'token': 'Caddy-Cap-Crusaders', 'group': '3C'}, {'token': 'Chain-Bang-Chums', 'group': '3D'}, {'token': 'Chain-Bangers', 'group': '4A'}, {'token': 'Cobblestone-Kings', 'group': '4B'}, {'token': 'Compact-Commandos', 'group': '4C'}, {'token': 'Dahlia-Drivers', 'group': '4D'}, {'token': 'Double-Grip-Dwarves', 'group': '5A'}, {'token': 'Fairway-Faeries', 'group': '5B'}, {'token': 'Fairway-Felons', 'group': '5C'}, {'token': 'Fiends-of-Fairway', 'group': '5D'}, {'token': 'Foxglove-Flickers', 'group': '6A'}, {'token': 'Fun-Sized-Force', 'group': '6B'}, {'token': 'Garden-Gate-Gliders', 'group': '6C'}, {'token': 'Gnomish-Gentry', 'group': '6D'}, {'token': 'Granite-Gliders', 'group': '7A'}, {'token': 'Grass-Top-Gliders', 'group': '7B'}, {'token': 'Gravel-Pit-Putters', 'group': '7C'}, {'token': 'Grip-Lock-Goblins', 'group': '7D'}, {'token': 'Ground-Level-Grifters', 'group': '8A'}, {'token': 'Half-Pint-Phantoms', 'group': '8B'}, {'token': 'High-Speed-Hobgoblins', 'group': '8C'}, {'token': 'Inch-High-Imps', 'group': '8D'}, {'token': 'Knee-High-Knockouts', 'group': '9A'}, {'token': 'Knee-High-Knucklers', 'group': '9B'}, {'token': 'Leaf-Litter-Legion', 'group': '9C'}, {'token': 'Little-League-Legends', 'group': '9D'}, {'token': 'Loft-Shot-Lads', 'group': '10A'}, {'token': 'Low-Profile-Pros', 'group': '10B'}, {'token': 'Micro-Stature-Marauders', 'group': '10C'}, {'token': 'Miniature-Mountain-Men', 'group': '10D'}, {'token': 'Mithril-Midrangers', 'group': '11A'}, {'token': 'Mossy-Midrangers', 'group': '11B'}, {'token': 'Mound-Bound-Marauders', 'group': '11C'}, {'token': 'Mycelium-Marauders', 'group': '11D'}, {'token': 'Noggin-Gnomes', 'group': '12A'}, {'token': 'Overstable-Ogres', 'group': '12B'}, {'token': 'Pebble-Pushers', 'group': '12C'}, {'token': 'Petite-Power-Players', 'group': '12D'}, {'token': 'Petunia-Putters', 'group': '13A'}, {'token': 'Picket-Fence-Putters', 'group': '13B'}, {'token': 'Pint-Sized-Putters', 'group': '13C'}, {'token': 'Pipe-Puffers', 'group': '13D'}, {'token': 'Pocket-Sized-Putters', 'group': '14A'}, {'token': 'Porch-Sitters', 'group': '14B'}, {'token': 'Putter-Pocket-Pranksters', 'group': '14C'}, {'token': 'Putter-Prowlers', 'group': '14D'}, {'token': 'Rose-Thorn-Rollers', 'group': '15A'}, {'token': 'Scramble-Scoundrels', 'group': '15B'}, {'token': 'Shadow-Shortened-Scoundrels', 'group': '15C'}, {'token': 'Shank-Shifters', 'group': '15D'}, {'token': 'Shin-Height-Shufflers', 'group': '16A'}, {'token': 'Short-Range-Sharpshooters', 'group': '16B'}, {'token': 'Slightly-Small-Saboteurs', 'group': '16C'}, {'token': 'Small-Batch-Boys', 'group': '16D'}, {'token': 'Speckled-Spores', 'group': '17A'}, {'token': 'Spore-Sprouts', 'group': '17B'}, {'token': 'Stump-Hitters', 'group': '17C'}, {'token': 'Tee-Box-Terrors', 'group': '17D'}, {'token': 'Teeny-Tiny-Titans', 'group': '18A'}, {'token': 'The-Ace-Runners', 'group': '18B'}, {'token': 'The-Chains-Chasers', 'group': '18C'}, {'token': 'The-Grass-Stain-Gang', 'group': '18D'}];

  tokens.forEach(t => {
    sheet.appendRow([
      t.token,
      t.group,
      BASE_URL + '?g=' + t.token,
      'Active'
    ]);
  });

  SpreadsheetApp.getUi().alert(
    'Group URLs generated!\n\n' +
    `Check the "Group Tokens" tab for all ${tokens.length} scoring URLs.\n` +
    'Text or QR-code the URL in column C to each group captain.'
  );
}

function createQRCodes(){

// 5.13 TODO change token to array of dict structure
// change padded row to reference each items .token
//


 const ss = getEventSpreadsheet();
 const qrSheetHeaders = ["Col1", "Col2", "Col3"]
 setupSheet(ss, "QR Codes", qrSheetHeaders, '#1a2e1a', '#8bc34a' )
 const qr_sheet = ss.getSheetByName("QR Codes")


/*
const url_base = "lknitpdiscgolf2026.netlify.app?g="

const token = ['Anhyzer-Anvils', 'Ankle-Biters-Anonymous', 'Bark-Biters', 'Basket-Boggarts', 'Basket-Breakers', 'Basket-Breakers', 'Basket-Hanging-Hoodlums', 'Birdie-Bandits', 'Bonsai-Brigade', 'Bramble-Boys', 'Caddy-Cap-Crusaders', 'Chain-Bang-Chums', 'Chain-Bangers', 'Cobblestone-Kings', 'Compact-Commandos', 'Dahlia-Drivers', 'Double-Grip-Dwarves', 'Fairway-Faeries', 'Fairway-Felons', 'Fiends-of-Fairway', 'Foxglove-Flickers', 'Fun-Sized-Force', 'Garden-Gate-Gliders', 'Gnomish-Gentry', 'Granite-Gliders', 'Grass-Top-Gliders', 'Gravel-Pit-Putters', 'Grip-Lock-Goblins', 'Ground-Level-Grifters', 'Half-Pint-Phantoms', 'High-Speed-Hobgoblins', 'Inch-High-Imps', 'Knee-High-Knockouts', 'Knee-High-Knucklers', 'Leaf-Litter-Legion', 'Little-League-Legends', 'Loft-Shot-Lads', 'Low-Profile-Pros', 'Micro-Stature-Marauders', 'Miniature-Mountain-Men', 'Mithril-Midrangers', 'Mossy-Midrangers', 'Mound-Bound-Marauders', 'Mycelium-Marauders', 'Noggin-Gnomes', 'Overstable-Ogres', 'Pebble-Pushers', 'Petite-Power-Players', 'Petunia-Putters', 'Picket-Fence-Putters', 'Pint-Sized-Putters', 'Pipe-Puffers', 'Pocket-Sized-Putters', 'Porch-Sitters', 'Putter-Pocket-Pranksters', 'Putter-Prowlers', 'Rose-Thorn-Rollers', 'Scramble-Scoundrels', 'Shadow-Shortened-Scoundrels', 'Shank-Shifters', 'Shin-Height-Shufflers', 'Short-Range-Sharpshooters', 'Slightly-Small-Saboteurs', 'Small-Batch-Boys', 'Speckled-Spores', 'Spore-Sprouts', 'Stump-Hitters', 'Tee-Box-Terrors', 'Teeny-Tiny-Titans', 'The-Ace-Runners', 'The-Chains-Chasers', 'The-Grass-Stain-Gang', 'The-Low-Down-Dirty-Dogs', 'The-Minuscule-Misfits', 'The-Plastic-Heavyweights', 'The-Roller-Rebels', 'The-Thicket-Throwers', 'Tomahawk-Trolls', 'Trellis-Tossers', 'Turbo-Putt-Trolls', 'Turnover-Trowels', 'Verticality-Challenged', 'Wee-Folk-Warriors', 'Wheelbarrow-Wingers', 'Windy-Wizards'];

let total_qr_codes = token.length

let qr_print_arr = []
let rowFirst = []
let rowSecond = []

for (let i=0;i<total_qr_codes;i+=3){

 let payload = url_base + token[i]

 paddedRow = token.slice(i,i+3)

let rowSecond = Object.assign(["", "", ""], paddedRow);

 rowFirst = rowSecond.map((token) => {return `=IMAGE("https://quickchart.io/qr?text=" & "https://" & ENCODEURL("${url_base + token}"))`})
 qr_print_arr.push(rowFirst, rowSecond)

}
console.log(qr_print_arr)
*/

const url_base = getAppBaseUrl() + "?g="
// 5.16 testing if no spaces works on DuckDuckGo

const token =[{'token': 'Anhyzer-Anvils', 'group': '1A'}, {'token': 'Ankle-Biters-Anonymous', 'group': '1B'}, {'token': 'Bark-Biters', 'group': '1C'}, {'token': 'Basket-Boggarts', 'group': '1D'}, {'token': 'Basket-Breakers', 'group': '2A'}, {'token': 'Basket-Bearers', 'group': '2B'}, {'token': 'Basket-Hanging-Hoodlums', 'group': '2C'}, {'token': 'Birdie-Bandits', 'group': '2D'}, {'token': 'Bonsai-Brigade', 'group': '3A'}, {'token': 'Bramble-Boys', 'group': '3B'}, {'token': 'Caddy-Cap-Crusaders', 'group': '3C'}, {'token': 'Chain-Bang-Chums', 'group': '3D'}, {'token': 'Chain-Bangers', 'group': '4A'}, {'token': 'Cobblestone-Kings', 'group': '4B'}, {'token': 'Compact-Commandos', 'group': '4C'}, {'token': 'Dahlia-Drivers', 'group': '4D'}, {'token': 'Double-Grip-Dwarves', 'group': '5A'}, {'token': 'Fairway-Faeries', 'group': '5B'}, {'token': 'Fairway-Felons', 'group': '5C'}, {'token': 'Fiends-of-Fairway', 'group': '5D'}, {'token': 'Foxglove-Flickers', 'group': '6A'}, {'token': 'Fun-Sized-Force', 'group': '6B'}, {'token': 'Garden-Gate-Gliders', 'group': '6C'}, {'token': 'Gnomish-Gentry', 'group': '6D'}, {'token': 'Granite-Gliders', 'group': '7A'}, {'token': 'Grass-Top-Gliders', 'group': '7B'}, {'token': 'Gravel-Pit-Putters', 'group': '7C'}, {'token': 'Grip-Lock-Goblins', 'group': '7D'}, {'token': 'Ground-Level-Grifters', 'group': '8A'}, {'token': 'Half-Pint-Phantoms', 'group': '8B'}, {'token': 'High-Speed-Hobgoblins', 'group': '8C'}, {'token': 'Inch-High-Imps', 'group': '8D'}, {'token': 'Knee-High-Knockouts', 'group': '9A'}, {'token': 'Knee-High-Knucklers', 'group': '9B'}, {'token': 'Leaf-Litter-Legion', 'group': '9C'}, {'token': 'Little-League-Legends', 'group': '9D'}, {'token': 'Loft-Shot-Lads', 'group': '10A'}, {'token': 'Low-Profile-Pros', 'group': '10B'}, {'token': 'Micro-Stature-Marauders', 'group': '10C'}, {'token': 'Miniature-Mountain-Men', 'group': '10D'}, {'token': 'Mithril-Midrangers', 'group': '11A'}, {'token': 'Mossy-Midrangers', 'group': '11B'}, {'token': 'Mound-Bound-Marauders', 'group': '11C'}, {'token': 'Mycelium-Marauders', 'group': '11D'}, {'token': 'Noggin-Gnomes', 'group': '12A'}, {'token': 'Overstable-Ogres', 'group': '12B'}, {'token': 'Pebble-Pushers', 'group': '12C'}, {'token': 'Petite-Power-Players', 'group': '12D'}, {'token': 'Petunia-Putters', 'group': '13A'}, {'token': 'Picket-Fence-Putters', 'group': '13B'}, {'token': 'Pint-Sized-Putters', 'group': '13C'}, {'token': 'Pipe-Puffers', 'group': '13D'}, {'token': 'Pocket-Sized-Putters', 'group': '14A'}, {'token': 'Porch-Sitters', 'group': '14B'}, {'token': 'Putter-Pocket-Pranksters', 'group': '14C'}, {'token': 'Putter-Prowlers', 'group': '14D'}, {'token': 'Rose-Thorn-Rollers', 'group': '15A'}, {'token': 'Scramble-Scoundrels', 'group': '15B'}, {'token': 'Shadow-Shortened-Scoundrels', 'group': '15C'}, {'token': 'Shank-Shifters', 'group': '15D'}, {'token': 'Shin-Height-Shufflers', 'group': '16A'}, {'token': 'Short-Range-Sharpshooters', 'group': '16B'}, {'token': 'Slightly-Small-Saboteurs', 'group': '16C'}, {'token': 'Small-Batch-Boys', 'group': '16D'}, {'token': 'Speckled-Spores', 'group': '17A'}, {'token': 'Spore-Sprouts', 'group': '17B'}, {'token': 'Stump-Hitters', 'group': '17C'}, {'token': 'Tee-Box-Terrors', 'group': '17D'}, {'token': 'Teeny-Tiny-Titans', 'group': '18A'}, {'token': 'The-Ace-Runners', 'group': '18B'}, {'token': 'The-Chains-Chasers', 'group': '18C'}, {'token': 'The-Grass-Stain-Gang', 'group': '18D'}];

let total_qr_codes = token.length

let qr_print_arr = []

for (let i=0;i<total_qr_codes;i+=2){

 const paddedRow = token.slice(i,i+2)

let rowSecond = Object.assign(["", ""], paddedRow);

// use null instead of "" to get 'skip' behavior and avoid overwriting existing cells
// here we want an overwrite, so using "" or the existing value

 const rowFirst = rowSecond.map((token) => {return token == "" ? "" : `=IMAGE("https://quickchart.io/qr?text=" & "https://" & ENCODEURL("${url_base + token["token"]}"))`})
rowSecond = rowSecond.map((group) => {return !group ? "" : group["token"] + " " + group["group"]});
 qr_print_arr.push(rowFirst, rowSecond)

}
console.log(qr_print_arr)

qr_sheet.getRange(1,1,qr_print_arr.length,qr_print_arr[1].length).setValues(qr_print_arr)

 const sheetId = qr_sheet.getSheetId();
  const rowHeight = 250; // Desired height in pixels

  // Example: Change height for every other row (alternating)
  let targetRows = [];
  for (let i = 1; i <= 200; i += 2) {
    targetRows.push(i);
  }

  // Create an array of individual requests for each row
  let requests = targetRows.map(rowNum => {
    return {
      updateDimensionProperties: {
        range: {
          sheetId: sheetId,
          dimension: "ROWS",
          startIndex: rowNum - 1, // 0-indexed: Row 2 is index 1
          endIndex: rowNum       // endIndex is exclusive
        },
        properties: {
          pixelSize: rowHeight
        },
        fields: "pixelSize" // Only update the row height
      }
    };
  });

  // Execute all changes in a single API call
  try {
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
    console.log(`Successfully updated ${targetRows.length} rows.`);
  } catch (err) {
    console.log('Failed with error: ' + err.message);
  }


  // reusing template for convenience
  // Example: Change height for every other column (alternating)
  targetRows = [];
  for (let i = 1; i < 4; i++) {
    targetRows.push(i);
  }

  // Create an array of individual requests for each row
  requests = targetRows.map(rowNum => {
    return {
      updateDimensionProperties: {
        range: {
          sheetId: sheetId,
          dimension: "COLUMNS",
          startIndex: rowNum - 1, // 0-indexed: Row 2 is index 1
          endIndex: rowNum       // endIndex is exclusive
        },
        properties: {
          pixelSize: rowHeight
        },
        fields: "pixelSize" // Only update the row height
      }
    };
  });

  // Execute all changes in a single API call
  try {
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
    console.log(`Successfully updated ${targetRows.length} rows.`);
  } catch (err) {
    console.log('Failed with error: ' + err.message);
  }



}


// ============================================================
// MANUAL RECALCULATE — TD runs from Apps Script menu
// ============================================================
function recalculateLeaderboard() {
  const ss = getEventSpreadsheet();
  if (withScriptLock(30000, () => rebuildDerivedSheets(ss)) === SKIPPED) {
    SpreadsheetApp.getUi().alert('Another rebuild or correction is still running. Try again in a moment.');
    return;
  }
  SpreadsheetApp.getUi().alert('Leaderboard recalculated successfully.');
}

// ============================================================
// CORRECT A SCORE — TD runs interactively
// Appends a row to Corrections; Raw Scores is never edited. The latest
// correction for a group + hole wins, so to undo one, correct it back.
// ============================================================
function correctScore() {
  const ui = SpreadsheetApp.getUi();
  const ask = (msg) => {
    const resp = ui.prompt('Correct a Score', msg, ui.ButtonSet.OK_CANCEL);
    return resp.getSelectedButton() === ui.Button.OK ? resp.getResponseText() : null;
  };

  const group = ask('Enter the group (e.g. 3B):');
  if (group === null) return;
  const hole = ask('Enter the hole number (1-18):');
  if (hole === null) return;
  const score = ask('Enter the correct score:');
  if (score === null) return;

  const result = applyCorrection(getEventSpreadsheet(), group, hole, score);
  if (result.error) {
    ui.alert(result.error);
  } else {
    const [, g, h, s, prev] = result.row;
    ui.alert(`${g} hole ${h}: ${prev} → ${s}. Logged in the "${SHEET_CORRECTIONS}" sheet; leaderboard updated.`);
  }
}

// Validate, append to Corrections and rebuild. No UI, so the smoke
// tests can call it. Returns buildCorrection()'s { error } or { row }.
function applyCorrection(ss, group, hole, score) {
  ensureSheets(ss);
  // Locked: two TDs correcting at once, or the per-minute rebuild.
  const outcome = withScriptLock(30000, () => {
    const { rows, corrections } = readScoreSheets(ss); // throws if columns moved
    const result = buildCorrection(group, hole, score, rows, corrections, new Date().toISOString());
    if (result.error) return result;
    ss.getSheetByName(SHEET_CORRECTIONS).appendRow(result.row);
    rebuildDerivedSheets(ss);
    return result;
  });
  return outcome === SKIPPED
    ? { error: 'Another correction or rebuild is still running. Try again in a moment.' }
    : outcome;
}

// ============================================================
// TD TOOLS MENU: built by the script bound to each event sheet
// (apps_script/sheet_menu), which calls the functions here through
// the "Backend" library. This project is standalone, so an onOpen()
// here would never run.
// ============================================================

function initializeSheets() {
  const ss = getEventSpreadsheet();
  ensureSheets(ss);
  protectRecordSheets(ss);
  SpreadsheetApp.getUi().alert('Sheets initialized. Ready for scoring.');
}

// ============================================================
// HELPER TO AGGREGATE LEADERBOARD REBUILD FUNCTIONS
//   should run in the background every _ minutes or similar,
//   that needs to be configured in AppScript dashboard
// ============================================================

function rebuildSteps() {
  const ss = getEventSpreadsheet();
  ensureSheets(ss);
  protectRecordSheets(ss); // before the rebuilds, which throw if the columns moved
  // If a TD is recalculating or correcting right now, skip this run: the
  // next one (a minute later) catches up.
  if (withScriptLock(0, () => rebuildDerivedSheets(ss)) === SKIPPED) {
    console.log('rebuildSteps skipped: another rebuild or correction is running');
  }
}

// Leaderboard, Hole Summary and Resubmissions, from Raw Scores + Corrections.
function rebuildDerivedSheets(ss) {
  rebuildLeaderboard(ss);
  rebuildHoleSummary(ss);
  rebuildResubmissions(ss);
}

// One rebuild or correction at a time (the per-minute trigger, Recalculate
// and Correct a score would otherwise rewrite the same sheets at once).
// Waits up to waitMs for the lock; returns fn()'s result, or SKIPPED if the
// lock wasn't free in time.
const SKIPPED = 'skipped';
function withScriptLock(waitMs, fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs)) return SKIPPED;
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}
