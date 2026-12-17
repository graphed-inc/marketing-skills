# Analytics Dashboard

Builds read-only boards with metric totals, trends, and breakdowns from your Graphed warehouse.

This package is installed as a local dependency in a Graphed Cloud App.
Register `@graphed-plugins/dashboard` in the App's `graphed.config.ts` and extend
`@graphed-plugins/dashboard/nuxt` in `web/nuxt.config.ts` to add the
`/dashboards` page. The cloud builder supplies the App SDK.
