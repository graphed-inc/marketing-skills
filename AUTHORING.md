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

## Scaffolds and skills

This registry publishes on the `apps` branch. `scaffold/` is the default
project base. `scaffold-app/` is the Cloud App starter, selected with
`graphed init --scaffold app --no-register`. Each scaffold has its own
`scaffold.yaml` and template tree under `files/`. Skills are installed
separately. An App skill tells the agent which scaffold to select when it
starts an App.

Each skill has a `SKILL.md` with the same name as its directory and its
counterpart in the projects registry. An App skill keeps its integration
steps in `AGENT.md` and its plugin source in `files/plugins/<plugin>/`.
Add the plugin as a local package, register it in `graphed.config.ts`, and
add its Nuxt layer in `web/nuxt.config.ts`. The App declares
`@graphed/cloud-sdk` and `@graphed/cloud-build` by release URL, as the starter
does; a plugin lists `@graphed/cloud-sdk` as a peer dependency at the same URL.
Keep every `@graphed/*` URL on one release.

Classic project skills may instead ship standalone `app/` directories or
templates to adapt into the projects scaffold.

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
2. **Document integration.** Give the exact copy destination, dependency,
   registration, setup decisions, and verification steps in `AGENT.md`.
   Keep existing App plugins and Nuxt layers when adding a new one.
3. **Explain costs before paid work.** Use the current App estimate and ask
   before enabling a paid schedule or making external writes.
4. **Keep credentials out of source.** Use the App's external service
   connections for supported integrations.
5. **Keep plugin packages self-contained.** Retain the migrations under
   their original paths and verify the plugin's entry point and Nuxt layer.
   Include focused offline tests where they help agents adapt the code. Keep
   their examples and fixtures small and made up. Most need the App SDK and
   build tools, and the composition tests need the plugins side by side.
6. **Version every scaffold and skill.** Match scaffold versions in
   `index.json` and `scaffold.yaml`. Bump a skill's catalog version when
   its installed content changes.
7. **Regenerate the catalog.** Update the affected copy in
   `catalog-copy.json` and run
   `node scripts/render-registry-catalog.mjs --write registry-apps`.

## Publishing

Maintainers publish this tree to
[graphed-inc/marketing-skills](https://github.com/graphed-inc/marketing-skills).
Do not push to that repository directly. The CLI keeps requesting the old
`graphed-inc/registry` URL, and GitHub redirects it.

## License

[MIT](LICENSE) — kit and scaffold source is meant to be copied into your
own projects.
