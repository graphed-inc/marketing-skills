# Enrichment tables

Imports a CSV or finds leads, runs enrichment columns on selected rows, and exports the results as CSV.

This package is installed as a local dependency in a Graphed Cloud App.
Register `@graphed-plugins/enrichment` in the App's `graphed.config.ts` and extend
`@graphed-plugins/enrichment/nuxt` in `web/nuxt.config.ts` to add the
`/enrichment` page. The cloud builder supplies the App SDK.
