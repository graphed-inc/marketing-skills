#!/usr/bin/env node
"use strict";

// bin/google-oauth.js — one-time helper to mint a Google Ads API REFRESH TOKEN.
//
// Runs LOCALLY on your Mac. Reads your OAuth client (client_id + client_secret)
// from the client_secret JSON you downloaded from Google Cloud, opens Google's
// consent screen in your browser, captures the auth code on a localhost loopback,
// and exchanges it for a long-lived refresh token — which it PRINTS in your
// terminal for you to paste into `graphed secrets set GOOGLE_ADS_REFRESH_TOKEN`.
// The token is sent nowhere but Google and your own terminal.
//
// Usage:
//   node bin/google-oauth.js --client ~/Downloads/client_secret_XXXX.json
//   node bin/google-oauth.js --client-id XXX.apps.googleusercontent.com --client-secret YYY
//
// Your OAuth client should be a "Desktop app" type (loopback redirect is allowed
// automatically). If it's a "Web application" type, add this exact redirect URI in
// Google Cloud → APIs & Services → Credentials → your client:
//   http://localhost:8672/oauth2callback

const fs = require("fs");
const http = require("http");
const { execFileSync } = require("child_process");
const crypto = require("crypto");

const SCOPE = "https://www.googleapis.com/auth/adwords";
const PORT = 8672;
const REDIRECT = `http://localhost:${PORT}/oauth2callback`;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) args[key] = true;
      else { args[key] = next; i++; }
    }
  }
  return args;
}
function die(msg) { console.error(`✗ ${msg}`); process.exit(1); }

function loadClient(args) {
  if (typeof args["client-id"] === "string" && typeof args["client-secret"] === "string") {
    return { id: args["client-id"], secret: args["client-secret"] };
  }
  if (typeof args.client === "string") {
    let j;
    try { j = JSON.parse(fs.readFileSync(args.client, "utf8")); }
    catch (e) { die(`could not read/parse ${args.client}: ${e.message}`); }
    if (j.type === "service_account") {
      die("that JSON is a service-account key, not an OAuth client. Google Ads standard access uses an OAuth client (Desktop app) — tell Claude and we'll adjust.");
    }
    const c = j.installed || j.web;
    if (!c || !c.client_id || !c.client_secret) die("unrecognized client JSON (expected an `installed` or `web` block with client_id/client_secret).");
    return { id: c.client_id, secret: c.client_secret, kind: j.installed ? "desktop" : "web" };
  }
  die("pass --client <client_secret.json> (or --client-id and --client-secret).");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = loadClient(args);
  // state: only the callback for the consent screen this run opened is
  // accepted (and only once). PKCE: a code taken from somewhere else cannot be
  // redeemed here, because Google checks it against this run's verifier.
  const state = crypto.randomBytes(24).toString("base64url");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  let used = false;
  const authUrl =
    "https://accounts.google.com/o/oauth2/v2/auth?" +
    new URLSearchParams({
      client_id: client.id,
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: SCOPE,
      access_type: "offline", // → returns a refresh token
      prompt: "consent",      // → forces a fresh refresh token every run
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();

  const server = http.createServer(async (req, res) => {
    if (!req.url.startsWith("/oauth2callback")) { res.writeHead(404); res.end(); return; }
    const u = new URL(req.url, `http://localhost:${PORT}`);
    const got = Buffer.from(u.searchParams.get("state") || "");
    const want = Buffer.from(state);
    if (used || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      res.writeHead(400); res.end("This callback is not from the sign-in this helper started.");
      return;
    }
    const err = u.searchParams.get("error");
    if (err) {
      res.end("Consent denied: " + err + ". Return to your terminal.");
      console.error("\n✗ consent denied:", err);
      server.close(); process.exit(1);
    }
    const code = u.searchParams.get("code");
    if (!code) { res.end("No code in callback."); return; }
    used = true;
    try {
      const r = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code, client_id: client.id, client_secret: client.secret,
          redirect_uri: REDIRECT, grant_type: "authorization_code",
          code_verifier: verifier,
        }).toString(),
      });
      const j = await r.json();
      if (!r.ok || !j.refresh_token) {
        res.end("Token exchange failed — see your terminal.");
        console.error("\n✗ token exchange failed:", JSON.stringify(j, null, 2));
        if (r.ok && !j.refresh_token) {
          console.error("\nNo refresh_token returned. This happens if you've already granted this client access.\n" +
            "Revoke it at https://myaccount.google.com/permissions and re-run, or the account already has one saved.");
        }
        server.close(); process.exit(1);
      }
      res.end("✓ Success! Refresh token captured. Return to your terminal — you can close this tab.");
      console.log("\n────────────────────────────────────────────────────────");
      console.log("✓ REFRESH TOKEN — paste this at the prompt of:");
      console.log("    graphed secrets set GOOGLE_ADS_REFRESH_TOKEN");
      console.log("────────────────────────────────────────────────────────\n");
      console.log(j.refresh_token);
      console.log("\n(Keep it secret — it grants ongoing access to the ad account.)");
      server.close(); process.exit(0);
    } catch (e) {
      res.end("Error — see terminal.");
      console.error("\n✗", e.message);
      server.close(); process.exit(1);
    }
  });

  // Loopback only: nothing on the network can reach the callback.
  server.listen(PORT, "localhost", () => {
    console.log(`\n▸ OAuth client loaded (${client.kind || "provided"}). Scope: ${SCOPE}`);
    console.log("▸ Opening Google's consent screen in your browser…");
    console.log("  If it doesn't open, paste this URL into your browser:\n");
    console.log("  " + authUrl + "\n");
    try { execFileSync("open", [authUrl]); } catch { /* user pastes manually */ }
    console.log(`Waiting for you to approve… (listening on ${REDIRECT})`);
    console.log("Sign in as the Google user that has access to the Google Ads account.\n");
  });
}

main();
