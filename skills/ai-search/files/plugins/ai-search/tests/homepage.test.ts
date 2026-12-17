import { describe, expect, it } from "vitest";
import { homepageText } from "../homepage.js";

type Page = {
  status: number;
  body: string;
  headers?: Record<string, string>;
};

function site(pages: Record<string, Page>) {
  const requested: string[] = [];
  const fetchPage = async (url: string) => {
    requested.push(url);
    return pages[url] ?? { status: 404, body: "" };
  };
  return { requested, fetchPage };
}

const html = { "content-type": "text/html; charset=utf-8" };

describe("homepageText", () => {
  it("follows same-site redirects and strips markup", async () => {
    const { requested, fetchPage } = site({
      "https://northstar.example/": {
        status: 301,
        body: "",
        headers: { location: "https://www.northstar.example/" },
      },
      "https://www.northstar.example/": {
        status: 200,
        body: "<html><style>p{}</style><h1>Northstar</h1> <p>Fresh coffee</p><script>x()</script></html>",
        headers: html,
      },
    });
    await expect(homepageText("northstar.example", fetchPage)).resolves.toBe(
      "Northstar Fresh coffee",
    );
    expect(requested).toEqual([
      "https://northstar.example/",
      "https://www.northstar.example/",
    ]);
  });

  it("refuses redirects that leave the site", async () => {
    const { requested, fetchPage } = site({
      "https://northstar.example/": {
        status: 302,
        body: "",
        headers: { location: "https://elsewhere.example/" },
      },
    });
    await expect(homepageText("northstar.example", fetchPage)).resolves.toBe(
      "",
    );
    expect(requested).toEqual(["https://northstar.example/"]);
  });

  it("returns nothing when the fetch fails", async () => {
    const fetchPage = async () => {
      throw new Error("gateway timeout");
    };
    await expect(homepageText("northstar.example", fetchPage)).resolves.toBe(
      "",
    );
  });
});
