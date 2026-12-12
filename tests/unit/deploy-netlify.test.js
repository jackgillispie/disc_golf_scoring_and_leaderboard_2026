// scripts/deploy-netlify.js: skip a deploy whose files are already live
// (each production deploy costs 15 of the free plan's 300 Netlify credits).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { contentHash, deployMessage, isUnchanged, proxySecret, publishedTitle } = require("../../scripts/deploy-netlify");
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
