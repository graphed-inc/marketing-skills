// Links built from data (a LinkedIn URL from an import, a citation from a model, a news link from a feed) must never
// become a javascript:, data: or other scheme in an href. Pure functions with no imports, so client components can
// use them too.

/** The URL when it is an absolute http(s) URL, else undefined (render no link). */
export function safeHref(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const s = String(raw).trim();
  if (!/^https?:\/\//i.test(s)) return undefined;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** https://<domain> for a plain host name, else undefined. */
export function domainHref(domain: string | null | undefined): string | undefined {
  const d = String(domain ?? "").trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(d) ? safeHref(`https://${d}`) : undefined;
}
