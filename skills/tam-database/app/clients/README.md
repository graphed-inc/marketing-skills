# clients/

Configuration that makes TAM Database yours. Code resolves these files relative to the project root (the directory
containing `graphed.yaml`, see `projectRoot()` in `packages/core`). Values here are identity and mapping, not
credentials: API keys and tokens belong in `.env` locally and `graphed secrets set` in the cloud, never here.

| File | What | Read by |
| --- | --- | --- |
| `company.json` | The seller: name, site, own domains and product hosts, one-liner, category, ICP, buyer titles, best-fit revenue bands, competitors and alternatives, pain points, approved claims (`value_props`), `offers`, opener rules and banned phrases, public customer stories (`proof`), website path classes (`site_paths`, `app_paths`) and reading `topics`. | `packages/core/src/tam/company.ts` |
| `hubspot.json` | The CRM: HubSpot warehouse `schema`, `portal_id` (record links), `signup_form_id`, `min_companies` (outage guard), custom `lifecycle_stages`, optional `signup_fields` the product writes on a sign-up contact. | `packages/core/src/tam/hubspot.ts` |

Every key is described in the file itself (keys starting with `_` are notes) and in the README's Configuration
section. Change a file, then redeploy (`graphed deploy`); the app reads them once per process.
