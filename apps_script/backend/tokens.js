// ============================================================
// SIGNED PLAYER TOKENS (Phase 3)
//
// A link carries ?t=v1.<payload>.<signature>:
//   payload   = base64url("event|group|slot|issue|expires"), e.g.
//               "bb26|3B|1|1|2026-12-31"
//   signature = first 16 bytes of HMAC-SHA256("v1.<payload>", TOKEN_KEY),
//               base64url
// TOKEN_KEY is a Script Property, different per environment, never in
// the repo or the page. The token needs no lookup to check; revocation is
// the Revoked sheet (group, slot, lowest valid issue).
// Design: docs (Phase 3 design), "Per-player tokens".
// ============================================================

const TOKEN_VERSION = 'v1';
const SHEET_REVOKED = 'Revoked';
const REVOKED_HEADERS = ['Group', 'Slot', 'Lowest Valid Issue', 'Revoked At', 'Note'];

const TOKEN_FIELD_RULES = {
  event: /^[a-z0-9-]{1,16}$/,
  group: /^[0-9]+[A-Z]$/,
  slot: /^[12]$/,
  issue: /^[1-9][0-9]{0,5}$/,
  expires: /^\d{4}-\d{2}-\d{2}$/,
};

function base64UrlEncode(data) {
  return Utilities.base64EncodeWebSafe(data).replace(/=+$/, '');
}

function base64UrlDecodeToString(s) {
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString();
}

function tokenSignature(signedPart, key) {
  const mac = Utilities.computeHmacSha256Signature(signedPart, key);
  return base64UrlEncode(mac.slice(0, 16));
}

// Same result whatever the inputs, but time doesn't depend on where they
// first differ (no timing leak of the right signature).
function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// claims = {event, group, slot, issue, expires}; throws on a bad field.
function signToken(claims, key) {
  if (!key) throw new Error('TOKEN_KEY is not set');
  const parts = ['event', 'group', 'slot', 'issue', 'expires'].map(f => {
    const v = String(claims[f]);
    if (!TOKEN_FIELD_RULES[f].test(v)) throw new Error(`token ${f} "${v}" is not allowed`);
    return v;
  });
  const signed = TOKEN_VERSION + '.' + base64UrlEncode(parts.join('|'));
  return signed + '.' + tokenSignature(signed, key);
}

function isSignedToken(token) {
  return typeof token === 'string' && token.indexOf(TOKEN_VERSION + '.') === 0;
}

// Check a token. ctx = {key, eventId, today: 'YYYY-MM-DD' in the event's
// time zone, revoked: {'3B|1': lowest valid issue}}. Returns {claims} or
// {error} with a message the app shows to the player.
function verifyToken(token, ctx) {
  const invalid = { error: 'This scoring link is not valid. Ask a TD for a new one.' };
  if (!isSignedToken(token) || token.length > 200) return invalid;
  const pieces = token.split('.');
  if (pieces.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(pieces[1]) || !/^[A-Za-z0-9_-]{22}$/.test(pieces[2])) {
    return invalid;
  }
  if (!ctx.key) return { error: 'Scoring links are not set up on the server (TOKEN_KEY).', config: true };

  const signed = pieces[0] + '.' + pieces[1];
  if (!constantTimeEquals(tokenSignature(signed, ctx.key), pieces[2])) return invalid;

  let fields;
  try {
    fields = base64UrlDecodeToString(pieces[1]).split('|');
  } catch {
    return invalid;
  }
  if (fields.length !== 5) return invalid;
  const claims = { event: fields[0], group: fields[1], slot: fields[2], issue: fields[3], expires: fields[4] };
  if (Object.keys(TOKEN_FIELD_RULES).some(f => !TOKEN_FIELD_RULES[f].test(claims[f]))) return invalid;

  if (claims.event !== ctx.eventId) return { error: 'This scoring link is for a different event.' };
  if (ctx.today > claims.expires) return { error: 'This scoring link has expired.' };
  const lowest = (ctx.revoked || {})[claims.group + '|' + claims.slot];
  if (lowest && Number(claims.issue) < Number(lowest)) {
    return { error: 'This scoring link was replaced. Use the newest link from a TD.' };
  }
  return { claims: { event: claims.event, group: claims.group, slot: Number(claims.slot), issue: Number(claims.issue), expires: claims.expires } };
}

// What Raw Scores and Review store instead of the token itself (a valid
// token is a credential; the sheets don't need the signature).
function describeToken(token) {
  if (!isSignedToken(token)) return token;
  const pieces = String(token).split('.');
  try {
    const f = base64UrlDecodeToString(pieces[1] || '').split('|');
    if (f.length === 5) return `v1 ${f[1]} player ${f[2]} issue ${f[3]}`;
  } catch {
    // fall through
  }
  return 'v1 (unreadable)';
}

// Revoked sheet rows -> {'3B|1': lowest valid issue}. The highest number
// listed for a group + slot wins.
function revokedMap(rows) {
  const map = {};
  rows.forEach(r => {
    const group = String(r[0]).trim().toUpperCase(), slot = String(r[1]).trim(), issue = Number(r[2]);
    if (!TOKEN_FIELD_RULES.group.test(group) || !TOKEN_FIELD_RULES.slot.test(slot) || !(issue >= 1)) return;
    const key = group + '|' + slot;
    map[key] = Math.max(map[key] || 0, issue);
  });
  return map;
}

// ---- Apps Script side (Script Properties, Revoked sheet, cache) ----

// Revoked map, cached for 60 s so a submission doesn't read the sheet.
function loadRevoked(ss) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('revoked');
  if (hit) return JSON.parse(hit);
  const sheet = ss.getSheetByName(SHEET_REVOKED);
  const map = sheet ? revokedMap(sheet.getDataRange().getValues().slice(1)) : {};
  cache.put('revoked', JSON.stringify(map), 60);
  return map;
}

// {claims} | {error, config?} for a v1 token, using this environment's
// Script Properties (TOKEN_KEY, EVENT_ID) and the event's time zone.
function checkSignedToken(token, ss) {
  const props = PropertiesService.getScriptProperties();
  return verifyToken(token, {
    key: props.getProperty('TOKEN_KEY'),
    eventId: props.getProperty('EVENT_ID'),
    today: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    revoked: loadRevoked(ss),
  });
}

// Old team-name links (?g=) are accepted unless LEGACY_TOKENS is "off".
// Phase 3 changeover: turn it off once the new links are handed out.
function legacyTokensAllowed() {
  return PropertiesService.getScriptProperties().getProperty('LEGACY_TOKENS') !== 'off';
}

// Run once per environment from the editor: creates TOKEN_KEY if it's
// missing. Never overwrites one: a new key invalidates every link.
function setUpTokenKey() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('TOKEN_KEY')) {
    console.log('TOKEN_KEY already set; left unchanged.');
    return;
  }
  props.setProperty('TOKEN_KEY', Utilities.getUuid() + Utilities.getUuid());
  console.log('TOKEN_KEY created.');
}
