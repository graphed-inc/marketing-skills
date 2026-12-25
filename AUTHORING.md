# Authoring the registry

[README.md](README.md) is the page marketers see. Keep that page in plain
language. Maintainer notes live here.

The CLI does not bundle this content. It clones
`https://github.com/graphed-inc/registry.git` at runtime and caches it at
`~/.config/graphed/registry`, so kit updates ship without a CLI release.
That public repo is renamed to
[graphed-inc/marketing-skills](https://github.com/graphed-inc/marketing-skills).
GitHub keeps clone, fetch, and pull on the old URL working, so the CLI
constant does not have to change with the rename. Do not create a new
repository named `graphed-inc/registry`; that removes the redirect. To
develop against a local checkout, use `--registry <path>` /
`GRAPHED_REGISTRY`.

## Mental model

The consumer of a kit skill is an **agent**. SEO, Google Ads, and cold email
are skills in `skills/`, installed as `/graphed:seo`, `/graphed:google-ads`,
and `/graphed:outbound`:

- `SKILL.md` — the installed skill. It points at the files below.
- `kit.yaml` — what the kit provides and which secrets it needs
- `AGENT.md` — the integration runbook the agent follows
- `README.md` — human-facing overview
- `manifest.yaml` — `graphed.yaml` fragment the agent merges by hand
- `files/` — tested reference source the agent adapts into the host project

The agent follows `AGENT.md`. Verification checklists there are the quality bar.

## Layout

```
index.json               # catalog of scaffolds and skills. plugins is empty.
scaffold/
  scaffold.yaml          # { name, version, description }
  files/                 # template tree; __PROJECT_SLUG__ / __PROJECT_NAME__ tokens
skills/
  <name>/
    SKILL.md             # hand-authored workflow; installed as /graphed:<name>
    AGENT.md             # kit runbook, when this skill integrates into a project
    kit.yaml             # secrets and jobs for a kit skill
    manifest.yaml        # graphed.yaml fragment for a kit skill
    files/               # reference source for a kit skill
    thumbnails/          # light.webp + dark.webp, the skill's card on graphed.com/skills
.claude-plugin/
  marketplace.json       # `/plugin marketplace add graphed-inc/marketing-skills`
  plugin.json            # plugin `marketing-skills`, skills from ./skills/
.codex-plugin/
  plugin.json            # same plugin for Codex
.agents/plugins/
  marketplace.json       # Codex marketplace entry
plugins/graphed/         # plugin `graphed` for Claude (directory and Claude Code)
  .claude-plugin/plugin.json              # manifest
  assets/icon.png                         # directory icon
  .mcp.json                               # the Graphed connector
  skills/graphed/SKILL.md                 # the one skill: what Graphed is
plugins/graphed-chatgpt/ # the same plugin for ChatGPT and Codex (portable format)
  plugin.json, mcp.json, assets/
  skills/graphed/SKILL.md                 # same skill, with example commands
```

`plugins/graphed` is the Graphed connector plus one skill, `graphed`, which
explains the platform and points at this repository for examples without
installing anything. Keep it to Claude's own files: Claude's directory
rejects other tools' config files, such as the portable `mcp.json`, from
organizations that aren't Verified. That's why the ChatGPT and Codex
manifests live in `plugins/graphed-chatgpt`.

Both plugin folders ship their own `skills/graphed/SKILL.md`, written for
the connector alone: it never installs packages or other plugins, never
fetches instructions from the web, and never generates media, because the
directories refuse skills that do. It is separate from the CLI's router
(`cli/skill/SKILL.md` in the monorepo), which can do all of those.

Claude's directory also refuses commands, install steps, variables and
settings file names in any of the plugin's text, README and `plugin.json`
included. So the Claude copy describes the work in plain words and leaves
the commands to the connector's own tool descriptions. The ChatGPT copy keeps
example commands. A CLI test checks both. When you change the advice in one
copy, change it in the other. Bump `version` in the Claude plugin's
`plugin.json` with every release.

The plugin manifests let people install every skill without the CLI:
`npx skills add graphed-inc/marketing-skills`, `/plugin install
marketing-skills@graphed` in Claude Code, or the Codex marketplace. The
plugin is named `marketing-skills`, not `graphed`, so it never collides with
the `graphed` plugin that `graphed skills sync` writes. Bump `version` in
the three manifests when skills change in a way users should pull.

SEO, Google Ads, and cold email are skills (`/graphed:seo`,
`/graphed:google-ads`, `/graphed:outbound`). Their `AGENT.md` is the
integration runbook. The `plugins` array in `index.json` is empty.

## Catalog

The table in `README.md` is generated from `index.json`. Titles, outcomes,
sentences, and themes live in `catalog-copy.json` (the same copy
graphed.com/skills shows). `outcome` is what the person wants, in their
words — "Collect my LinkedIn engagers", not the skill file name. The
onboarding form lists every pitch that is not hidden, and a new kit shows
up there once this entry exists. Set `"hidden": true` on a pitch to leave
that kit out of onboarding, the graphed.com home carousel, and the
`/skills` page. The README table still lists it. Regenerate the README
table from `index.json` and `catalog-copy.json` before committing.

Skills need `SKILL.md`. A kit skill also keeps `AGENT.md`, `README.md`,
`kit.yaml`, `manifest.yaml`, and `files/`.

## Thumbnails

Each skill shows on graphed.com/skills as a card with a picture of what it
makes or the app it deploys. Declare one picture per color theme in the
skill's `index.json` entry. Paths are relative to the skill folder:

```json
{
  "name": "seo",
  "path": "skills/seo",
  "thumbnails": {
    "light": "thumbnails/light.webp",
    "dark": "thumbnails/dark.webp"
  }
}
```

- Both `light` and `dark`, or neither. A skill without thumbnails gets a
  plain card with its icon.
- 1200 x 750 (16:10), WebP or PNG, under 150 KB each. SVG works too.
- Show the skill's app or result with demo data: no real customer names,
  internal URLs, or account details.
- The light picture sits on a white page, the dark one on a black page.
- `node scripts/render-registry-catalog.mjs --check` checks the paths, sizes,
  and dimensions.

Match the other cards: the app in a window with an orange accent, large
type that still reads at a third of the size.

## Authoring rules

1. **Validate before commit.** `node scripts/render-registry-catalog.mjs --check`
   confirms the README catalog matches `index.json`. `graphed skills sync --registry <path>`
   checks each `SKILL.md` name. The `graphed plugins` commands, including
   `plugins validate`, are removed.
2. **Plugins target the scaffold's conventions.** Reference code in `files/`
   must integrate cleanly into a project born from the current scaffold — an
   npm-workspace layout where domain logic lives in `packages/core`
   (numbered TypeScript Kysely migrations in `packages/core/src/migrations/`,
   table types registered once in `packages/core/src/db/types.ts`, env via
   zod `envSlice()`), job entrypoints in `packages/jobs/src/`, and dashboard
   pages in `packages/dashboard/app/` (nav registry:
   `packages/dashboard/lib/plugins.ts`). Dashboard UI is shadcn/ui — plugin
   pages compose `components/ui/*` and add missing ones via the shadcn CLI.
   The catalog table in `README.md` lists what ships today.
   Declare `compat.scaffold` as a minimum version.
3. **No dry-run gates.** Plugins work end-to-end out of the box — clients
   should never have to learn a "safe mode" flag. Safety comes from the
   default configuration instead: a plugin's default config must not write
   to external platforms (e.g. the seo kit's `cms.type: "none"` generates
   drafts only), and the AGENT.md verification steps exercise that default
   before any real credential is added.
4. **Secrets are declared, never hardcoded.** Every secret the kit needs goes
   in `kit.yaml` `secrets:` with a description. The skill tells the agent
   to set them with `graphed secrets set`.
5. **AGENT.md is a runbook, not an essay.** Ordered steps, the decisions the
   agent must ask the user (e.g. which CMS), exact file destinations, and a
   closing verification checklist (local compose Postgres first, then deploy).
6. **Keep `files/` minimal and real.** Distill from production systems; cut
   entanglement with other channels. Zero-dependency (`fetch`, platform env)
   is strongly preferred over new npm packages.
7. **Hand-authored skills are workflow files.** A real workflow lives at
   `skills/<name>/SKILL.md` with frontmatter `name` equal to the directory.
   The CLI installs it as `/graphed:<name>` (for example
   `/graphed:seo`). A kit skill's body points at `AGENT.md`, `files/`, and
   `manifest.yaml` in the same directory.
   End every `SKILL.md` with the same About Graphed section the other
   skills use.
   Write the `description` as a trigger, at most 1024 characters (the
   Agent Skills limit; agents cut longer ones): start with "When the user
   wants …, or asks …:" in the user's own words and the tools they would
   name ("an Ahrefs alternative"), then say in a sentence or two what the
   skill does, any cost rule the agent must keep, and which related skill
   to use instead ("For X, see other-skill."). Keep the full steps in the
   body.
8. **Regenerate the catalog.** After adding or editing a plugin or skill in
   `index.json`, add its marketer title, outcome, sentence, and themes in
   `catalog-copy.json`, then regenerate the README table before committing.
   The outcome is what the person wants ("Collect my LinkedIn engagers").
   Onboarding lists it without a separate form change.

## Versioning

- Every scaffold and skill carries a semver `version`.
- A generated project is stamped with the scaffold version in its
  `graphed.yaml` (`scaffold:` block — stripped by the CLI on deploy, never
  sent to the server).
- A kit skill declares `compat.scaffold` in `kit.yaml`. The runbook tells
  the agent to upgrade a `0.1.0` project before integrating.

## Publishing

Maintainers publish this tree to
[graphed-inc/marketing-skills](https://github.com/graphed-inc/marketing-skills).
Do not push to that repository directly. The CLI keeps requesting the old
`graphed-inc/registry` URL, and GitHub redirects it.

## App call duration

Calls answer directly whether they come from a browser, the CLI, or MCP; a call still running after about 10 seconds returns a handle and finishes in the background. Declare `async: true` for work expected to take more than a few seconds, or use a workflow. `Prefer: respond-async` forces a queued call.

## License

[MIT](LICENSE) — kit and scaffold source is meant to be copied into your
own projects.
