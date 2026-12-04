# clients/

Per-client configuration for skills lives here, one directory per skill:

```
clients/seo/client.config.json
clients/google-ads/client.config.json
```

Skill code resolves these files relative to the project root (the directory
containing `graphed.yaml`) — see `projectRoot()` in `packages/core`. Values
here are client identity (brand voice, CMS field mapping, metric schemas),
not credentials: API keys and tokens belong in `.env` locally and
`graphed secrets set` in cloud, never in this directory.
