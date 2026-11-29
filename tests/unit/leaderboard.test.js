// Unit tests for the pure helpers in apps_script/leaderboard/leaderboard_script.js.
const { loadAppsScript } = require("../helpers/loadAppsScript");

const { toDisplayRows } = loadAppsScript(
  ["apps_script/leaderboard/leaderboard_script.js"],
  ["toDisplayRows"],
);

// Leaderboard sheet: Place, Group, Players, Total Strokes, vs Par, Holes Played, Last Updated
const header = ["Place", "Group", "Players", "Total Strokes", "vs Par", "Holes Played", "Last updated: x"];

describe("toDisplayRows", () => {
  test("drops the header and keeps place, players and vs-par", () => {
    const data = [header, [1, "2B", "Alex & Sam", 50, "-5", 18, ""]];
    expect(toDisplayRows(data)).toEqual([[1, "Alex & Sam", "-5"]]);
  });

  test("skips rows whose Place is empty or null", () => {
    const data = [header, [1, "2B", "A", 50, "-5", 18, ""], ["", "", "", "", "", "", ""], [null, "x", "y", 0, "E", 0, ""]];
    expect(toDisplayRows(data)).toEqual([[1, "A", "-5"]]);
  });

  test("keeps the sheet's ranking order", () => {
    const data = [header, [1, "2B", "A", 50, "-5", 18, ""], [2, "1A", "B", 56, "+1", 18, ""]];
    expect(toDisplayRows(data).map((r) => r[0])).toEqual([1, 2]);
  });

  test("loading the file does not touch the spreadsheet (no top-level calls)", () => {
    // The default SpreadsheetApp stub throws on any access; loading above succeeded.
    expect(typeof toDisplayRows).toBe("function");
  });
});

// drawTable in leaderboard.html, run against a stub document.
describe("leaderboard.html drawTable", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const html = fs.readFileSync(
    path.join(__dirname, "..", "..", "apps_script", "leaderboard", "leaderboard.html"),
    "utf8",
  );
  const src = html.slice(html.indexOf("function drawTable"), html.lastIndexOf("</script>"));

  function render(data) {
    const board = { innerHTML: "" };
    const rowStub = () => ({ style: {} });
    const context = vm.createContext({
      document: {
        getElementById: () => board,
        getElementsByClassName: () => [rowStub(), rowStub(), rowStub(), rowStub()],
      },
    });
    vm.runInContext(src + "\ndrawTable(data);", Object.assign(context, { data }));
    return board.innerHTML;
  }

  test("shows apostrophes and accents as text", () => {
    const out = render([[1, "O'Brien & José", "-3"], [2, "B", "E"], [3, "C", "+1"]]);
    expect(out).toContain("O&#39;Brien &amp; José");
  });

  test("escapes markup typed into the sheet by hand", () => {
    const out = render([[1, "<img src=x onerror=alert(1)>", "E"], [2, "B", "E"], [3, "C", "E"]]);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
