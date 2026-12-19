// Node stand-ins for the Apps Script services the token code uses.
// Byte arrays follow Apps Script: signed Java bytes (-128..127).
const crypto = require("crypto");

const toSigned = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));
const toBuffer = (data) =>
  typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.map((b) => b & 255));

const Utilities = {
  DigestAlgorithm: { SHA_256: "SHA_256" },
  Charset: { UTF_8: "UTF_8" },
  computeDigest: (algorithm, value) => {
    if (algorithm !== "SHA_256") throw new Error(`fake computeDigest: unsupported ${algorithm}`);
    return toSigned(crypto.createHash("sha256").update(value, "utf8").digest());
  },
  computeHmacSha256Signature: (value, key) =>
    toSigned(crypto.createHmac("sha256", Buffer.from(key, "utf8")).update(value, "utf8").digest()),
  // Apps Script pads with "=", like this.
  base64EncodeWebSafe: (data) => toBuffer(data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
  base64DecodeWebSafe: (s) => {
    if (!/^[A-Za-z0-9_-]*=*$/.test(s)) throw new Error("Invalid argument: base64");
    return toSigned(Buffer.from(s, "base64url"));
  },
  newBlob: (bytes) => ({ getDataAsString: () => toBuffer(bytes).toString("utf8") }),
  formatDate: (date) => date.toISOString().slice(0, 10), // ignores the time zone
  getUuid: () => crypto.randomUUID(),
};

function fakeCache() {
  const store = {};
  return {
    store,
    getScriptCache: () => ({
      get: (k) => (k in store ? store[k] : null),
      put: (k, v) => { store[k] = v; },
      remove: (k) => { delete store[k]; },
    }),
  };
}

function fakeProperties(initial = {}) {
  const props = { ...initial };
  return {
    props,
    getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = v; },
    }),
  };
}

const Session = { getScriptTimeZone: () => "America/New_York" };

module.exports = { Utilities, fakeCache, fakeProperties, Session };
