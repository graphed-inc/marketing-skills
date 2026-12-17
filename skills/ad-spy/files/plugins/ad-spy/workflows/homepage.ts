import { withStepContext } from "@graphed/cloud-sdk";
import { homepageText } from "../homepage.js";
import { type ReadTool, toolIds } from "../sources.js";
import { record, string } from "../tool-results.js";

async function readHomepage(domain: string) {
  "use step";
  return withStepContext(({ tools }) =>
    homepageText(domain, tools.fetch.public),
  );
}

export async function siteText(domain: string, read: ReadTool) {
  const text = await readHomepage(domain);
  if (text) return text;
  const page = record(
    await read(toolIds.homepage, {
      url: `https://${domain}/`,
      includeMarkdown: false,
    }),
  );
  return (string(page.markdown) ?? string(page.text) ?? "").slice(0, 8000);
}
