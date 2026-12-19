// ============================================================
// PLAYER LINKS (Phase 3): TD Tools → Generate player links, Create QR
// codes, Re-issue a player link.
//
// Two signed links per group (player 1 and 2), ?t=v1.… (see tokens.js).
// Signing is deterministic, so running Generate again gives the same links
// until something changes:
//   - re-issuing a player bumps their issue number (Revoked sheet), which
//     replaces only that player's link;
//   - changing EVENT_ID, EVENT_DATE or TOKEN_KEY changes every link.
// Script Properties: TOKEN_KEY, EVENT_ID, EVENT_DATE (YYYY-MM-DD; links
// expire the day after), APP_BASE_URL.
// ============================================================

const SHEET_PLAYER_LINKS = 'Player Links';
const SHEET_QR_CODES = 'QR Codes';
const PLAYER_LINK_HEADERS = ['Group', 'Player', 'Issue', 'Link', 'Expires'];
const PLAYER_SLOTS = [1, 2];

// 1A–18D: four groups start on each hole. Moves to event config in Phase 4.
const EVENT_GROUPS = (() => {
  const groups = [];
  for (let hole = 1; hole <= 18; hole++) ['A', 'B', 'C', 'D'].forEach(l => groups.push(hole + l));
  return groups;
})();

// 'YYYY-MM-DD' → the next day, same format.
function dayAfter(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error(`EVENT_DATE "${date}" must look like 2026-05-16`);
  const d = new Date(date + 'T00:00:00Z');
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`EVENT_DATE "${date}" is not a real date`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// The issue number a player's link has now: the Revoked sheet's lowest
// valid issue, or 1 if they were never re-issued.
function currentIssue(revoked, group, slot) {
  return Math.max(1, Number((revoked || {})[group + '|' + slot]) || 1);
}

// settings = {key, eventId, expires, baseUrl (no scheme), revoked}.
// Returns [{group, slot, issue, expires, link}], player 1 then 2 per group.
function buildPlayerLinks(settings, groups) {
  return (groups || EVENT_GROUPS).flatMap(group => PLAYER_SLOTS.map(slot => {
    const issue = currentIssue(settings.revoked, group, slot);
    const token = signToken({ event: settings.eventId, group, slot, issue, expires: settings.expires }, settings.key);
    return { group, slot, issue, expires: settings.expires, link: 'https://' + settings.baseUrl + '/?t=' + token };
  }));
}

// What a TD typed in the re-issue prompts → {group, slot} or {error}.
function parsePlayerChoice(groupText, slotText) {
  const group = String(groupText || '').trim().toUpperCase();
  const slot = Number(String(slotText || '').trim());
  if (EVENT_GROUPS.indexOf(group) === -1) return { error: `"${String(groupText || '').trim()}" is not a group (1A to 18D).` };
  if (PLAYER_SLOTS.indexOf(slot) === -1) return { error: 'Player must be 1 or 2.' };
  return { group, slot };
}

// The Revoked row that replaces a player's link: their next issue becomes
// the lowest valid one, so every older link of theirs stops working.
function reissueRow(revoked, group, slot, at, note) {
  return [group, slot, currentIssue(revoked, group, slot) + 1, at, note || ''];
}

// Label under a QR code, e.g. "3B · Player 1" ("· issue 2" once re-issued,
// so a TD can tell the newest print from an old one).
function playerLabel(p) {
  return `${p.group} · Player ${p.slot}` + (p.issue > 1 ? ` · issue ${p.issue}` : '');
}

// QR sheet rows: a row of two QR images (player 1, player 2), then a row
// of their labels, per group.
// NOTE: the image comes from quickchart.io, so the link (a credential until
// it expires) is sent to that service, as the old team-name links were.
function qrSheetRows(links) {
  const rows = [];
  for (let i = 0; i < links.length; i += 2) {
    const pair = links.slice(i, i + 2);
    while (pair.length < 2) pair.push(null);
    rows.push(pair.map(p => (p ? `=IMAGE("https://quickchart.io/qr?text=" & ENCODEURL("${p.link}"))` : '')));
    rows.push(pair.map(p => (p ? playerLabel(p) : '')));
  }
  return rows;
}

// ---- Apps Script side (Script Properties, sheets, UI) ----

// Everything needed to sign links, or throws saying which property is missing.
function playerLinkSettings(ss) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('TOKEN_KEY');
  const eventId = props.getProperty('EVENT_ID');
  const eventDate = (props.getProperty('EVENT_DATE') || '').trim();
  if (!key) throw new Error('TOKEN_KEY is not set: run setUpTokenKey in the backend project first.');
  if (!eventId) throw new Error('Set the Script Property EVENT_ID (e.g. bb26) first.');
  if (!eventDate) throw new Error('Set the Script Property EVENT_DATE (the event day, e.g. 2026-05-16) first.');
  return { key, eventId, expires: dayAfter(eventDate), baseUrl: getAppBaseUrl(), revoked: readRevoked(ss) };
}

// Revoked map straight from the sheet (not the 60 s cache: right after a
// re-issue the cache may still be old).
function readRevoked(ss) {
  const sheet = ss.getSheetByName(SHEET_REVOKED);
  return sheet ? revokedMap(sheet.getDataRange().getValues().slice(1)) : {};
}

function writePlayerLinksSheet(ss, links) {
  const sheet = setupSheet(ss, SHEET_PLAYER_LINKS, PLAYER_LINK_HEADERS, '#1a2e1a', '#8bc34a');
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).clearContent();
  sheet.getRange(2, 1, links.length, PLAYER_LINK_HEADERS.length)
    .setValues(links.map(p => [p.group, p.slot, p.issue, p.link, p.expires]));
}

function writeQrSheet(ss, links) {
  const sheet = ss.getSheetByName(SHEET_QR_CODES) || ss.insertSheet(SHEET_QR_CODES);
  sheet.clear();
  const rows = qrSheetRows(links);
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  for (let r = 1; r <= rows.length; r += 2) sheet.setRowHeight(r, 250);
  sheet.setColumnWidths(1, 2, 250);
  return rows.length / 2;
}

// TD Tools → Generate player links.
function populateGroupTokens() {
  const ss = getEventSpreadsheet();
  const links = buildPlayerLinks(playerLinkSettings(ss));
  writePlayerLinksSheet(ss, links);
  SpreadsheetApp.getUi().alert(
    'Player links generated!\n\n' +
    `The "${SHEET_PLAYER_LINKS}" tab lists all ${links.length} links (two per group), valid until ${links[0].expires}.\n` +
    'Use TD Tools → Create QR codes to make the printable sheet.'
  );
}

// TD Tools → Create QR codes.
function createQRCodes() {
  const ss = getEventSpreadsheet();
  const links = buildPlayerLinks(playerLinkSettings(ss));
  const groups = writeQrSheet(ss, links);
  SpreadsheetApp.getUi().alert(
    `QR codes for ${groups} groups (${links.length} players) are on the "${SHEET_QR_CODES}" tab.\n` +
    'Images can take a minute to load. Print from there.'
  );
}

// TD Tools → Re-issue a player link: for a lost phone, or a link shared
// where it shouldn't be. The player's old link stops working within a
// minute (the backend caches the Revoked list for 60 s).
function reissuePlayerLink() {
  const ui = SpreadsheetApp.getUi();
  const ss = getEventSpreadsheet();
  const settings = playerLinkSettings(ss); // fail before asking anything

  const groupAnswer = ui.prompt('Re-issue a player link', 'Group (e.g. 3B):', ui.ButtonSet.OK_CANCEL);
  if (groupAnswer.getSelectedButton() !== ui.Button.OK) return;
  const slotAnswer = ui.prompt('Re-issue a player link', 'Player (1 or 2):', ui.ButtonSet.OK_CANCEL);
  if (slotAnswer.getSelectedButton() !== ui.Button.OK) return;
  const choice = parsePlayerChoice(groupAnswer.getResponseText(), slotAnswer.getResponseText());
  if (choice.error) {
    ui.alert(choice.error);
    return;
  }

  const confirm = ui.alert(
    'Re-issue a player link',
    `Replace the link for ${choice.group} player ${choice.slot}?\n\n` +
    'Their current link (and QR code) stops working within a minute. Scores already sent are kept.',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;

  const sheet = ensureRevokedSheet(ss);
  sheet.appendRow(reissueRow(settings.revoked, choice.group, choice.slot, new Date().toISOString(),
    'Re-issued by TD Tools'));
  CacheService.getScriptCache().remove('revoked');

  const links = buildPlayerLinks(Object.assign({}, settings, { revoked: readRevoked(ss) }));
  writePlayerLinksSheet(ss, links);
  writeQrSheet(ss, links);
  const p = links.find(l => l.group === choice.group && l.slot === choice.slot);
  ui.alert(
    'New link for ' + playerLabel(p),
    p.link + '\n\nThe "' + SHEET_PLAYER_LINKS + '" and "' + SHEET_QR_CODES + '" tabs are updated; ' +
    'print or send the new QR code from there.',
    ui.ButtonSet.OK
  );
}

// The hidden Revoked tab (group, slot, lowest valid issue), created on first use.
function ensureRevokedSheet(ss) {
  let sheet = ss.getSheetByName(SHEET_REVOKED);
  if (!sheet) {
    sheet = setupSheet(ss, SHEET_REVOKED, REVOKED_HEADERS, '#1a2e1a', '#8bc34a');
    sheet.hideSheet();
  }
  return sheet;
}
