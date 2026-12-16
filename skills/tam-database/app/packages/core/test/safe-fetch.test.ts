import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFetchUrl, isBlockedIp, isInternalHostname, resolvePublic, safeFetchText } from "../src/net/safe-fetch";

// No network: the classifier and URL checks are pure, and every refused case below fails before DNS.

test("IPv4: private, loopback, link-local, CGNAT and reserved ranges are blocked", () => {
  for (const ip of [
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.254", "127.0.0.1", "127.8.8.8",
    "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.2.5", "198.18.0.1", "198.51.100.7",
    "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
  ]) assert.ok(isBlockedIp(ip), ip);
});

test("IPv4: public addresses pass, including the edges of blocked ranges", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "192.167.255.255", "169.253.0.1", "11.0.0.1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("IPv6: loopback, unspecified, unique-local, link-local, multicast, documentation and mapped private are blocked", () => {
  for (const ip of [
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%en0", "febf::1", "fec0::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::a9fe:a9fe",
    "2002:c0a8:0101::1", "100::1", "not-an-ip", "1:2:3:4:5:6:7:8:9",
  ]) assert.ok(isBlockedIp(ip), ip);
});

test("IPv6: global unicast and mapped public IPv4 pass", () => {
  for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:0808:0808::1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("internal host names", () => {
  for (const h of ["localhost", "LOCALHOST", "printer.local", "db.internal", "app.localhost", "metadata", "nas.lan", "x.home.arpa", ""]) assert.ok(isInternalHostname(h), h);
  for (const h of ["example.com", "shop.brand.co.uk", "localhost-shop.com", "internal.example.com"]) assert.equal(isInternalHostname(h), false, h);
});

test("URL checks: https on 443 only, no credentials, no internal hosts or blocked literals", () => {
  assert.ok(checkFetchUrl("https://example.com/").ok);
  assert.ok(checkFetchUrl("https://example.com:443/path?q=1").ok);
  assert.ok(checkFetchUrl("https://8.8.8.8/").ok);
  const refused: [string, RegExp][] = [
    ["http://example.com/", /https/],
    ["ftp://example.com/", /https/],
    ["file:///etc/passwd", /https/],
    ["javascript:alert(1)", /https/],
    ["https://example.com:8443/", /port/],
    ["https://user:pw@example.com/", /credentials/],
    ["https://localhost/", /internal/],
    ["https://svc.internal/", /internal/],
    ["https://127.0.0.1/", /not public/],
    ["https://169.254.169.254/latest/meta-data/", /not public/],
    ["https://[::1]/", /not public/],
    ["https://[::ffff:10.0.0.1]/", /not public/],
    ["https://0x7f000001/", /not public/], // WHATWG URL normalizes numeric hosts to dotted IPv4
    ["https://2130706433/", /not public/],
    ["not a url", /not a URL/],
  ];
  for (const [u, re] of refused) {
    const r = checkFetchUrl(u);
    assert.equal(r.ok, false, u);
    if (!r.ok) assert.match(r.reason, re, u);
  }
});

test("IP literals are checked without DNS", async () => {
  await assert.rejects(resolvePublic("10.1.2.3"), /not public/);
  await assert.rejects(resolvePublic("[::1]"), /not public/);
  assert.deepEqual(await resolvePublic("8.8.8.8"), { address: "8.8.8.8", family: 4 });
});

test("safeFetchText refuses before any connection", async () => {
  await assert.rejects(safeFetchText("http://example.com/"), /https/);
  await assert.rejects(safeFetchText("https://169.254.169.254/"), /not public/);
  await assert.rejects(safeFetchText("https://localhost:443/"), /internal/);
});
