// Tests for the failure modes in recommendations.md §C that this repo
// handles (see docs/failure-modes.md for the full list and status).
const fs = require("fs");
const path = require("path");
const { loadAppsScript } = require("../helpers/loadAppsScript");

const ROOT = path.join(__dirname, "..", "..");
const APP = fs.readFileSync(path.join(ROOT, "app_files_for_netlify", "app", "index.html"), "utf8");

function fakeSheet(values) {
  const protections = [];
  return {
    protections,
    getDataRange: () => ({ getValues: () => values.map((r) => r.slice()) }),
    getProtections: () => protections,
    protect() {
      const p = { description: null, warningOnly: false };
      p.setDescription = (d) => { p.description = d; return p; };
      p.setWarningOnly = (w) => { p.warningOnly = w; return p; };
      protections.push(p);
      return p;
    },
  };
}

function load(sheets) {
  const ss = { getSheetByName: (n) => sheets[n] || null };
  const env = loadAppsScript(
    ["apps_script/backend/AppsScript_Code.js"],
    ["headerMismatch", "readScoreSheets", "protectRecordSheets", "SCORE_HEADERS", "CORRECTION_HEADERS"],
    { SpreadsheetApp: { ProtectionType: { SHEET: "SHEET" } } },
  );
  return { ...env, ss };
}

const { SCORE_HEADERS, CORRECTION_HEADERS, headerMismatch } = load({});
const scoreRow = ["2026-05-14T20:00:00Z", "T", "1A", "P", 1, 3, 276, 3, 0, "tok"];

describe("#18 sheet columns moved or edited by hand", () => {
  test("the expected headers pass", () => {
    expect(headerMismatch("Raw Scores", SCORE_HEADERS, SCORE_HEADERS)).toBeNull();
  });

  test("extra columns to the right and case/space differences are fine", () => {
    const actual = SCORE_HEADERS.map((h) => ` ${h.toUpperCase()} `).concat(["TD notes"]);
    expect(headerMismatch("Raw Scores", actual, SCORE_HEADERS)).toBeNull();
  });

  test("an inserted column names the column, what was found and what's expected", () => {
    const actual = [...SCORE_HEADERS.slice(0, 3), "Notes", ...SCORE_HEADERS.slice(3)];
    const msg = headerMismatch("Raw Scores", actual, SCORE_HEADERS);
    expect(msg).toMatch(/"Raw Scores" sheet's columns changed \(column 4 is "Notes", expected "Players"\)/);
    expect(msg).toContain(SCORE_HEADERS.join(" | "));
  });

  test("a deleted column is caught too", () => {
    expect(headerMismatch("Raw Scores", SCORE_HEADERS.slice(0, 9), SCORE_HEADERS)).toMatch(/column 10 is ""/);
  });

  test("readScoreSheets returns the rows when both layouts are intact", () => {
    const { readScoreSheets, ss } = load({
      "Raw Scores": fakeSheet([SCORE_HEADERS, scoreRow]),
      Corrections: fakeSheet([CORRECTION_HEADERS]),
    });
    expect(readScoreSheets(ss)).toEqual({ rows: [scoreRow], corrections: [] });
  });

  test("readScoreSheets throws (so the leaderboard isn't rebuilt wrong) if Raw Scores moved", () => {
    const moved = [...SCORE_HEADERS];
    [moved[4], moved[7]] = [moved[7], moved[4]]; // Hole <-> Score
    const { readScoreSheets, ss } = load({
      "Raw Scores": fakeSheet([moved, scoreRow]),
      Corrections: fakeSheet([CORRECTION_HEADERS]),
    });
    expect(() => readScoreSheets(ss)).toThrow(/Raw Scores.*column 5 is "Score", expected "Hole"/);
  });

  test("readScoreSheets checks Corrections as well", () => {
    const { readScoreSheets, ss } = load({
      "Raw Scores": fakeSheet([SCORE_HEADERS]),
      Corrections: fakeSheet([["Timestamp", "Hole", "Group", "Score", "Previous Score"]]),
    });
    expect(() => readScoreSheets(ss)).toThrow(/Corrections/);
  });

  test("record sheets get a warning-only protection, added once", () => {
    const sheets = { "Raw Scores": fakeSheet([]), Corrections: fakeSheet([]), Review: fakeSheet([]) };
    const { protectRecordSheets, ss } = load(sheets);
    protectRecordSheets(ss);
    protectRecordSheets(ss);
    for (const sheet of Object.values(sheets)) {
      expect(sheet.protections).toHaveLength(1);
      expect(sheet.protections[0].warningOnly).toBe(true);
    }
  });

  test("a missing record sheet is skipped", () => {
    const { protectRecordSheets, ss } = load({ "Raw Scores": fakeSheet([]) });
    expect(() => protectRecordSheets(ss)).not.toThrow();
  });
});

describe("#17 one rebuild or correction at a time", () => {
  function loadLock(free) {
    const log = [];
    const lock = {
      tryLock: (ms) => { log.push(`try ${ms}`); return free; },
      releaseLock: () => log.push("release"),
    };
    const env = loadAppsScript(["apps_script/backend/AppsScript_Code.js"], ["withScriptLock", "SKIPPED"], {
      LockService: { getScriptLock: () => lock },
    });
    return { ...env, log };
  }

  test("runs fn under the lock and returns its result", () => {
    const { withScriptLock, log } = loadLock(true);
    expect(withScriptLock(30000, () => { log.push("fn"); return 42; })).toBe(42);
    expect(log).toEqual(["try 30000", "fn", "release"]);
  });

  test("releases the lock even if fn throws", () => {
    const { withScriptLock, log } = loadLock(true);
    expect(() => withScriptLock(0, () => { throw new Error("boom"); })).toThrow("boom");
    expect(log).toEqual(["try 0", "release"]);
  });

  test("returns SKIPPED, without running fn, when the lock is busy", () => {
    const { withScriptLock, SKIPPED, log } = loadLock(false);
    expect(withScriptLock(0, () => log.push("fn"))).toBe(SKIPPED);
    expect(log).toEqual(["try 0"]);
  });
});

// The app is one HTML file with no DOM test harness yet, so these are
// static checks that keep the fixes from being undone.
describe("app (index.html) resilience", () => {
  const script = APP.slice(APP.indexOf("<script"));

  test("#5 every localStorage call goes through the `store` wrapper (which falls back to memory)", () => {
    const wrapperStart = script.indexOf("const store = {");
    const wrapperEnd = script.indexOf("function loadSavedState");
    expect(wrapperStart).toBeGreaterThan(-1);
    const outside = script.slice(0, wrapperStart) + script.slice(wrapperEnd);
    expect(outside.match(/localStorage\.\w+\(/g)).toBeNull();
  });

  test("#5 a corrupt saved state is discarded instead of crashing the app", () => {
    expect(script).toMatch(/game_state_cache = loadSavedState\(\)/);
    expect(script).not.toMatch(/S = JSON\.parse\(store\.getItem/);
  });

  test("#1 pending holes retry when the phone comes back online and on a timer", () => {
    expect(script).toMatch(/addEventListener\("online"/);
    expect(script).toMatch(/setInterval\([\s\S]{0,200}processQueue\(\)/);
  });

  test("#3 retries back off with jitter", () => {
    expect(script).toMatch(/backoff \* \(0\.5 \+ Math\.random\(\)\)/);
  });

  test("an error during a sync can't leave the queue locked", () => {
    expect(script).toMatch(/finally \{\s*globalThis\.active_syncing = false;/);
  });
});

describe("missingHeaders (columns added later, e.g. Player)", () => {
  const { missingHeaders } = loadAppsScript(["apps_script/backend/AppsScript_Code.js"], ["missingHeaders"]);
  const expected = ["A", "B", "C"];

  test("fills trailing blank headers", () => {
    expect(missingHeaders(["A", "B", ""], expected)).toEqual({ col: 3, values: ["C"] });
    expect(missingHeaders(["A", "", ""], expected)).toEqual({ col: 2, values: ["B", "C"] });
  });

  test("leaves a complete header alone", () => {
    expect(missingHeaders(["A", "B", "C"], expected)).toBeNull();
  });

  test("never writes over a header someone changed (a gap before a filled cell)", () => {
    expect(missingHeaders(["A", "", "Notes"], expected)).toBeNull();
  });
});
