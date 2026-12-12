#!/usr/bin/env node
// Build and deploy the player scoring app to one environment's Netlify site.
//
//   node scripts/deploy-netlify.js <staging|production>
//
// The site comes from <env>.netlify.siteId in apps_script/environments.json;
// the backend URL baked into the proxy function comes from build-app.js. Auth:
// the NETLIFY_AUTH_TOKEN environment variable (CI) or `netlify login` (local).
//
// PROXY_SECRET (environment variable, optional) is copied to the site's
// environment variables, where the proxy function reads it.
//
// If the environment has no backend web-app deployment yet, the deploy is
// skipped: publishing would replace the live page with one that can't
// submit scores.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { FUNCTIONS_DIR, backendUrlFor, buildApp } = require("./build-app");

const ROOT = path.resolve(__dirname, "..");

function fail(msg) {
  console.error(`deploy-netlify: ${msg}`);
  process.exit(1);
}

// `secret`, if given, is masked in everything this prints.
function netlify(args, cwd, secret) {
  const mask = (s) => (secret ? s.split(secret).join("***") : s);
  console.log(`$ netlify ${mask(args.join(" "))}`);
  // Same Windows .cmd shim handling as deploy-apps-script.js.
  const windows = process.platform === "win32";
  const res = windows
    ? spawnSync(["netlify", ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(" "), {
        cwd, encoding: "utf8", shell: true,
      })
    : spawnSync("netlify", args, { cwd, encoding: "utf8" });
  if (res.stderr) process.stderr.write(mask(res.stderr));
  if (res.status !== 0) {
    if (res.stdout) process.stdout.write(mask(res.stdout));
    fail(`netlify ${args[0]} failed (exit ${res.status})`);
  }
  return res.stdout || "";
}

// Every production deploy costs 15 Netlify credits, and the free plan has
// 300 a month; at 0 every site on the account is paused (see
// docs/failure-modes.md, "Quotas"). So a deploy whose files match what is
// already live is skipped. The built site's hash goes into the deploy
// message ("content:<hash>"), and the next run compares against the
// published deploy's message.

// sha256 over every file's relative path and bytes, sorted (12 hex chars).
// `secret` counts too: functions only see a new value after a new deploy.
function contentHash(dir, secret = "") {
  const hash = crypto.createHash("sha256");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const file of walk(dir).sort()) {
    hash.update(path.relative(dir, file).split(path.sep).join("/"));
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  hash.update(secret);
  return hash.digest("hex").slice(0, 12);
}

// The proxy secret from the environment, or "" when it isn't set. Letters and
// digits only, so it is safe as a command-line argument on every platform.
function proxySecret(env = process.env) {
  const secret = (env.PROXY_SECRET || "").trim();
  if (secret && !/^[A-Za-z0-9]{32,}$/.test(secret)) {
    throw new Error("PROXY_SECRET must be at least 32 letters and digits (see docs/deployment.md)");
  }
  return secret;
}

function deployMessage(envName, sha, hash) {
  return `${envName} ${sha} content:${hash}`;
}

// True when the published deploy's message carries this content hash.
function isUnchanged(publishedTitle, hash) {
  return typeof publishedTitle === "string" && publishedTitle.split(/\s+/).includes(`content:${hash}`);
}

// The published deploy's message, or null if it can't be read (no API
// token, e.g. a local `netlify login`, or the API is down): then deploy.
async function publishedTitle(siteId, token = process.env.NETLIFY_AUTH_TOKEN, fetchFn = globalThis.fetch) {
  if (!token) return null;
  try {
    const res = await fetchFn(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const site = await res.json();
    return (site.published_deploy && site.published_deploy.title) || null;
  } catch {
    return null;
  }
}

async function main() {
  const [envName] = process.argv.slice(2);
  const config = require(path.join(ROOT, "apps_script", "environments.json"));
  const env = config[envName];
  if (!env) fail(`usage: deploy-netlify.js <${Object.keys(config).join("|")}>`);
  if (!env.netlify || !env.netlify.siteId) fail(`${envName} has no netlify.siteId`);

  console.log(`\n== ${envName}/netlify -> ${env.netlify.url || env.netlify.siteId}`);
  if (!backendUrlFor(envName, config)) {
    console.log(`::warning::${envName} has no backend deploymentId; Netlify deploy skipped (see docs/deployment.md)`);
    return;
  }

  const { outDir, url } = buildApp(envName);
  console.log(`built ${path.relative(ROOT, outDir)} (backend: ${url})`);

  const secret = proxySecret();
  if (!secret) console.log(`::warning::PROXY_SECRET is not set for '${envName}': keep the backend's REQUIRE_PROXY off (see docs/deployment.md)`);

  const hash = contentHash(outDir, secret);
  const force = process.env.NETLIFY_FORCE_DEPLOY === "1";
  if (!force && isUnchanged(await publishedTitle(env.netlify.siteId), hash)) {
    console.log(`unchanged (content:${hash} is already live): deploy skipped, saving 15 Netlify credits.`);
    console.log("Set NETLIFY_FORCE_DEPLOY=1 to deploy anyway.");
    return;
  }

  const sha = (process.env.GITHUB_SHA || "local").slice(0, 7);
  // Before the deploy: it uses the values set at that moment.
  if (secret) {
    netlify(["env:set", "PROXY_SECRET", secret, "--context", "production", "--force",
      "--site", env.netlify.siteId], outDir, secret);
  }
  const out = netlify(
    ["deploy", "--prod", "--no-build", "--json", "--dir", "app", "--functions", FUNCTIONS_DIR,
      "--site", env.netlify.siteId, "--message", deployMessage(envName, sha, hash)],
    outDir,
  );
  let live = env.netlify.url;
  try {
    const json = JSON.parse(out.slice(out.indexOf("{")));
    live = json.url || live;
    console.log(`deploy ${json.deploy_id}: ${json.deploy_url}`);
  } catch {
    // Older CLIs print text; the exit code already told us it worked.
  }
  console.log(`Done: ${envName} app live at ${live}`);
}

module.exports = { contentHash, deployMessage, isUnchanged, proxySecret, publishedTitle };

if (require.main === module) {
  main().catch((err) => fail(err.message));
}
