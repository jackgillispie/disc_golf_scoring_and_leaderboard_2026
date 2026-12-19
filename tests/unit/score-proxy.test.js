// The Netlify proxy (app_files_for_netlify/netlify/functions/score.js), with
// fetch mocked: what it drops, what it forwards, what it answers.
const { handler } = require("../../app_files_for_netlify/netlify/functions/score");
const { loadAppsScript } = require("../helpers/loadAppsScript");

const SECRET = "s".repeat(64);
const SIGNED = `v1.YmIyNnwzQnwxfDF8MjAyNi0xMi0zMQ.${"A".repeat(22)}`;
const submission = (overrides = {}) => ({ Token: SIGNED, Hole: 1, Score: 3, Players: "José & Sam", ...overrides });
const backend = (body) => jest.fn(async () => ({ text: async () => (typeof body === "string" ? body : JSON.stringify(body)) }));

async function post(body, event = {}) {
  const res = await handler({ httpMethod: "POST", body: typeof body === "string" ? body : JSON.stringify(body), ...event });
  return { ...JSON.parse(res.body), httpStatus: res.statusCode };
}
const forwarded = () => JSON.parse(global.fetch.mock.calls[0][1].body);

const realFetch = global.fetch;
beforeEach(() => {
  process.env.PROXY_SECRET = SECRET;
  global.fetch = backend({ status: "ok", message: "recorded" });
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.PROXY_SECRET;
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

describe("forwards", () => {
  test("a submission, unchanged apart from the secret, and returns the backend's answer", async () => {
    expect(await post(submission())).toEqual({ status: "ok", message: "recorded", httpStatus: 200 });
    expect(forwarded()).toEqual({ ...submission(), ProxySecret: SECRET });
  });

  test("a base64-encoded body", async () => {
    const body = Buffer.from(JSON.stringify(submission())).toString("base64");
    expect((await post(body, { isBase64Encoded: true })).status).toBe("ok");
    expect(forwarded().Players).toBe("José & Sam");
  });

  test("the backend's rejection, so the app shows its message", async () => {
    global.fetch = backend({ status: "rejected", message: "Score is out of range" });
    expect(await post(submission())).toMatchObject({ status: "rejected", message: "Score is out of range", httpStatus: 200 });
  });

  test("a ProxySecret sent by the client is never passed on", async () => {
    await post(submission({ ProxySecret: "guess" }));
    expect(forwarded().ProxySecret).toBe(SECRET);

    delete process.env.PROXY_SECRET;
    global.fetch = backend({ status: "ok" });
    await post(submission({ ProxySecret: "guess" }));
    expect(forwarded()).not.toHaveProperty("ProxySecret");
  });

  test("every team-name token the backend accepts (until LEGACY_TOKENS is off)", async () => {
    const { VALID_TOKENS } = loadAppsScript(["apps_script/backend/AppsScript_Code.js"], ["VALID_TOKENS"]);
    expect(VALID_TOKENS.length).toBeGreaterThan(70);
    for (const Token of VALID_TOKENS) expect([Token, (await post(submission({ Token }))).status]).toEqual([Token, "ok"]);
  });
});

describe("drops without calling the backend", () => {
  test.each([
    ["a body over 4 KB", submission({ Players: "x".repeat(5000) })],
    ["a body that isn't JSON", "not json"],
    ["an empty body", ""],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
    ["a missing token", submission({ Token: undefined })],
    ["a token that isn't a string", submission({ Token: { a: 1 } })],
    ["a signed token with a short signature", submission({ Token: "v1.abc.def" })],
    ["a token with markup", submission({ Token: "<img src=x>" })],
    ["a token with a newline", submission({ Token: `${SIGNED}\n` })],
  ])("%s", async (_, body) => {
    expect(await post(body)).toMatchObject({ status: "rejected", httpStatus: 200 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("anything but POST", async () => {
    expect((await handler({ httpMethod: "GET" })).statusCode).toBe(405);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe("answers \"error\" (the app retries) when the backend", () => {
  test.each([
    ["returns an HTML page (Access Denied)", backend("<!DOCTYPE html><title>Access Denied</title>")],
    ["returns JSON without a known status", backend({ error: "?" })],
    ["returns JSON null", backend("null")],
    ["times out", jest.fn(async () => { throw new DOMException("timed out", "TimeoutError"); })],
    ["can't be reached", jest.fn(async () => { throw new TypeError("fetch failed"); })],
  ])("%s", async (_, fetchFn) => {
    global.fetch = fetchFn;
    expect(await post(submission())).toMatchObject({ status: "error", httpStatus: 200 });
    const logged = JSON.stringify(console.error.mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(SIGNED);
  });

  test("it sets a timeout on the request", async () => {
    await post(submission());
    expect(global.fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});