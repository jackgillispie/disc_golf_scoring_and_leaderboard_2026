// Netlify proxy for score submissions: the app posts to /api/score (see the
// redirect in netlify.toml) and this forwards to the Apps Script backend with
// the shared PROXY_SECRET, so the backend can refuse everyone else.
//
// It only filters junk (size, JSON, token shape). Tokens and scores are
// checked by the backend (doPost).
//
// Like the backend, it answers HTTP 200 with {"status": "ok" | "rejected" |
// "error"}: the app drops a "rejected" hole and retries an "error" one later.

// Do NOT paste a URL here: scripts/build-app.js fills in the environment's
// backend from apps_script/environments.json.
const BACKEND_URL = "__APPS_SCRIPT_URL__";

const MAX_BODY_BYTES = 4096;
const TIMEOUT_MS = 20000;

// v1.<payload>.<signature>, or an old team-name link (Anhyzer-Anvils).
const TOKEN_SHAPE = /^(v1\.[A-Za-z0-9_-]{1,170}\.[A-Za-z0-9_-]{22}|[A-Za-z]+(-[A-Za-z]+){0,7})$/;

function reply(body, statusCode = 200) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  };
}

const rejected = (message) => reply({ status: "rejected", message });

async function handler(event) {
  if (event.httpMethod !== "POST") return reply({ status: "error", message: "POST only" }, 405);

  const body = Buffer.from(event.body || "", event.isBase64Encoded ? "base64" : "utf8");
  if (body.length > MAX_BODY_BYTES) return rejected("Submission is too large");

  let data;
  try {
    data = JSON.parse(body.toString("utf8"));
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return rejected("Submission is not a JSON object");
  if (typeof data.Token !== "string" || data.Token.length > 200 || !TOKEN_SHAPE.test(data.Token)) {
    return rejected("This scoring link is not valid. Ask a TD for a new one.");
  }

  // undefined is left out of the JSON, so a client can't send its own.
  data.ProxySecret = (process.env.PROXY_SECRET || "").trim() || undefined;

  try {
    // Apps Script answers with a redirect to the result; fetch follows it.
    const res = await fetch(BACKEND_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Throws when Google serves an HTML page ("Access Denied") instead.
    const answer = JSON.parse(await res.text());
    if (!["ok", "rejected", "error"].includes(answer.status)) throw new Error("unexpected answer");
    return reply(answer);
  } catch (err) {
    console.error(`backend unavailable: ${err.name}`); // never log the body: it holds the token and secret
    return reply({ status: "error", message: "The scoring server did not answer. Retrying later." });
  }
}

module.exports = { handler };