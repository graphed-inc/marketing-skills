"use strict";

// Offline checks for the app's guards. No network, no database:
//   npm run test:app

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { isBlockedAddress, hostnameProblem, checkUrl, safeFetch, SafeFetchError } = require("../src/safe_fetch");
const { isMetaId, isMetaAccountId, isStorageKey, badStorageKey, isMediaContentType, csrfProblem } = require("../src/guards");

describe("safe_fetch: address classifier", () => {
  const blocked = [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.9.9.9",
    "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.10", "192.0.2.5",
    "192.168.1.1", "198.18.0.1", "198.51.100.7", "203.0.113.9", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1", "::127.0.0.1",
    "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1",
    "ff02::1", "2001:db8::1", "100::1",
  ];
  const allowed = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"];
  for (const ip of blocked) it(`blocks ${ip}`, () => assert.equal(isBlockedAddress(ip), true));
  for (const ip of allowed) it(`allows ${ip}`, () => assert.equal(isBlockedAddress(ip), false));
  it("treats a non-address as blocked", () => assert.equal(isBlockedAddress("not-an-ip"), true));
});

describe("safe_fetch: hostname rules", () => {
  for (const h of ["localhost", "foo.localhost", "printer.local", "metadata.google.internal", "db.internal", "intranet", "box.lan", "a.home.arpa", "127.0.0.1", "[::1]", "10.0.0.8"]) {
    it(`refuses ${h}`, () => assert.ok(hostnameProblem(h)));
  }
  for (const h of ["example.com", "cdn.example.co.uk", "8.8.8.8"]) {
    it(`accepts ${h}`, () => assert.equal(hostnameProblem(h), null));
  }
});

describe("safe_fetch: URL rules", () => {
  const bad = [
    "file:///etc/passwd", "ftp://example.com/a.png", "gopher://example.com", "javascript:alert(1)",
    "http://user:pw@example.com/a.png", "http://example.com:8080/a.png", "https://example.com:22/",
    "http://169.254.169.254/latest/meta-data/", "http://[::ffff:169.254.169.254]/", "http://2130706433/",
    "http://0x7f.0.0.1/", "http://localhost/", "not a url", "",
  ];
  for (const u of bad) it(`refuses ${u || "(empty)"}`, () => assert.throws(() => checkUrl(u), SafeFetchError));
  for (const u of ["https://example.com/a.png", "http://example.com:80/a", "https://example.com:443/x?y=1"]) {
    it(`accepts ${u}`, () => assert.ok(checkUrl(u)));
  }
  it("refuses before any request is made", async () => {
    await assert.rejects(safeFetch("http://127.0.0.1/"), SafeFetchError);
  });
});

describe("guards: ids", () => {
  it("Meta ids are digits only", () => {
    assert.equal(isMetaId("120000000000000002"), true);
    for (const v of ["", "12a", "1/../me", "act_123", "1 2", "-1", "1".repeat(31), null, 12.5]) assert.equal(isMetaId(v), false, String(v));
  });
  it("ad account ids may carry act_", () => {
    assert.equal(isMetaAccountId("act_123"), true);
    assert.equal(isMetaAccountId("123"), true);
    assert.equal(isMetaAccountId("act_12x"), false);
  });
});

describe("guards: storage keys", () => {
  it("accepts app keys", () => {
    for (const k of ["creatives/abc/1080x1080.png", "references/2026/a-b_c.jpg"]) assert.equal(isStorageKey(k), true, k);
  });
  it("refuses other prefixes, traversal and odd characters", () => {
    for (const k of ["secrets/x", "/creatives/a", "creatives/../x", "creatives/a/../../b", "creatives/a b", "creatives/", "creatives/a?x=1", "x".repeat(600)]) {
      assert.equal(isStorageKey(k), false, k);
    }
  });
  it("badStorageKey walks strings, arrays and objects", () => {
    assert.equal(badStorageKey("creatives/a.png"), null);
    assert.equal(badStorageKey(["creatives/a.png", "creatives/b.png"]), null);
    assert.equal(badStorageKey({ square: "creatives/a.png", story: "creatives/b.png" }), null);
    assert.equal(badStorageKey(["creatives/a.png", "other/b.png"]), "other/b.png");
    assert.equal(badStorageKey({ square: "../x" }), "../x");
    assert.equal(badStorageKey(null), null);
  });
  it("uploads are image or video only", () => {
    for (const t of ["image/png", "image/svg+xml", "video/mp4", "video/quicktime"]) assert.equal(isMediaContentType(t), true, t);
    for (const t of ["text/html", "application/javascript", "image/", "image/png; x", "", null]) assert.equal(isMediaContentType(t), false, String(t));
  });
});

describe("guards: CSRF", () => {
  const post = (headers, path = "/api/pauser/run") => csrfProblem({ method: "POST", path, headers });
  it("ignores reads and non-API paths", () => {
    assert.equal(csrfProblem({ method: "GET", path: "/api/x", headers: { "sec-fetch-site": "cross-site" } }), null);
    assert.equal(post({ "sec-fetch-site": "cross-site" }, "/health"), null);
  });
  it("refuses cross-site browser calls", () => {
    assert.ok(post({ "sec-fetch-site": "cross-site", host: "app.example.com" }));
    assert.ok(post({ origin: "https://evil.example", host: "app.example.com" }));
    assert.ok(post({ origin: "null", host: "app.example.com" }));
  });
  it("allows same-origin and header-less callers", () => {
    assert.equal(post({ "sec-fetch-site": "same-origin", host: "app.example.com" }), null);
    assert.equal(post({ origin: "https://app.example.com", host: "app.example.com" }), null);
    assert.equal(post({ origin: "https://app.example.com", host: "10.0.0.5:3000", "x-forwarded-host": "app.example.com" }), null);
    assert.equal(post({ host: "app.example.com" }), null);
  });
});

describe("token_crypto", () => {
  const load = (k) => {
    if (k == null) delete process.env.TOKEN_KEY;
    else process.env.TOKEN_KEY = k;
    delete require.cache[require.resolve("../src/token_crypto")];
    return require("../src/token_crypto");
  };
  it("round-trips and binds the context", () => {
    const tc = load("test-key-one");
    const enc = tc.encrypt("refresh-abc", "reddit_oauth.refresh_token");
    assert.ok(tc.isEncrypted(enc));
    assert.ok(!enc.includes("refresh-abc"));
    assert.equal(tc.decrypt(enc, "reddit_oauth.refresh_token"), "refresh-abc");
    assert.throws(() => tc.decrypt(enc, "reddit_oauth.access_token"));
  });
  it("fails with another key", () => {
    const enc = load("test-key-one").encrypt("x", "c");
    assert.throws(() => load("test-key-two").decrypt(enc, "c"));
  });
  it("passes legacy plaintext through", () => {
    assert.equal(load("test-key-one").decrypt("plain-old-token", "c"), "plain-old-token");
  });
  it("refuses to store without TOKEN_KEY", () => {
    const tc = load(null);
    assert.equal(tc.keyConfigured(), false);
    assert.throws(() => tc.encrypt("x", "c"), /TOKEN_KEY/);
  });
});

describe("editor: renderer network allowlist", () => {
  const { renderRequestAllowed } = require("../src/editor");
  it("allows inline content and Google Fonts", () => {
    for (const u of ["data:image/png;base64,AAAA", "blob:null/1234", "about:blank", "https://fonts.googleapis.com/css2?family=Inter", "https://fonts.gstatic.com/s/inter/v1/a.woff2"]) {
      assert.equal(renderRequestAllowed(u), true, u);
    }
  });
  it("blocks everything else", () => {
    for (const u of ["http://169.254.169.254/latest/meta-data/", "http://localhost:3000/api/creatives", "https://example.com/pixel.gif", "http://fonts.googleapis.com/css", "https://fonts.googleapis.com:8443/x", "file:///etc/passwd", "ws://example.com/"]) {
      assert.equal(renderRequestAllowed(u), false, u);
    }
  });
});
