import "./setup";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractSocialLinks } from "../src/tam/social";

// Synthetic storefront HTML — shapes seen on real e-commerce homepages (2026-11-03 sample of 79).
const page = (body: string, footer: string) => `<html><body><header><nav>Shop</nav></header><main>${body}${"<p>filler</p>".repeat(200)}</main><footer class="site-footer">${footer}</footer></body></html>`;
const icon = (href: string) => `<a href="${href}" aria-label="Instagram"><svg viewBox="0 0 24 24"><path d="M0 0"/></svg></a>`;

describe("extractSocialLinks", () => {
  it("takes the icon-only footer link over an earlier UGC/partner handle", () => {
    const html = page(`<div class="ugc">Styled by <a href="https://www.instagram.com/some_influencer/">@some_influencer</a></div>`, icon("https://www.instagram.com/acmepets/"));
    assert.equal(extractSocialLinks(html, ["acmepets.com", "Acme Pets"]).instagram?.handle, "acmepets");
  });

  it("reads JSON-escaped, protocol-relative and bare links", () => {
    assert.equal(extractSocialLinks(`<script>{"social_instagram_link":"https:\\/\\/www.instagram.com\\/terrainco"}</script>`, ["terrainco.example"]).instagram?.handle, "terrainco");
    assert.equal(extractSocialLinks(page("", icon("//instagram.com/brandx")), ["brandx.com"]).instagram?.handle, "brandx");
    assert.equal(extractSocialLinks(page("", icon("instagram.com/brandy?hl=en")), ["brandy.com"]).instagram?.handle, "brandy");
  });

  it("ignores post/reel links, theme credits and look-alike domains", () => {
    const html = page(`<a href="https://www.instagram.com/p/C0abc123/">post</a><a href="https://notinstagram.com/fake">x</a>`, `${icon("https://instagram.com/shopify")}${icon("https://instagram.com/realbrand")}`);
    assert.equal(extractSocialLinks(html, ["realbrand.com"]).instagram?.handle, "realbrand");
    assert.equal(extractSocialLinks(page(`<a href="https://www.instagram.com/reel/xyz/">r</a>`, ""), ["a.com"]).instagram, null);
  });

  it("finds the LinkedIn company page and marks footer placement", () => {
    const links = extractSocialLinks(page("", `<a href="https://www.linkedin.com/company/acme-pets/">in</a>${icon("https://instagram.com/acmepets")}`), ["acmepets.com"]);
    assert.equal(links.linkedin?.slug, "acme-pets");
    assert.equal(links.instagram?.inFooter, true);
  });
});
