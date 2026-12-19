// The app's link reading (index.html, "BEGIN link-token" block): ?t= signed
// per-player links, with ?g= team-name links still working.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { loadAppsScript } = require("../helpers/loadAppsScript");
const { Utilities } = require("../helpers/fakeAppsScript");

const ROOT = path.join(__dirname, "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "app_files_for_netlify", "app", "index.html"), "utf8");

function loadBlock() {
  const m = HTML.match(/\/\/ BEGIN link-token[^\n]*\n([\s\S]*?)\/\/ END link-token/);
  if (!m) throw new Error("link-token block not found in index.html");
  const ctx = vm.createContext({ atob, URLSearchParams });
  return vm.runInContext(
    `${m[1]};({ SIGNED_TOKEN_FIELDS, decodeSignedToken, linkFor, linkFromSearch, startingHole })`,
    ctx,
  );
}

const app = loadBlock();
const backend = loadAppsScript(["apps_script/backend/tokens.js"], ["signToken", "TOKEN_FIELD_RULES"], { Utilities });
const KEY = "k".repeat(43);
const CLAIMS = { event: "bb26", group: "3B", slot: 1, issue: 1, expires: "2026-12-31" };
const sign = (over = {}) => backend.signToken({ ...CLAIMS, ...over }, KEY);
const LEGACY = { "Bramble-Boys": { group: "3B" }, "Birdie-Bandits": { group: "2D" } };

describe("decodeSignedToken", () => {
  test("reads a token the backend signed", () => {
    expect(app.decodeSignedToken(sign())).toEqual({ ...CLAIMS });
    expect(app.decodeSignedToken(sign({ group: "18D", slot: 2, issue: 7 }))).toMatchObject({ group: "18D", slot: 2, issue: 7 });
  });

  test("ignores the signature (the backend checks it)", () => {
    const [v, payload] = sign().split(".");
    expect(app.decodeSignedToken(`${v}.${payload}.${"A".repeat(22)}`)).toMatchObject({ group: "3B" });
  });

  const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
  const SIG = "A".repeat(22);
  test.each([
    ["a team name", "Bramble-Boys"],
    ["the wrong version", `v2.${b64("bb26|3B|1|1|2026-12-31")}.${SIG}`],
    ["bad base64", `v1.@@@.${SIG}`],
    ["base64 that isn't valid", `v1.A.${SIG}`],
    ["a missing field", `v1.${b64("bb26|3B|1|2026-12-31")}.${SIG}`],
    ["an extra field", `v1.${b64("bb26|3B|1|1|2026-12-31|x")}.${SIG}`],
    ["a bad group", `v1.${b64("bb26|B3|1|1|2026-12-31")}.${SIG}`],
    ["a bad slot", `v1.${b64("bb26|3B|3|1|2026-12-31")}.${SIG}`],
    ["a short signature", `v1.${b64("bb26|3B|1|1|2026-12-31")}.AAAA`],
    ["too many parts", `${sign()}.x`],
    ["an overlong token", `v1.${"A".repeat(200)}.${SIG}`],
    ["empty", ""],
    ["not a string", null],
  ])("refuses %s", (_, token) => {
    expect(app.decodeSignedToken(token)).toBeNull();
  });

  test("checks the same field rules as the backend", () => {
    const rules = (o) => Object.fromEntries(Object.entries(o).map(([k, r]) => [k, r.source]));
    expect(rules(app.SIGNED_TOKEN_FIELDS)).toEqual(rules(backend.TOKEN_FIELD_RULES));
  });
});

describe("linkFromSearch", () => {
  test("?t= gives the group and a label with the player", () => {
    const t = sign({ slot: 2 });
    expect(app.linkFromSearch(`?t=${t}`, LEGACY)).toEqual({ token: t, group: "3B", label: "Group 3B · Player 2" });
  });

  test("?g= team-name links still work", () => {
    expect(app.linkFromSearch("?g=Birdie-Bandits", LEGACY)).toEqual({ token: "Birdie-Bandits", group: "2D", label: "Birdie-Bandits" });
  });

  test("?t= wins over ?g=", () => {
    expect(app.linkFromSearch(`?g=Birdie-Bandits&t=${sign()}`, LEGACY).group).toBe("3B");
  });

  test("a bad ?t= is invalid, even with a good ?g=", () => {
    expect(app.linkFromSearch("?t=junk&g=Birdie-Bandits", LEGACY)).toBeNull();
  });

  test.each(["", "?g=", "?g=Nobody", "?g=constructor", "?g=__proto__", "?t="])("no valid link in %p", (search) => {
    expect(app.linkFromSearch(search, LEGACY)).toBeNull();
  });
});

describe("linkFor (the token kept in saved state)", () => {
  test("rebuilds the link from a saved token of either kind", () => {
    const t = sign();
    expect(app.linkFor(t, LEGACY).group).toBe("3B");
    expect(app.linkFor("Bramble-Boys", LEGACY).group).toBe("3B");
    expect(app.linkFor("", LEGACY)).toBeNull();
  });
});

describe("startingHole", () => {
  test.each([["1A", 0], ["3B", 2], ["18D", 17], ["19A", 0], ["0A", 0], ["X", 0]])("%s starts at index %i", (group, hole) => {
    expect(app.startingHole(group)).toBe(hole);
  });
});

describe("logStagingTestLink (backend helper for trying ?t= links on staging)", () => {
  const { fakeProperties, Session } = require("../helpers/fakeAppsScript");
  const load = (props) => loadAppsScript(
    ["apps_script/backend/environment.js", "apps_script/backend/tokens.js", "apps_script/backend/smoke_tests.js"],
    ["logStagingTestLink"],
    { Utilities, Session, PropertiesService: fakeProperties(props), console: { log() {} } },
  ).logStagingTestLink;
  const STAGING = { ENVIRONMENT: "staging", TOKEN_KEY: KEY, EVENT_ID: "bb26", APP_BASE_URL: "https://staging.example/" };

  test("makes a link the app reads as group 1A, player 1", () => {
    const link = load(STAGING)();
    expect(link).toMatch(/^https:\/\/staging\.example\/\?t=v1\./);
    expect(app.linkFromSearch(new URL(link).search, {})).toMatchObject({ group: "1A", label: "Group 1A · Player 1" });
  });

  test("refuses outside staging, and without the token setup", () => {
    expect(() => load({ ...STAGING, ENVIRONMENT: "production" })()).toThrow(/only made in staging/);
    expect(() => load({ ...STAGING, TOKEN_KEY: "" })()).toThrow(/setUpTokenKey/);
  });
});