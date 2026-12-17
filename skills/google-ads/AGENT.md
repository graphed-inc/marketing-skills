# Add Google Ads to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/google-ads/`](files/plugins/google-ads/) to
   `plugins/google-ads/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/google-ads": "file:./plugins/google-ads"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import googleAds from "@graphed-plugins/google-ads";

   // Add to plugins:
   googleAds({ writes: { enabled: false } })
   ```

4. Add `"@graphed-plugins/google-ads/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/google-ads` in the deployed App.

## Set up and verify

1. Select the synced Google Ads warehouse source for the correct
   customer. Map the Testing, Winners, and Brand campaigns and check that
   recent data is present. Brand serves as read-only context.
2. Review synced keywords for free. Share the estimate before paid keyword
   research or AI-assisted review. Set the daily credit limit and review the
   schedule with the user before turning it on.
3. Check the review summary and confirm intended proposals before exporting.
   The plugin exports CSV for Google Ads Editor. Review the imported draft
   there before posting campaign changes.
