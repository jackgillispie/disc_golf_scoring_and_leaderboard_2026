// doPost end to end against a fake spreadsheet: reject-and-log validation.
// Responses: "ok" (recorded), "rejected" (logged to Review; the app stops
// retrying), "error" (server trouble; the app retries).
const fs = require("fs");
const path = require("path");
const { loadAppsScript } = require("../helpers/loadAppsScript");

const ROOT = path.join(__dirname, "..", "..");

function fakeSpreadsheet({ rawScoresDown = false } = {}) {
  const sheets = {};
  const makeSheet = (name) => {
    const rows = [];
    const range = {
      setValues: (v) => { rows.splice(0, v.length, ...v.map((r) => r.slice())); return range; },
      setBackground: () => range,
      setFontColor: () => range,
      setFontWeight: () => range,
    };
    return {
      rows,
      getRange: () => range,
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

function load(options) {
  const ss = fakeSpreadsheet(options);
  const env = loadAppsScript(
    ["apps_script/backend/environment.js", "apps_script/backend/AppsScript_Code.js"],
    ["doPost", "MAX_SCORE", "COURSE_HOLES", "buildReviewRow", "safeCell", "validateSubmission"],
    {
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => "sheet-id" }) },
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

// Raw Scores: [receivedAt, Tournament, Group, Players, Hole, Par, Dist, Score, VsPar, Token]
// Review:     [receivedAt, Outcome, Group, Hole, Problems, Payload]

describe("doPost: accepted", () => {
  test("a valid submission is recorded and nothing goes to Review", () => {
    const { post, rows } = load();
    expect(post(submission())).toEqual({ status: "ok", message: "Score for hole 1 recorded" });
    expect(rows("Raw Scores")).toHaveLength(1);
    expect(rows("Raw Scores")[0].slice(1)).toEqual([
      "LKNITP Disc Bash 2026", "1A", "Alex & Sam", 1, 3, 276, 3, 0, "Anhyzer-Anvils",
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
