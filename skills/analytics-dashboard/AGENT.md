# Add Analytics Dashboard to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/dashboard/`](files/plugins/dashboard/) to
   `plugins/dashboard/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/dashboard": "file:./plugins/dashboard"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import dashboard from "@graphed-plugins/dashboard";

   // Add to plugins:
   dashboard({})
   ```

4. Add `"@graphed-plugins/dashboard/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/dashboards` in the deployed App.

## Set up and verify

1. Ask which business question the board should answer. In setup,
   select the source and table, then choose the measure, date column, and
   optional breakdown.
2. Preview the board for a relevant period. Board reads and edits have no tool
   credit charge. Share the estimate before running the optional paid AI
   suggestions.
3. Save the board and change the date range to verify the totals and chart
   against the selected warehouse source.
