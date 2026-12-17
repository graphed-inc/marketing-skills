# Add Cold email to a Cloud App

> **Unreleased preview.** Don't use this unless the user explicitly asked for
> Graphed Cloud Apps. Otherwise use the default registry.

## Install and deploy

1. Use an existing Graphed Cloud App or initialize a new one from this
   registry's App scaffold.

   ```sh
   GRAPHED_REGISTRY_BRANCH=apps graphed init my-app --scaffold app --no-register --yes
   ```

2. Copy this skill's [`files/plugins/outbound/`](files/plugins/outbound/) to
   `plugins/outbound/` in the App. Keep the package together, including
   its migrations. Add the following to the App's `package.json`
   dependencies.

   ```json
   {
     "@graphed-plugins/outbound": "file:./plugins/outbound"
   }
   ```

3. In `graphed.config.ts`, import the factory and append its call to the
   existing `plugins` array.

   ```ts
   import outbound from "@graphed-plugins/outbound";

   // Add to plugins:
   outbound({ defaultReplyMode: "draft", sync: false })
   ```

4. Add `"@graphed-plugins/outbound/nuxt"` to `extends` in
   `web/nuxt.config.ts`, keeping `"@graphed/ui"` and existing layers.
5. From the App root, follow the starter's deployment steps.

   ```sh
   graphed config set beta.apps on
   graphed deploy --build cloud
   ```

   Open `/outbound` in the deployed App.

## Set up and verify

1. Set up a read-scoped Instantly API v2 token with `campaigns:read`,
   `emails:read`, and `leads:read`. Supply it through a private credential
   file outside the App directory. Create an App external service:

   ```sh
   graphed apps external-services set <app-slug> instantly --file <private-config.json>
   ```

   Use the [connection example](files/plugins/outbound/README.md) to set up
   the read operations. Keep the credential file out of source control.
2. Test the connection in Outbound, choose managed campaigns, and review the
   first campaign's playbook with a pasted reply. Show the estimate before
   any paid playbook generation, drafting, or scheduled sync.
3. Keep draft mode and scheduled sync off by default. Verify a draft before
   granting write access. If the user wants to send, use the documented
   Instantly write scope and operation and confirm the campaign and delivery
   mode.
