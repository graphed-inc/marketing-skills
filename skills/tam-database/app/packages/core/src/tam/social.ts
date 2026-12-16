import { SafeFetchError, safeFetchText } from "../net/safe-fetch";

// Brand social links from a company's own homepage HTML.
//
// E-commerce sites almost always link their Instagram from the footer, often as a bare
// icon (<a href="https://instagram.com/brand"><svg…></a>), so only hrefs/URLs matter,
// never link text. A page can also carry other accounts (UGC galleries, partners,
// theme credits), so each candidate handle is scored: footer placement, repetition and
// resemblance to the brand beat document order.

const IG_RESERVED = new Set(["p", "reel", "reels", "explore", "accounts", "stories", "tv", "share", "direct", "about", "developer", "legal", "instagram", "shopify", "web"]);

/** Theme/agency credits that show up in footers but are never the brand. */
const NOT_BRAND = new Set(["shopify", "outofthesandbox", "pixelunion", "archetypethemes", "cleancanvas", "maestrooo", "fuelthemes", "wix", "squarespace", "bigcommerce"]);

// (?<![\w.-]) keeps "notinstagram.com" out; scheme and www./m. are optional because
// footers also use protocol-relative and bare links.
const IG_RE = /(?<![\w.-])(?:https?:)?(?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/([A-Za-z0-9_.]{1,30})(?![A-Za-z0-9_.])/gi;
const LI_RE = /(?<![\w.-])(?:https?:)?(?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([A-Za-z0-9_.%-]{2,100})/gi;

/** Start of the footer: a <footer> element or a Shopify footer section, whichever comes first. */
function footerStart(html: string): number {
  const marks = [html.search(/<footer[\s>]/i), html.search(/id=["']shopify-section-[^"']*footer/i), html.search(/class=["'][^"']*\b(site-)?footer\b/i)].filter((i) => i >= 0);
  return marks.length ? Math.min(...marks) : -1;
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Does the handle look like the brand (domain root or company name)? */
function resembles(handle: string, hints: string[]): boolean {
  const h = letters(handle).replace(/(official|shop|store|hq|usa|us|co|inc)$/g, "");
  if (h.length < 3) return false;
  return hints.some((x) => {
    const b = letters(x);
    return b.length >= 3 && (b.includes(h) || h.includes(b));
  });
}

interface Pick {
  handle: string;
  score: number;
  inFooter: boolean;
  count: number;
}

function pick(html: string, re: RegExp, reserved: Set<string>, hints: string[]): Pick | null {
  // JSON-escaped URLs (theme settings, structured data) → plain URLs.
  const doc = html.replace(/\\\//g, "/");
  const foot = footerStart(doc);
  const tailFrom = doc.length * 0.75;
  const byHandle = new Map<string, { count: number; inFooter: boolean; inTail: boolean; last: number; display: string }>();
  for (const m of doc.matchAll(re)) {
    const display = m[1].replace(/\.+$/, "");
    const key = display.toLowerCase();
    if (!key || reserved.has(key) || NOT_BRAND.has(key)) continue;
    const at = m.index ?? 0;
    const e = byHandle.get(key) ?? { count: 0, inFooter: false, inTail: false, last: 0, display };
    e.count++;
    e.inFooter ||= foot >= 0 && at >= foot;
    e.inTail ||= at >= tailFrom;
    e.last = Math.max(e.last, at);
    byHandle.set(key, e);
  }
  let best: (Pick & { last: number }) | null = null;
  for (const e of byHandle.values()) {
    const score = (e.inFooter ? 3 : e.inTail ? 1 : 0) + Math.min(e.count, 3) + (resembles(e.display, hints) ? 2 : 0);
    if (!best || score > best.score || (score === best.score && e.last > best.last)) best = { handle: e.display, score, inFooter: e.inFooter, count: e.count, last: e.last };
  }
  return best && { handle: best.handle, score: best.score, inFooter: best.inFooter, count: best.count };
}

export interface SocialLinks {
  instagram: { url: string; handle: string; inFooter: boolean } | null;
  linkedin: { url: string; slug: string; inFooter: boolean } | null;
}

/** hints: the account's domain and company name, used to prefer the brand's own handle. */
export function extractSocialLinks(html: string, hints: string[]): SocialLinks {
  const roots = hints.flatMap((h) => [h, h.split(".")[0]]).filter(Boolean);
  const ig = pick(html, IG_RE, IG_RESERVED, roots);
  const li = pick(html, LI_RE, new Set(), roots);
  return {
    instagram: ig ? { url: `https://www.instagram.com/${ig.handle}/`, handle: ig.handle, inFooter: ig.inFooter } : null,
    linkedin: li ? { url: `https://www.linkedin.com/company/${li.handle}`, slug: li.handle, inFooter: li.inFooter } : null,
  };
}

export type HomepageFetch = { ok: true; html: string } | { ok: false; reason: "unreachable" | "bot_wall"; detail: string };

/**
 * The company's homepage HTML (free, direct). Bot-check interstitials count as unreadable. The domain comes from
 * data, so the fetch goes through safeFetchText (net/safe-fetch.ts): public addresses only, https on 443, at most
 * 3 checked redirects, body capped at 1 MB.
 */
export async function fetchHomepage(domain: string, timeoutMs = 10_000): Promise<HomepageFetch> {
  if (!/^[a-z0-9.-]+$/i.test(domain)) return { ok: false, reason: "unreachable", detail: "homepage not reachable (bad domain)" };
  try {
    const res = await safeFetchText(`https://${domain}/`, { timeoutMs, headers: { "user-agent": "Mozilla/5.0 (compatible; TAMDatabase/1.0)" } });
    const html = res.text;
    if (/<title>\s*(Just a moment|Attention Required)/i.test(html)) return { ok: false, reason: "bot_wall", detail: "the site blocks automated visits (bot check)" };
    return { ok: true, html };
  } catch (e) {
    const err = e as Error;
    return { ok: false, reason: "unreachable", detail: err instanceof SafeFetchError ? `homepage refused (${err.message})` : `homepage not reachable (${err.name})` };
  }
}
