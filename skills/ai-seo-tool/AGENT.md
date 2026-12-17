# Add AI SEO Tool to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/seo-research/`](files/plugins/seo-research/) to
   `plugins/seo-research/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/seo-research": "file:./plugins/seo-research"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import seoResearch from "@graphed-plugins/seo-research";

   // Add to plugins:
   seoResearch({})
   ```

4. Add `"@graphed-plugins/seo-research/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/seo` in the deployed App.

## Set up and verify

1. Ask for the site, target market, and direct competitors. Configure
   the first project in setup, including brand terms and any Search Console
   or GA4 sources the user wants to use.
2. Share the estimate before paid overview, competitor gap, rank, or audit
   work. Confirm the first research run and show the expected frequency and
   cost before enabling a schedule.
3. Open the completed report and review the keyword opportunities with the
   user. Check the market and source before reusing a saved result.
