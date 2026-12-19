// doPost end to end against a fake spreadsheet: reject-and-log validation.
// Responses: "ok" (recorded), "rejected" (logged to Review; the app stops
// retrying), "error" (server trouble; the app retries).
const fs = require("fs");
const path = require("path");
const { loadAppsScript } = require("../helpers/loadAppsScript");
const { Utilities, fakeCache, fakeProperties, Session } = require("../helpers/fakeAppsScript");

const ROOT = path.join(__dirname, "..", "..");

function fakeSpreadsheet({ rawScoresDown = false } = {}) {
  const sheets = {};
  const makeSheet = (name) => {
    const rows = [];
    // getRange(row, col, numRows, numCols) over the rows (1-based, like Sheets).
    const getRange = (r = 1, c = 1, nr = 1, nc = 1) => {
      const range = {
        getValues: () => Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => ((rows[r - 1 + i] || [])[c - 1 + j] ?? ""))),
        setValues: (v) => {
          v.forEach((vals, i) => {
            const row = rows[r - 1 + i] || (rows[r - 1 + i] = []);
            vals.forEach((x, j) => { row[c - 1 + j] = x; });
          });
          return range;
        },
        setBackground: () => range,
        setFontColor: () => range,
        setFontWeight: () => range,
      };
      return range;
    };
    return {
      rows,
      getRange,
      setFrozenRows: () => {},
      appendRow: (r) => {
        if (rawScoresDown && name === "Raw Scores") throw new Error("Sheets is unavailable");
        rows.push(r);
      },
      getDataRange: () => ({ getValues: () => rows.map((r) => r.slice()) }),
    };
  };
  return {
    sheets,
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
  };
}

// Script Properties for a staging-like backend; override per test.
const BASE_PROPS = { SPREADSHEET_ID: "sheet-id", TOKEN_KEY: "test-key", EVENT_ID: "bb26" };

function load(options = {}) {
  const ss = fakeSpreadsheet(options);
  const env = loadAppsScript(
    ["apps_script/backend/environment.js", "apps_script/backend/tokens.js", "apps_script/backend/proxy.js", "apps_script/backend/AppsScript_Code.js"],
    ["doPost", "MAX_SCORE", "COURSE_HOLES", "buildReviewRow", "safeCell", "validateSubmission", "signToken", "SCORE_HEADERS"],
    {
      PropertiesService: fakeProperties({ ...BASE_PROPS, ...(options.props || {}) }),
      CacheService: fakeCache(),
      Session,
      // Fixed "today" in the event's time zone, so the tests don't age.
      Utilities: { ...Utilities, formatDate: () => options.today || "2026-12-01" },
      SpreadsheetApp: { openById: () => ss },
      ContentService: {
        MimeType: { JSON: "json" },
        createTextOutput: (content) => ({ content, setMimeType() { return this; } }),
      },
      console: { log() {}, warn() {}, error() {} },
    },
  );
  const post = (payload) => {
    const contents = typeof payload === "string" ? payload : JSON.stringify(payload);
    return JSON.parse(env.doPost({ postData: { contents } }).content);
  };
  const rows = (name) => (ss.sheets[name] ? ss.sheets[name].rows.slice(1) : []);
  return { ...env, ss, post, rows };
}

const submission = (overrides = {}) => ({
  Tournament: "LKNITP Disc Bash 2026",
  Group: "1A",
  Token: "Anhyzer-Anvils",
  Players: "Alex & Sam",
  Hole: 1,
  Par: 3,
  Dist: 276,
  Score: 3,
  VsPar: 0,
  Timestamp: "2026-05-14T20:37:52.641Z",
  ...overrides,
});

// Raw Scores: [receivedAt, Tournament, Group, Players, Hole, Par, Dist, Score, VsPar, Token, Player]
// Review:     [receivedAt, Outcome, Group, Hole, Problems, Payload]

describe("doPost: accepted", () => {
  test("a valid submission is recorded and nothing goes to Review", () => {
    const { post, rows } = load();
    expect(post(submission())).toEqual({ status: "ok", message: "Score for hole 1 recorded" });
    expect(rows("Raw Scores")).toHaveLength(1);
    expect(rows("Raw Scores")[0].slice(1)).toEqual([
      "LKNITP Disc Bash 2026", "1A", "Alex & Sam", 1, 3, 276, 3, 0, "Anhyzer-Anvils", "",
    ]);
    expect(rows("Review")).toEqual([]);
  });

  test("Par, Dist and vs Par come from the course, not the phone", () => {
    const { post, rows, COURSE_HOLES } = load();
    const hole2 = COURSE_HOLES.find((h) => h.n === 2);
    post(submission({ Hole: "2", Par: 9, Dist: 1, Score: "5", VsPar: -99 }));
    const [row] = rows("Raw Scores");
    expect(row.slice(4, 9)).toEqual([2, hole2.par, hole2.dist, 5, 5 - hole2.par]);
  });

  test("a bad cosmetic field is stored blank, the score still counts, and Review notes it", () => {
    const { post, rows } = load();
    expect(post(submission({ Players: "<img src=x onerror=alert(1)>" })).status).toBe("ok");
    expect(rows("Raw Scores")[0][3]).toBeNull();
    const [review] = rows("Review");
    expect(review[1]).toBe("accepted, fields cleared");
    expect(review[4]).toBe("Players was not allowed and was stored blank");
  });
});

describe("doPost: rejected and logged", () => {
  test.each([
    ["an invalid token", { Token: "Not-A-Token" }, "Token"],
    ["a missing group", { Group: undefined }, "Group"],
    ["a malformed group", { Group: "1a" }, "Group"],
    ["a hole that isn't on the course", { Hole: 19 }, "Hole"],
    ["a fractional hole", { Hole: "1.5" }, "Hole"],
    ["a score of 0", { Score: 0 }, "Score"],
    ["a score above the app's maximum", { Score: 13 }, "Score"],
    ["a fractional score", { Score: "3.5" }, "Score"],
    ["a missing score", { Score: null }, "Score"],
  ])("%s", (_, overrides, field) => {
    const { post, rows } = load();
    const res = post(submission(overrides));
    expect(res.status).toBe("rejected");
    expect(res.errors.map((e) => e.field)).toContain(field);
    expect(rows("Raw Scores")).toEqual([]);
    const [review] = rows("Review");
    expect(review[1]).toBe("rejected");
    expect(review[4]).toContain(field);
  });

  test("an invalid token keeps its old message", () => {
    const { post } = load();
    expect(post(submission({ Token: "Not-A-Token" })).message).toBe("Invalid group token");
  });

  test("lists every bad scoring field at once", () => {
    const { post } = load();
    const res = post(submission({ Group: "", Hole: 0, Score: 99 }));
    expect(res.errors.map((e) => e.field)).toEqual(["Group", "Hole", "Score"]);
    expect(res.message).toMatch(/Group .*; Hole .*; Score /);
  });

  test.each(["not json", "42", "null"])("a body that isn't a JSON object (%p)", (body) => {
    const { post, rows } = load();
    expect(post(body).status).toBe("rejected");
    expect(rows("Review")[0][5]).toBe(body);
  });

  test("untrusted values can't become formulas in the Review sheet", () => {
    const { post, rows } = load();
    post(submission({ Group: "=IMPORTXML(\"http://x\",\"//a\")" }));
    const [review] = rows("Review");
    expect(review[2]).toBe("'=IMPORTXML(\"http://x\",\"//a\")");
  });

  test("the logged payload is capped", () => {
    const { post, rows } = load();
    post(submission({ Group: "x", Players: "a".repeat(5000) }));
    expect(rows("Review")[0][5].length).toBeLessThanOrEqual(1001);
  });
});

describe("doPost: server trouble", () => {
  test("a Sheets failure answers \"error\" so the app retries, and isn't logged as a rejection", () => {
    const { post, rows } = load({ rawScoresDown: true });
    expect(post(submission()).status).toBe("error");
    expect(rows("Review")).toEqual([]);
  });
});

describe("safeCell", () => {
  test.each([["=1+1", "'=1+1"], ["+1", "'+1"], ["-1", "'-1"], ["@A1", "'@A1"], ["1A", "1A"], [null, ""], [7, "7"]])(
    "%p -> %p",
    (input, expected) => {
      const { safeCell } = load();
      expect(safeCell(input)).toBe(expected);
    },
  );
});

test("MAX_SCORE matches the highest score the app lets players enter", () => {
  const html = fs.readFileSync(path.join(ROOT, "app_files_for_netlify", "app", "index.html"), "utf8");
  const m = html.match(/function changeScore[\s\S]*?Math\.min\(\s*(\d+)/);
  expect(m).not.toBeNull();
  expect(Number(m[1])).toBe(load().MAX_SCORE);
});

describe("doPost: signed player links (Phase 3)", () => {
  const claims = { event: "bb26", group: "3B", slot: 2, issue: 1, expires: "2026-12-31" };

  test("a valid v1 token is recorded with the token's group and player slot", () => {
    const { post, rows, signToken } = load();
    const token = signToken(claims, "test-key");
    expect(post(submission({ Token: token, Group: "1A" })).status).toBe("ok");
    const [row] = rows("Raw Scores");
    expect(row[2]).toBe("3B"); // from the token, not the body's "1A"
    expect(row[10]).toBe(2); // Player
  });

  test("Raw Scores stores the token's description, never the token itself", () => {
    const { post, rows, signToken } = load();
    const token = signToken(claims, "test-key");
    post(submission({ Token: token }));
    expect(rows("Raw Scores")[0][9]).toBe("v1 3B player 2 issue 1");
    expect(JSON.stringify(rows("Raw Scores"))).not.toContain(token.split(".")[2]);
  });

  test.each([
    ["signed with another key", { key: "other-key" }, /not valid/],
    ["expired", { today: "2027-01-01" }, /expired/],
    ["for another event", { props: { EVENT_ID: "fall27" } }, /different event/],
  ])("a token %s is rejected, logged without its signature, and shown to the player", (_, opts, message) => {
    const { post, rows, signToken } = load(opts);
    const token = signToken(claims, opts.key || "test-key");
    const res = post(submission({ Token: token }));
    expect(res.status).toBe("rejected");
    expect(res.message).toMatch(message);
    expect(rows("Raw Scores")).toEqual([]);
    expect(rows("Review")[0][5]).not.toContain(token.split(".")[2]);
  });

  test("a revoked issue is rejected (Revoked sheet)", () => {
    const { post, ss, signToken } = load();
    ss.insertSheet("Revoked").rows.push(["Group", "Slot", "Lowest Valid Issue"], ["3B", 2, 2]);
    expect(post(submission({ Token: signToken(claims, "test-key") })).message).toMatch(/replaced/);
  });

  test("no TOKEN_KEY on the server answers \"error\" (the app retries; a TD fixes the setup)", () => {
    const { post, signToken } = load({ props: { TOKEN_KEY: null } });
    expect(post(submission({ Token: signToken(claims, "test-key") })).status).toBe("error");
  });

  test("old team-name links still work while LEGACY_TOKENS isn't off", () => {
    const { post, rows } = load();
    expect(post(submission()).status).toBe("ok");
    expect(rows("Raw Scores")[0][10]).toBe("");
  });

  test("LEGACY_TOKENS off: old team-name links are rejected, v1 links still work", () => {
    const { post, signToken } = load({ props: { LEGACY_TOKENS: "off" } });
    expect(post(submission()).status).toBe("rejected");
    expect(post(submission({ Token: signToken(claims, "test-key") })).status).toBe("ok");
  });
});

describe("Raw Scores header from before Phase 3", () => {
  test("ensureSheets adds the missing Player header to an existing sheet", () => {
    const { post, ss, SCORE_HEADERS } = load();
    ss.insertSheet("Raw Scores").rows.push(SCORE_HEADERS.slice(0, 10));
    post(submission());
    expect(ss.sheets["Raw Scores"].rows[0]).toEqual(SCORE_HEADERS);
  });
});

describe("doPost: Netlify proxy secret", () => {
  const SECRET = "s".repeat(64);
  const ON = { REQUIRE_PROXY: "on", PROXY_SECRET: SECRET };
  const everything = (ss) => JSON.stringify(Object.values(ss.sheets).map((s) => s.rows));

  test("REQUIRE_PROXY on: accepted with the secret", () => {
    const { post, rows } = load({ props: ON });
    expect(post(submission({ ProxySecret: SECRET })).status).toBe("ok");
    expect(rows("Raw Scores")).toHaveLength(1);
  });

  test.each([
    ["no secret", submission()],
    ["a wrong secret", submission({ ProxySecret: "x".repeat(64) })],
    ["a secret that isn't a string", submission({ ProxySecret: [SECRET] })],
    ["a body that isn't JSON", "not json"],
    ["JSON null", "null"],
  ])("REQUIRE_PROXY on: %s is refused as \"error\" (phones retry) and nothing is written", (_, body) => {
    const { post, ss } = load({ props: ON });
    expect(post(body).status).toBe("error");
    expect(ss.sheets).toEqual({});
  });

  test("REQUIRE_PROXY on but no PROXY_SECRET set: refused, even with an empty secret", () => {
    const { post, ss } = load({ props: { REQUIRE_PROXY: "on" } });
    expect(post(submission({ ProxySecret: "" }))).toMatchObject({ status: "error", message: expect.stringContaining("PROXY_SECRET") });
    expect(ss.sheets).toEqual({});
  });

  test("REQUIRE_PROXY off (the default): accepted with, without or with a wrong secret", () => {
    const { post, rows } = load({ props: { PROXY_SECRET: SECRET } });
    expect(post(submission()).status).toBe("ok");
    expect(post(submission({ Hole: 2, ProxySecret: SECRET })).status).toBe("ok");
    expect(post(submission({ Hole: 3, ProxySecret: "wrong" })).status).toBe("ok");
    expect(rows("Raw Scores")).toHaveLength(3);
  });

  test.each([["on", ON], ["off", { PROXY_SECRET: SECRET }]])("the secret never reaches a sheet (REQUIRE_PROXY %s)", (_, props) => {
    const { post, rows, ss } = load({ props });
    post(submission({ ProxySecret: SECRET }));
    post(submission({ ProxySecret: SECRET, Score: 99 }));
    post(submission({ ProxySecret: SECRET, Token: "Not-A-Token" }));
    post(submission({ ProxySecret: SECRET, Players: "<b>" }));
    expect(rows("Review")).toHaveLength(3);
    expect(everything(ss)).not.toContain(SECRET);
    expect(everything(ss)).not.toContain("ProxySecret");
  });
});