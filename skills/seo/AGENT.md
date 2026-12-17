# Add SEO to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/seo-writer/`](files/plugins/seo-writer/) to
   `plugins/seo-writer/` in the App. Keep the package together, including
   its migrations. Also copy [SEO Research](../ai-seo-tool/AGENT.md) into
   the same App following its integration steps. If it is already installed,
   reuse that copy and registration. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/seo-research": "file:./plugins/seo-research",
     "@graphed-plugins/seo-writer": "file:./plugins/seo-writer"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array after the SEO Research registration.

   ```ts
   import seoWriter from "@graphed-plugins/seo-writer";

   // Add to plugins:
   seoWriter({})
   ```

4. Add `"@graphed-plugins/seo-writer/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/articles` in the deployed App.

## Set up and verify

1. Set up an active SEO Research project. Choose a researched keyword or
   enter one manually, then record the audience, voice, call to action, and
   pages to consider for links.
2. Share the estimate before creating a brief, drafting an article, or
   enabling scheduled work. Review the brief, then check the article’s
   claims, sources, and links.
3. If the user wants a WordPress draft, connect the site's HTTPS origin as
   an App external service using Basic authentication with an application
   password. Allow `POST /wp-json/wp/v2/posts`. Confirm the destination and
   draft before sending it. Verify it appears as a draft in WordPress.
