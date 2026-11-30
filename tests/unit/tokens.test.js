// Signed player tokens (apps_script/backend/tokens.js).
const crypto = require("crypto");
const { loadAppsScript } = require("../helpers/loadAppsScript");
const { Utilities, fakeCache, fakeProperties, Session } = require("../helpers/fakeAppsScript");

const KEY = "test-key-staging";
const env = loadAppsScript(
  ["apps_script/backend/tokens.js"],
  ["signToken", "verifyToken", "describeToken", "revokedMap", "isSignedToken", "constantTimeEquals", "setUpTokenKey"],
  { Utilities, Session, CacheService: fakeCache(), PropertiesService: fakeProperties() },
);
const { signToken, verifyToken, describeToken, revokedMap, isSignedToken, constantTimeEquals } = env;

const claims = { event: "bb26", group: "3B", slot: 1, issue: 1, expires: "2026-12-31" };
const ctx = (over = {}) => ({ key: KEY, eventId: "bb26", today: "2026-12-01", revoked: {}, ...over });
const b64url = (s) => Buffer.from(s, "utf8").toString("base64url");

describe("signToken", () => {
  test("v1.<base64url payload>.<first 16 bytes of HMAC-SHA256, base64url>", () => {
    const payload = b64url("bb26|3B|1|1|2026-12-31");
    const mac = crypto.createHmac("sha256", KEY).update(`v1.${payload}`).digest().subarray(0, 16).toString("base64url");
    expect(signToken(claims, KEY)).toBe(`v1.${payload}.${mac}`);
  });

  test("fits a small QR code (well under 100 characters)", () => {
    expect(signToken({ ...claims, group: "18D", issue: 12 }, KEY).length).toBeLessThan(80);
  });

  test.each([
    ["event", "BB 26"], ["group", "3b"], ["group", "A3"], ["slot", 3], ["issue", 0], ["expires", "31/12/2026"],
  ])("refuses a bad %s (%p)", (field, value) => {
    expect(() => signToken({ ...claims, [field]: value }, KEY)).toThrow(field);
  });

  test("refuses to sign without a key", () => {
    expect(() => signToken(claims, "")).toThrow("TOKEN_KEY");
  });
});

describe("verifyToken", () => {
  const token = signToken(claims, KEY);

  test("accepts its own token and returns the claims", () => {
    expect(verifyToken(token, ctx())).toEqual({
      claims: { event: "bb26", group: "3B", slot: 1, issue: 1, expires: "2026-12-31" },
    });
  });

  test("is valid through the whole expiry day, refused the day after", () => {
    expect(verifyToken(token, ctx({ today: "2026-12-31" })).claims).toBeDefined();
    expect(verifyToken(token, ctx({ today: "2027-01-01" })).error).toMatch(/expired/);
  });

  test("a token signed with another environment's key is refused", () => {
    expect(verifyToken(signToken(claims, "production-key"), ctx()).error).toMatch(/not valid/);
  });

  test("a changed payload (another group) is refused: the signature no longer matches", () => {
    const [v, , sig] = token.split(".");
    const forged = `${v}.${b64url("bb26|1A|1|1|2026-12-31")}.${sig}`;
    expect(verifyToken(forged, ctx()).error).toMatch(/not valid/);
  });

  test("a changed signature is refused", () => {
    const last = token.slice(-1) === "A" ? "B" : "A";
    expect(verifyToken(token.slice(0, -1) + last, ctx()).error).toMatch(/not valid/);
  });

  test.each([
    ["an old team name", "Anhyzer-Anvils"],
    ["empty", ""],
    ["another version", token.replace(/^v1/, "v2")],
    ["too few parts", "v1.abc"],
    ["a short signature", token.slice(0, -2)],
    ["a huge token", "v1." + "a".repeat(300) + ".abcdefghijklmnopqrstuv"],
    ["not a string", 42],
  ])("refuses %s", (_, bad) => {
    expect(verifyToken(bad, ctx()).error).toMatch(/not valid/);
  });

  test("a correctly signed payload with a bad field is refused", () => {
    // Sign the raw payload directly, bypassing signToken's field checks.
    const payload = b64url("bb26|3B|9|1|2026-12-31");
    const mac = crypto.createHmac("sha256", KEY).update(`v1.${payload}`).digest().subarray(0, 16).toString("base64url");
    expect(verifyToken(`v1.${payload}.${mac}`, ctx()).error).toMatch(/not valid/);
  });

  test("a token for another event is refused", () => {
    expect(verifyToken(token, ctx({ eventId: "fall27" })).error).toMatch(/different event/);
  });

  test("a revoked issue is refused; the re-issued one is accepted", () => {
    const revoked = { "3B|1": 2 };
    expect(verifyToken(token, ctx({ revoked })).error).toMatch(/replaced/);
    expect(verifyToken(signToken({ ...claims, issue: 2 }, KEY), ctx({ revoked })).claims.issue).toBe(2);
  });

  test("revoking one player doesn't affect their teammate", () => {
    const mate = signToken({ ...claims, slot: 2 }, KEY);
    expect(verifyToken(mate, ctx({ revoked: { "3B|1": 2 } })).claims.slot).toBe(2);
  });

  test("no key on the server is a configuration error, not the player's fault", () => {
    expect(verifyToken(token, ctx({ key: null }))).toMatchObject({ config: true });
  });
});

describe("helpers", () => {
  test("describeToken keeps who and which issue, never the signature", () => {
    const token = signToken({ ...claims, issue: 3 }, KEY);
    expect(describeToken(token)).toBe("v1 3B player 1 issue 3");
    expect(describeToken("Anhyzer-Anvils")).toBe("Anhyzer-Anvils");
  });

  test("isSignedToken", () => {
    expect(isSignedToken(signToken(claims, KEY))).toBe(true);
    expect(isSignedToken("Anhyzer-Anvils")).toBe(false);
    expect(isSignedToken(undefined)).toBe(false);
  });

  test("revokedMap keeps the highest issue per group + slot and skips junk rows", () => {
    expect(revokedMap([
      ["3B", 1, 2, "", ""], ["3b ", "1", 4, "", ""], ["3B", 2, 2, "", ""],
      ["", 1, 2], ["3B", 5, 2], ["3B", 1, "x"],
    ])).toEqual({ "3B|1": 4, "3B|2": 2 });
  });

  test("constantTimeEquals", () => {
    expect(constantTimeEquals("abc", "abc")).toBe(true);
    expect(constantTimeEquals("abc", "abd")).toBe(false);
    expect(constantTimeEquals("abc", "ab")).toBe(false);
  });

  test("setUpTokenKey creates a key once and never overwrites it", () => {
    const props = fakeProperties();
    const e = loadAppsScript(["apps_script/backend/tokens.js"], ["setUpTokenKey"], {
      Utilities, PropertiesService: props, console: { log() {} },
    });
    e.setUpTokenKey();
    const first = props.props.TOKEN_KEY;
    expect(first).toMatch(/^[0-9a-f-]{72}$/);
    e.setUpTokenKey();
    expect(props.props.TOKEN_KEY).toBe(first);
  });
});
