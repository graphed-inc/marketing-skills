---
name: graphed
description: "What Graphed is and how to do work on it, from a terminal with the graphed CLI or through the Graphed connector. Use when the user asks what Graphed can do or how to start, or wants marketing, data or engineering work done on Graphed: answer questions from their business data, connect a data source, research competitors or leads, generate images, video or copy, deploy an app, dashboard or service, set up a job that runs on a schedule, or manage a graphed.yaml, secrets, databases or logs."
---

# Graphed

Graphed is one platform for marketing, data and engineering work. A Graphed
account has:

- **A data warehouse.** Ad spend, revenue, traffic and pipeline, synced from
  750+ sources such as Google Ads, Meta, Shopify, Stripe, GA4 and HubSpot.
- **A cloud.** Deploy apps, dashboards, APIs and scheduled jobs, with
  Postgres and file storage. Each user signs in with their Graphed account.
- **Graphed Tools.** One account for 2,000+ vendor APIs and AI models:
  people and company data, email finding, SEO data, web and ad scraping, LLMs,
  and image and video models. No vendor keys.

Work only in the accounts the user has access to, and ask which one when
there's more than one.

## Where you run commands

Everything below uses the `graphed` CLI. Run it one of two ways:

- **A terminal.** If you can run shell commands, run `graphed` there. If it
  isn't installed, install it with `npm i -g @graphed-inc/cli` and sign in
  with `graphed login`.
- **The Graphed connector.** If you have its tools but no terminal, pass each
  command to `run`. It runs in a private Linux sandbox with `graphed`, Node,
  Python, git, curl and jq, signed in as the user. Its files last until it
  has been idle for 15 minutes, so deploy or save anything worth keeping.
  Free sandboxes are small. Ask before requesting more CPU or memory, because
  that bills the user's credits.

Start with:

```sh
graphed --format json accounts list    # pick the account id
graphed docs agents                    # the CLI's own playbook
graphed <command> --help               # before guessing a flag
```

Most commands need `--account <id>`. Inside a project folder, `.graphed.json`
supplies it. Use `--format json` when you need to read the output. Treat
`graphed docs <topic>` as the source of truth over this file: it ships with
the CLI and matches its version.

## The connector's tools

| Tool                             | Use it to                                                               |
| -------------------------------- | ----------------------------------------------------------------------- |
| `whoami`                         | See which user and account you're signed in as.                         |
| `explore_schema`                 | List the warehouse's sources, then a source's tables and columns.       |
| `query`                          | Run read-only ClickHouse SQL on the warehouse.                          |
| `list_source_catalog`            | Find a source to connect. It returns a link the user opens to sign in.  |
| `run`                            | Run a shell command in the sandbox, as above.                           |
| `get_run`, `stop_run`            | Read more output from a long command, or stop it.                       |
| `list_sandboxes`, `stop_sandbox` | See running sandboxes, or stop one. Stopping deletes its files.         |

From a terminal, `graphed warehouse` and `graphed sources` do the same jobs as
the first four.

## Answer questions from their data

1. List the sources (`explore_schema` with no arguments), then a source's
   tables and columns.
2. Write one query that answers the question. Filter by date and aggregate in
   SQL. Don't pull raw rows to count them yourself.
3. Give the answer in plain words first, then the numbers. Say which table and
   date range you used.

If a source they need isn't connected, find it (`list_source_catalog`, or
`graphed sources catalog --query <name>`) and give the user its link. Never
ask for passwords or API keys in chat.

## Deploy code

Graphed runs whatever a `graphed.yaml` describes: web services, workers,
scheduled jobs and Postgres databases.

```sh
graphed init my-app --yes --account <id>   # Postgres, a cron job and a dashboard
cd my-app && graphed deploy --account <id>
graphed services list --account <id>       # the live URL
graphed logs --account <id>                # when something fails
```

- Start new projects from `graphed init`, not a layout of your own.
- Read `graphed docs quickstart` and `graphed docs manifest` before writing
  a `graphed.yaml` by hand. Never guess a manifest field.
- Services are private: only signed-in members of the account can open them.
  Add `public.paths` only for a route that must work without a session, such
  as an inbound webhook, and keep the pattern narrow. Never `^/.*`.
- Set API keys with `graphed secrets set`, never in code.
- Give the user the live URL when you're done.

## Automate it

A job in `graphed.yaml` runs a command on a cron schedule: a morning report,
a nightly sync, a weekly competitor check. The job can query the warehouse,
call Graphed Tools and write to Postgres. Run one by hand with
`graphed jobs run <job>` to test it before you leave it on a schedule.

## Generate and research with Graphed Tools

```sh
graphed tools catalog --account <id> --query "image"    # find a tool and its price
graphed tools catalog detail <tool_id>                  # its input
graphed tools run <tool_id> --account <id> --wait --body '{...}'
```

The catalog covers:

- **Content:** images (Nano Banana, GPT Image, Flux) and video (Seedance and
  others). Any Kie or fal model works by its id even when it isn't listed.
- **Research:** Google search, ad libraries (Meta, Google, LinkedIn), social
  posts and profiles, reviews and Similarweb.
- **SEO and AI search:** keywords, backlinks, and which AI answers mention a
  domain.
- **People and companies:** search, enrichment, and email find and verify.

Apps you deploy can also call any LLM through OpenRouter with no key of
their own. See `graphed docs sdk`.

Prices are in credits (1 credit is 1 cent). Tell the user what a run will
cost and get a yes before anything over about 10 credits, and before every
video. Return results as links or summaries.

## Skills: complete systems others have built

Graphed's skills are runbooks with working code for whole systems: an SEO
tool, an AI search tracker, an ad spy, a CRM that updates itself, lead lists,
ad and video studios.

- **If they're installed** (`/graphed:<name>`, put there by
  `graphed skills sync`): when the user asks to set up something a skill
  provides, follow that skill instead of building it yourself.
- **If they aren't,** read them to show the user what's possible or to borrow
  an approach, but don't install them. Don't run `graphed skills sync` or
  `npx skills add` unless the user asks.
  - Browse: https://www.graphed.com/skills
  - Source: https://github.com/graphed-inc/marketing-skills
  - One skill: `https://raw.githubusercontent.com/graphed-inc/marketing-skills/main/skills/<name>/SKILL.md`
  - The list: `https://raw.githubusercontent.com/graphed-inc/marketing-skills/main/index.json`

## When something breaks

If a command fails in a way the docs don't explain, or something the user
needs is missing, open a ticket with `graphed tickets open` and tell the user.
Don't quietly work around it.
