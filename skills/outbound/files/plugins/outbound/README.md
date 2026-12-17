# Outbound

Outbound manages Instantly campaigns, playbooks, and reply drafts in a
Graphed Cloud App. Register the plugin with `outbound({ defaultReplyMode:
"draft", sync: false })` and open `/outbound` after deploying.

## Connect Instantly

Create an Instantly API v2 token with `campaigns:read`, `emails:read`, and
`leads:read` or equivalent scopes. Create an App external service named
`instantly` with HTTPS base URL `https://api.instantly.ai` and bearer auth.
For a different name, set `externalService` in the plugin configuration or
enter it during setup. The CLI accepts a credential file with the following
shape. Supply the actual token through the operator's secret handling.

```sh
graphed apps external-services set <app-slug> instantly --file <private-config.json>
```

```json
{
  "baseUrl": "https://api.instantly.ai",
  "auth": { "type": "bearer", "token": "<instantly-v2-token>" },
  "operations": [
    { "method": "GET", "path": "/api/v2/campaigns", "query": { "limit": "positive-integer" }, "effect": "read" },
    { "method": "GET", "path": "/api/v2/campaigns/analytics", "effect": "read" },
    { "method": "GET", "path": "/api/v2/emails", "query": { "limit": "positive-integer" }, "effect": "read" },
    { "method": "POST", "path": "/api/v2/leads/list", "effect": "read" },
    { "method": "GET", "path": "/api/v2/leads/*", "effect": "read" }
  ]
}
```

To enable delivery, grant the token `emails:create` and allow
`{"method":"POST","path":"/api/v2/emails/reply","effect":"write"}`.
Single sends need approval and confirmation. Enable auto-send in each
campaign only after reviewing the playbook, credit estimate, and schedule.
