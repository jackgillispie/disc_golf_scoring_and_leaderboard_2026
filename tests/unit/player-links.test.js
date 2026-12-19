// TD Tools player links (apps_script/backend/player_links.js): two signed
// links per group, QR sheet, and re-issuing one player's link.
const { loadAppsScript } = require("../helpers/loadAppsScript");
const { Utilities, fakeCache, fakeProperties, Session } = require("../helpers/fakeAppsScript");

const FILES = ["apps_script/backend/environment.js", "apps_script/backend/tokens.js",
  "apps_script/backend/AppsScript_Code.js", "apps_script/backend/player_links.js"];
const NAMES = ["EVENT_GROUPS", "dayAfter", "currentIssue", "buildPlayerLinks", "parsePlayerChoice", "reissueRow",
  "playerLabel", "qrSheetRows", "verifyToken", "revokedMap", "populateGroupTokens", "createQRCodes",
  "reissuePlayerLink", "SHEET_PLAYER_LINKS", "SHEET_QR_CODES", "SHEET_REVOKED", "PLAYER_LINK_HEADERS"];

const KEY = "k".repeat(43);
const PROPS = { TOKEN_KEY: KEY, EVENT_ID: "bb26", EVENT_DATE: "2026-05-16", APP_BASE_URL: "https://staging.example/" };
const SETTINGS = { key: KEY, eventId: "bb26", expires: "2026-05-17", baseUrl: "staging.example", revoked: {} };

// A sheet as a 2-D array that grows as cells are written.
function fakeSheet(name, initial = []) {
  const rows = initial.map((r) => r.slice());
  const sheet = {
    name, rows, hidden: false, rowHeights: {}, columnWidths: null,
    getRange(r, c, nr = 1, nc = 1) {
      return {
        setValues(values) {
          values.forEach((v, i) => { rows[r - 1 + i] = rows[r - 1 + i] || []; v.forEach((x, j) => { rows[r - 1 + i][c - 1 + j] = x; }); });
          return this;
        },
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rows[r - 1 + i] || [])[c - 1 + j] ?? "")),
        clearContent() { for (let i = 0; i < nr; i++) if (rows[r - 1 + i]) for (let j = 0; j < nc; j++) rows[r - 1 + i][c - 1 + j] = ""; return this; },
        setBackground() { return this; }, setFontColor() { return this; }, setFontWeight() { return this; },
      };
    },
    getDataRange: () => ({ getValues: () => rows.map((r) => r.slice()) }),
    getLastRow: () => rows.length,
    getLastColumn: () => Math.max(0, ...rows.map((r) => r.length)),
    appendRow(r) { rows.push(r.slice()); },
    clear() { rows.length = 0; },
    setFrozenRows() {},
    hideSheet() { sheet.hidden = true; },
    setRowHeight(r, px) { sheet.rowHeights[r] = px; },
    setColumnWidths(c, n, px) { sheet.columnWidths = [c, n, px]; },
  };
  return sheet;
}

function fakeSpreadsheet(sheets = {}) {
  return {
    sheets,
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = fakeSheet(n)),
  };
}

// ui answers: prompts in order (null = Cancel), then the YES/NO confirm.
function fakeUi({ prompts = [], confirm = "YES" } = {}) {
  const alerts = [];
  const queue = prompts.slice();
  return {
    alerts,
    ButtonSet: { OK_CANCEL: "OK_CANCEL", YES_NO: "YES_NO", OK: "OK" },
    Button: { OK: "OK", CANCEL: "CANCEL", YES: "YES", NO: "NO" },
    prompt() {
      const a = queue.shift();
      return { getSelectedButton: () => (a === null || a === undefined ? "CANCEL" : "OK"), getResponseText: () => a || "" };
    },
    alert(...args) {
      alerts.push(args.filter((a) => typeof a === "string" && !["YES_NO", "OK"].includes(a)).join("\n"));
      return args.includes("YES_NO") ? confirm : "OK";
    },
  };
}

function load({ props = PROPS, ss = fakeSpreadsheet(), ui = fakeUi() } = {}) {
  const cache = fakeCache();
  cache.store.revoked = JSON.stringify({ stale: 1 });
  const env = loadAppsScript(FILES, NAMES, {
    Utilities, Session, CacheService: cache, PropertiesService: fakeProperties(props),
    SpreadsheetApp: { getUi: () => ui, openById: () => ss, getActiveSpreadsheet: () => ss },
    console: { log() {}, warn() {} },
  });
  return { ...env, ss, ui, cache };
}

const app = load();
const tokenOf = (link) => link.split("?t=")[1];
const verify = (link, revoked = {}) =>
  app.verifyToken(tokenOf(link), { key: KEY, eventId: "bb26", today: "2026-05-16", revoked });

describe("buildPlayerLinks", () => {
  const links = app.buildPlayerLinks(SETTINGS);

  test("two links per group, 1A to 18D (144)", () => {
    expect(app.EVENT_GROUPS).toHaveLength(72);
    expect(app.EVENT_GROUPS.slice(0, 5)).toEqual(["1A", "1B", "1C", "1D", "2A"]);
    expect(app.EVENT_GROUPS[71]).toBe("18D");
    expect(links).toHaveLength(144);
    expect(links.slice(0, 2).map((p) => [p.group, p.slot])).toEqual([["1A", 1], ["1A", 2]]);
  });

  test("every link is a v1 token the backend accepts, for that group and player", () => {
    for (const p of links) {
      expect(p.link.startsWith("https://staging.example/?t=v1.")).toBe(true);
      expect(verify(p.link).claims).toEqual({ event: "bb26", group: p.group, slot: p.slot, issue: 1, expires: "2026-05-17" });
    }
    expect(new Set(links.map((p) => p.link)).size).toBe(144);
  });

  test("is the same every time (re-running Generate doesn't change printed links)", () => {
    expect(app.buildPlayerLinks(SETTINGS)).toEqual(links);
  });

  test("uses a re-issued player's current issue, and only theirs changes", () => {
    const after = app.buildPlayerLinks({ ...SETTINGS, revoked: { "3B|2": 3 } });
    const changed = after.filter((p, i) => p.link !== links[i].link);
    expect(changed.map((p) => [p.group, p.slot, p.issue])).toEqual([["3B", 2, 3]]);
  });

  test("a link from a staging key or another event is refused", () => {
    const other = app.buildPlayerLinks({ ...SETTINGS, key: "z".repeat(43) })[0];
    expect(verify(other.link).error).toMatch(/not valid/);
    const otherEvent = app.buildPlayerLinks({ ...SETTINGS, eventId: "spring27" })[0];
    expect(verify(otherEvent.link).error).toMatch(/different event/);
  });

  test("links fit a small QR code (about 95 characters)", () => {
    for (const p of links) expect(p.link.length).toBeLessThan(110);
  });
});

describe("dayAfter (links expire the day after EVENT_DATE)", () => {
  test.each([["2026-05-16", "2026-05-17"], ["2026-05-31", "2026-06-01"], ["2026-12-31", "2027-01-01"], ["2028-02-28", "2028-02-29"]])(
    "%s -> %s", (d, next) => expect(app.dayAfter(d)).toBe(next));

  test.each(["16/05/2026", "2026-5-16", "2026-02-30", "", undefined])("refuses %p", (d) => {
    expect(() => app.dayAfter(d)).toThrow(/EVENT_DATE/);
  });
});

describe("parsePlayerChoice", () => {
  test("accepts any case and spaces", () => {
    expect(app.parsePlayerChoice(" 3b ", " 2 ")).toEqual({ group: "3B", slot: 2 });
  });

  test.each([["19A", "1", /not a group/], ["3E", "1", /not a group/], ["", "1", /not a group/], ["3B", "3", /1 or 2/], ["3B", "", /1 or 2/]])(
    "%p player %p -> error", (g, s, msg) => expect(app.parsePlayerChoice(g, s).error).toMatch(msg));
});

describe("reissueRow", () => {
  test("bumps the player's issue, which revokes every older link of theirs", () => {
    const old = app.buildPlayerLinks(SETTINGS).find((p) => p.group === "3B" && p.slot === 1);
    const row = app.reissueRow({}, "3B", 1, "2026-05-16T10:00:00Z", "lost phone");
    expect(row).toEqual(["3B", 1, 2, "2026-05-16T10:00:00Z", "lost phone"]);

    const revoked = app.revokedMap([row]);
    expect(verify(old.link, revoked).error).toMatch(/replaced/);
    const fresh = app.buildPlayerLinks({ ...SETTINGS, revoked }).find((p) => p.group === "3B" && p.slot === 1);
    expect(verify(fresh.link, revoked).claims.issue).toBe(2);
    // the teammate's link is untouched
    const mate = app.buildPlayerLinks(SETTINGS).find((p) => p.group === "3B" && p.slot === 2);
    expect(verify(mate.link, revoked).claims).toBeTruthy();
  });

  test("a second re-issue goes one higher", () => {
    expect(app.reissueRow({ "3B|1": 2 }, "3B", 1, "t")[2]).toBe(3);
  });
});

describe("qrSheetRows", () => {
  test("a row of two QR images, then a row of labels, per group", () => {
    const links = app.buildPlayerLinks(SETTINGS, ["3B"]);
    const rows = app.qrSheetRows(links);
    expect(rows).toHaveLength(2);
    expect(rows[0][0]).toBe(`=IMAGE("https://quickchart.io/qr?text=" & ENCODEURL("${links[0].link}"))`);
    expect(rows[1]).toEqual(["3B · Player 1", "3B · Player 2"]);
    expect(app.qrSheetRows(app.buildPlayerLinks(SETTINGS))).toHaveLength(144);
  });

  test("labels show the issue once a link was re-issued", () => {
    expect(app.playerLabel({ group: "3B", slot: 1, issue: 2 })).toBe("3B · Player 1 · issue 2");
  });
});

describe("TD Tools: Generate player links / Create QR codes", () => {
  test("Generate writes all 144 links to the Player Links tab", () => {
    const env = load();
    env.populateGroupTokens();
    const rows = env.ss.sheets[env.SHEET_PLAYER_LINKS].rows;
    expect(rows[0]).toEqual(env.PLAYER_LINK_HEADERS);
    expect(rows).toHaveLength(145);
    expect(rows[1].slice(0, 3)).toEqual(["1A", 1, 1]);
    expect(rows[1][4]).toBe("2026-05-17");
    expect(env.ui.alerts[0]).toMatch(/144 links/);
  });

  test("re-running Generate replaces the rows, not appends", () => {
    const env = load();
    env.populateGroupTokens();
    env.populateGroupTokens();
    expect(env.ss.sheets[env.SHEET_PLAYER_LINKS].rows).toHaveLength(145);
  });

  test("Create QR codes fills the QR Codes tab and sizes the image rows", () => {
    const env = load({ ss: fakeSpreadsheet({ "QR Codes": fakeSheet("QR Codes", Array(300).fill(["old", "old", "old"])) }) });
    env.createQRCodes();
    const qr = env.ss.sheets[env.SHEET_QR_CODES];
    expect(qr.rows).toHaveLength(144); // the old 300 rows are cleared
    expect(qr.rows[0][0]).toMatch(/^=IMAGE\(/);
    expect(qr.rowHeights[1]).toBe(250);
    expect(qr.rowHeights[2]).toBeUndefined();
  });

  test.each([["TOKEN_KEY", /setUpTokenKey/], ["EVENT_ID", /EVENT_ID/], ["EVENT_DATE", /EVENT_DATE/], ["APP_BASE_URL", /APP_BASE_URL/]])(
    "stops with a clear message when %s is missing", (prop, msg) => {
      const env = load({ props: { ...PROPS, [prop]: "" } });
      expect(() => env.populateGroupTokens()).toThrow(msg);
      expect(env.ss.sheets[env.SHEET_PLAYER_LINKS]).toBeUndefined();
    });
});

describe("TD Tools: Re-issue a player link", () => {
  test("adds a Revoked row, clears the cache, refreshes both tabs and shows the new link", () => {
    const env = load({ ui: fakeUi({ prompts: ["3b", "2"] }) });
    env.reissuePlayerLink();
    const revoked = env.ss.sheets[env.SHEET_REVOKED];
    expect(revoked.hidden).toBe(true);
    expect(revoked.rows.slice(1).map((r) => r.slice(0, 3))).toEqual([["3B", 2, 2]]);
    expect(env.cache.store.revoked).toBeUndefined();

    const links = env.ss.sheets[env.SHEET_PLAYER_LINKS].rows.slice(1);
    const row = links.find((r) => r[0] === "3B" && r[1] === 2);
    expect(row[2]).toBe(2);
    expect(env.ui.alerts[env.ui.alerts.length - 1]).toContain(row[3]);
    expect(env.ss.sheets[env.SHEET_QR_CODES].rows.flat()).toContain("3B · Player 2 · issue 2");
  });

  test("re-issuing the same player again goes to issue 3", () => {
    const env = load({ ui: fakeUi({ prompts: ["3B", "1", "3B", "1"] }) });
    env.reissuePlayerLink();
    env.reissuePlayerLink();
    expect(env.ss.sheets[env.SHEET_REVOKED].rows.slice(1).map((r) => r[2])).toEqual([2, 3]);
  });

  test.each([
    ["Cancel at the group", { prompts: [null] }],
    ["Cancel at the player", { prompts: ["3B", null] }],
    ["No at the confirm", { prompts: ["3B", "1"], confirm: "NO" }],
  ])("%s changes nothing", (_, answers) => {
    const env = load({ ui: fakeUi(answers) });
    env.reissuePlayerLink();
    expect(env.ss.sheets[env.SHEET_REVOKED]).toBeUndefined();
    expect(env.cache.store.revoked).toBeDefined();
  });

  test("a bad group is explained and changes nothing", () => {
    const env = load({ ui: fakeUi({ prompts: ["21Z", "1"] }) });
    env.reissuePlayerLink();
    expect(env.ui.alerts[0]).toMatch(/not a group/);
    expect(env.ss.sheets[env.SHEET_REVOKED]).toBeUndefined();
  });
});
