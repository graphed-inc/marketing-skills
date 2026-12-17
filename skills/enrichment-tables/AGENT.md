# Add Enrichment tables to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/enrichment/`](files/plugins/enrichment/) to
   `plugins/enrichment/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/enrichment": "file:./plugins/enrichment"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import enrichment from "@graphed-plugins/enrichment";

   // Add to plugins:
   enrichment({})
   ```

4. Add `"@graphed-plugins/enrichment/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/enrichment` in the deployed App.

## Set up and verify

1. Ask for a CSV or the target market and desired fields. In setup,
   map CSV inputs, enter rows, or configure a small lead search. Start with
   a few rows so the user can inspect the results.
2. Share expected and maximum credits for the lead search and each paid run
   before confirming it. Review the cost per row and get separate approval
   before enabling auto-update.
3. Check the run results and a few cells, then verify CSV export. Explain
   which rows completed and share any errors for the rest.
