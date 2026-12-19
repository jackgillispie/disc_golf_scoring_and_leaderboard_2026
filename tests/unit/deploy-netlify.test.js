// scripts/deploy-netlify.js: skip a deploy whose files are already live
// (each production deploy costs 15 of the free plan's 300 Netlify credits).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { contentHash, deployMessage, fingerprint, isUnchanged, proxySecret, publishedTitle, setProxySecret } = require("../../scripts/deploy-netlify");
const { buildApp } = require("../../scripts/build-app");

function tmpSite(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

describe("contentHash", () => {
  const files = { "app/index.html": "<html>1</html>", "app/robots.txt": "x", "netlify.toml": "[build]" };

  test("is the same for the same files, in any creation order", () => {
    const a = tmpSite(files);
    const b = tmpSite(Object.fromEntries(Object.entries(files).reverse()));
    expect(contentHash(a)).toBe(contentHash(b));
    expect(contentHash(a)).toMatch(/^[0-9a-f]{12}$/);
  });

  test("changes when a file's content changes", () => {
    expect(contentHash(tmpSite(files))).not.toBe(contentHash(tmpSite({ ...files, "app/index.html": "<html>2</html>" })));
  });

  test("changes when a file is renamed or added", () => {
    const base = contentHash(tmpSite(files));
    const { "app/robots.txt": robots, ...rest } = files;
    expect(contentHash(tmpSite({ ...rest, "app/robots2.txt": robots }))).not.toBe(base);
    expect(contentHash(tmpSite({ ...files, "app/new.css": "" }))).not.toBe(base);
  });
});

describe("proxy secret", () => {
  const SECRET = "a1".repeat(32);

  test("a new secret changes the hash, so the deploy isn't skipped", () => {
    const dir = tmpSite({ "app/index.html": "x" });
    expect(contentHash(dir, SECRET)).not.toBe(contentHash(dir));
    expect(contentHash(dir, SECRET)).not.toBe(contentHash(dir, "b2".repeat(32)));
  });

  test("is optional, and trimmed", () => {
    expect(proxySecret({})).toBe("");
    expect(proxySecret({ PROXY_SECRET: ` ${SECRET}\n` })).toBe(SECRET);
  });

  test.each(["too-short", "-".repeat(40), `${SECRET} & calc`])("refuses %p without printing it", (bad) => {
    expect(() => proxySecret({ PROXY_SECRET: bad })).toThrow(/at least 32 letters and digits/);
  });
});

describe("isUnchanged / deployMessage", () => {
  test("a published deploy carrying the same hash is unchanged", () => {
    expect(isUnchanged(deployMessage("staging", "58f553c", "abc123def456"), "abc123def456")).toBe(true);
  });

  test.each([
    ["another hash", "staging 58f553c content:000000000000"],
    ["a deploy from before hashes were recorded", "production 6727705"],
    ["no published deploy", null],
    ["a hash that only starts the same", "staging x content:abc123def4567"],
  ])("%s means deploy", (_, title) => {
    expect(isUnchanged(title, "abc123def456")).toBe(false);
  });
});

describe("publishedTitle", () => {
  const ok = (body) => async () => ({ ok: true, json: async () => body });

  test("reads the published deploy's message from the Netlify API with the token", async () => {
    const calls = [];
    const fetchFn = async (url, opts) => {
      calls.push([url, opts.headers.Authorization]);
      return { ok: true, json: async () => ({ published_deploy: { title: "staging abc content:123" } }) };
    };
    expect(await publishedTitle("site-1", "tok", fetchFn)).toBe("staging abc content:123");
    expect(calls).toEqual([["https://api.netlify.com/api/v1/sites/site-1", "Bearer tok"]]);
  });

  test.each([
    ["no token (local netlify login)", "", ok({})],
    ["an API error", "tok", async () => ({ ok: false })],
    ["a network failure", "tok", async () => { throw new Error("offline"); }],
    ["no published deploy yet", "tok", ok({ published_deploy: null })],
  ])("returns null (so the deploy goes ahead) on %s", async (_, token, fetchFn) => {
    expect(await publishedTitle("site-1", token, fetchFn)).toBeNull();
  });
});

describe("build-app", () => {
  test("never copies dot-files or dot-folders (e.g. app/.netlify, netlify dev's local database)", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "build-"));
    buildApp("staging", out);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? [e.name, ...walk(path.join(d, e.name))] : [e.name]));
    const names = walk(path.join(out, "app"));
    expect(names).toContain("index.html");
    expect(names.filter((n) => n.startsWith("."))).toEqual([]);
  });
});

describe("PROXY_SECRET never printed", () => {
  const SECRET = "c3".repeat(20);
  const { loadAppsScript } = require("../helpers/loadAppsScript");
  const { Utilities } = require("../helpers/fakeAppsScript");

  test("fingerprint is 8 hex characters, not the secret, and matches the backend's", () => {
    const { secretFingerprint } = loadAppsScript(["apps_script/backend/proxy.js"], ["secretFingerprint"], { Utilities });
    expect(fingerprint(SECRET)).toMatch(/^[0-9a-f]{8}$/);
    expect(SECRET).not.toContain(fingerprint(SECRET));
    expect(secretFingerprint(SECRET)).toBe(fingerprint(SECRET));
    expect(fingerprint("d4".repeat(20))).not.toBe(fingerprint(SECRET));
  });

  test("showProxySecretFingerprint prints the backend's fingerprint, never the secret", () => {
    const { fakeProperties } = require("../helpers/fakeAppsScript");
    const logged = [];
    const load = (props) => loadAppsScript(["apps_script/backend/proxy.js"], ["showProxySecretFingerprint"],
      { Utilities, PropertiesService: fakeProperties(props), console: { log: (l) => logged.push(l) } }).showProxySecretFingerprint;
    expect(load({ PROXY_SECRET: ` ${SECRET}\n` })()).toBe(`PROXY_SECRET fingerprint ${fingerprint(SECRET)}`);
    expect(load({})()).toBe("PROXY_SECRET is not set");
    expect(logged.join("\n")).not.toContain(SECRET);
  });

  test("the deploy script passes no secret to the netlify CLI (it would be on the command line and in the log)", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "scripts", "deploy-netlify.js"), "utf8");
    expect(src).not.toMatch(/["'`]env:set["'`]/);
    expect(src).not.toMatch(/netlify\([^)]*secret/);
  });
});

describe("setProxySecret (Netlify API)", () => {
  const SECRET = "e5".repeat(20);
  const SITE = { id: "site-1", account_slug: "acct" };

  // Answers each request from `routes` ("METHOD path-without-query" -> status)
  // and records it.
  function fakeApi(routes) {
    const calls = [];
    const fetchFn = async (url, opts = {}) => {
      const method = opts.method || "GET";
      const route = `${method} ${new URL(url).pathname.replace("/api/v1", "")}`;
      calls.push({ route, url, auth: opts.headers.Authorization, body: opts.body && JSON.parse(opts.body) });
      if (route === "GET /sites/site-1") return { ok: true, status: 200, json: async () => SITE };
      const status = routes[route] || 500;
      return { ok: status < 300, status, json: async () => ({ msg: `echo ${SECRET}` }) };
    };
    return { calls, fetchFn };
  }

  test("updates an existing variable's production value", async () => {
    const { calls, fetchFn } = fakeApi({ "GET /accounts/acct/env/PROXY_SECRET": 200, "PATCH /accounts/acct/env/PROXY_SECRET": 201 });
    await setProxySecret("site-1", SECRET, "tok", fetchFn);
    expect(calls.map((c) => c.route)).toEqual(["GET /sites/site-1", "GET /accounts/acct/env/PROXY_SECRET", "PATCH /accounts/acct/env/PROXY_SECRET"]);
    expect(calls[2].body).toEqual({ context: "production", value: SECRET });
    expect(calls.every((c) => c.auth === "Bearer tok")).toBe(true);
    expect(calls.slice(1).every((c) => c.url.endsWith("?site_id=site-1"))).toBe(true);
  });

  test("creates the variable when the site doesn't have it yet", async () => {
    const { calls, fetchFn } = fakeApi({ "GET /accounts/acct/env/PROXY_SECRET": 404, "POST /accounts/acct/env": 201 });
    await setProxySecret("site-1", SECRET, "tok", fetchFn);
    expect(calls[2].route).toBe("POST /accounts/acct/env");
    expect(calls[2].body).toEqual([{ key: "PROXY_SECRET", values: [{ context: "production", value: SECRET }] }]);
  });

  test("the secret is only ever in a request body, never in a URL", async () => {
    const { calls, fetchFn } = fakeApi({ "GET /accounts/acct/env/PROXY_SECRET": 404, "POST /accounts/acct/env": 201 });
    await setProxySecret("site-1", SECRET, "tok", fetchFn);
    expect(calls.some((c) => c.url.includes(SECRET))).toBe(false);
  });

  test.each([
    ["reading fails", { "GET /accounts/acct/env/PROXY_SECRET": 403 }, /reading PROXY_SECRET failed \(HTTP 403\)/],
    ["updating fails", { "GET /accounts/acct/env/PROXY_SECRET": 200, "PATCH /accounts/acct/env/PROXY_SECRET": 422 }, /updating PROXY_SECRET failed \(HTTP 422\)/],
    ["creating fails", { "GET /accounts/acct/env/PROXY_SECRET": 404, "POST /accounts/acct/env": 422 }, /creating PROXY_SECRET failed \(HTTP 422\)/],
  ])("throws when %s, without the secret or the response body in the message", async (_, routes, message) => {
    const { fetchFn } = fakeApi(routes);
    const err = await setProxySecret("site-1", SECRET, "tok", fetchFn).catch((e) => e);
    expect(err.message).toMatch(message);
    expect(err.message).not.toContain(SECRET);
  });

  test("needs an API token (a local `netlify login` isn't enough)", async () => {
    await expect(setProxySecret("site-1", SECRET, "", fakeApi({}).fetchFn)).rejects.toThrow(/NETLIFY_AUTH_TOKEN/);
  });
});