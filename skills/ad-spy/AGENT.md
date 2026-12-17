# Add Ad spy to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/ad-spy/`](files/plugins/ad-spy/) to
   `plugins/ad-spy/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/ad-spy": "file:./plugins/ad-spy"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import adSpy from "@graphed-plugins/ad-spy";

   // Add to plugins:
   adSpy({})
   ```

4. Add `"@graphed-plugins/ad-spy/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/ads` in the deployed App.

## Set up and verify

1. Ask for the brand site and two to six direct competitors. In setup, check
   the suggested Meta pages before selecting them, and choose which platforms
   to pull from.
2. Show the estimated and maximum credits for account lookup, the first
   pull, and buyer research. Confirm the scope and cost before running them.
   Daily pulls start off. Review their daily and monthly estimates before
   enabling them.
3. Check the Library and Usage after the first approved pull. Read extracted
   hooks as hypotheses, then check them against the source creative. Review
   the Gaps view before generating concepts.
