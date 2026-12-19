// ============================================================
// NETLIFY PROXY CHECK (Phase 3)
//
// The app posts to the Netlify proxy (app_files_for_netlify/netlify/
// functions/score.js), which adds ProxySecret to the body: doPost can't read
// request headers. With Script Property REQUIRE_PROXY = "on", submissions
// without the right secret (PROXY_SECRET) are refused.
// ============================================================

// First 8 hex characters of the secret's SHA-256, as deploy-netlify.js prints
// for the Netlify copy: compare the two without seeing either secret.
function secretFingerprint(secret) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret, Utilities.Charset.UTF_8)
    .map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('').slice(0, 8);
}

// Run from the editor (any environment) to compare with the Deploy log.
function showProxySecretFingerprint() {
  const secret = (PropertiesService.getScriptProperties().getProperty('PROXY_SECRET') || '').trim();
  const line = secret ? 'PROXY_SECRET fingerprint ' + secretFingerprint(secret) : 'PROXY_SECRET is not set';
  console.log(line);
  return line;
}

// Removes ProxySecret from the submission, so it can never reach a sheet,
// and returns why the submission is refused, or null to go on.
function takeProxySecret(data) {
  const sent = data && typeof data === 'object' ? data.ProxySecret : undefined;
  if (sent !== undefined) delete data.ProxySecret;

  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('REQUIRE_PROXY') !== 'on') return null;

  const secret = (props.getProperty('PROXY_SECRET') || '').trim();
  if (!secret) return 'The scoring server is not set up (PROXY_SECRET).';
  if (typeof sent !== 'string' || !constantTimeEquals(sent, secret)) {
    return 'Scores must be sent through the scoring app.';
  }
  return null;
}