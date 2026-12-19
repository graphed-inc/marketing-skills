# Graphed Cloud App starter

This App opens to a Nuxt dashboard with sample KPIs, a period picker, a chart,
and a goal form. Replace the sample query and action as you build your App.

- `graphed.config.ts` declares the App and composes its plugins.
- `graphed.yaml` supplies the App name and slug to the CLI. Keep them in sync
  with `graphed.config.ts`.
- `queries/dashboard.ts` returns sample data and `actions/set-goal.ts` shows how
  to validate a form submission and return a confirmation.
- `shared/` holds schemas reused by the web and server code. Define App tables
  in `tables.ts` and build pages in `web/app/`.

## Deploy

From the App directory, sign in and deploy with the cloud builder.

```sh
graphed login
graphed config set beta.apps on
graphed deploy --build cloud
```

The cloud builder installs the App's own `@graphed/cloud-sdk` and
`@graphed/cloud-build` from `package.json`, like every other dependency. Keep
both on the same release URL; the build fails if they are on different
versions or a version the builder no longer supports, and says which entries
to set.
Open the deployed App and check the date picker and goal form. The sample
values are generated and the goal action returns a confirmation.

## Work locally

`pnpm lint`, `pnpm typecheck`, and `pnpm build` check the App.
`pnpm-workspace.yaml` makes local installs wait 24 hours before taking a new
npm release, as the cloud builder does. Graphed's own packages install at once.
pnpm 9 ignores the wait, so use pnpm 10.27 or later.

## Use your brand

Set `graphedUi.brand.colors.primary` in `web/nuxt.config.ts` to a six-digit hex
color, and optionally `colors.accent` to a second one. Set
`graphedUi.brand.fonts.heading` and `fonts.body` to Google Fonts family names.
Leave out what you have no preference for. The build makes the light and dark
themes from these values.

## Add a plugin

Follow the skill's `AGENT.md`. Copy the plugin folder into `plugins/`, add a
`file:./plugins/<plugin>` dependency in the App package, and import and call
the plugin factory in the `plugins` array in `graphed.config.ts`. For its
pages, append the plugin's Nuxt layer to `extends` in `web/nuxt.config.ts`.
Keep existing plugin registrations and layers in place, then redeploy.
