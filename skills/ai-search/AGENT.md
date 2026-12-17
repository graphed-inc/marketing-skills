# Add AI Search to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/ai-search/`](files/plugins/ai-search/) to
   `plugins/ai-search/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/ai-search": "file:./plugins/ai-search"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import aiSearch from "@graphed-plugins/ai-search";

   // Add to plugins:
   aiSearch({})
   ```

4. Add `"@graphed-plugins/ai-search/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/ai-search` in the deployed App.

## Set up and verify

1. Ask for the brand domain, market, and two to six direct competitors.
   In setup, review generated buyer questions with the user and pick the
   engines. Connect useful analytics or Search Console sources when available.
2. Share the tool and AI credit estimates and the maximum before generating
   prompts, checking answers, or enabling weekly checks. Choose an initial
   scope within the daily credit limit.
3. After the first approved check, open Answers and Sources. Review the
   citations and brand facts against the answer text before proposing changes.
