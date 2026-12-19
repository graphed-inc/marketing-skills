---
name: graphed
description: "How to get marketing work done with the Graphed connector. Use when the user asks what Graphed can do, or wants to answer questions from their marketing and business data, track competitors' ads, build a TAM map or list of target accounts, build or deploy an analytics dashboard or report, connect a data source, or run anything in their Graphed account."
---

# Graphed

Graphed is the Marketing Engineering Cloud. One Graphed account gives the
user:

- **Their live business data:** ad spend, revenue, traffic and pipeline,
  synced from 750+ sources such as Google Ads, Meta, Shopify, Stripe, GA4 and
  HubSpot into a private warehouse.
- **A cloud:** dashboards, apps and scheduled jobs that keep running after
  the chat ends. Only signed-in members of the account can open them.
- **Graphed Tools:** 2,000+ data and research tools on one bill, such as ad
  libraries, company and people search, SEO data and web search. No vendor
  keys.

Everything happens through the Graphed connector, signed in as the user.
Work only in the accounts they connected, and ask which one when there's
more than one.

## The connector's tools

| Tool                             | Use it to                                                              |
| -------------------------------- | ---------------------------------------------------------------------- |
| `whoami`                         | See the user and the accounts this connection can use.                 |
| `explore_schema`                 | List the warehouse's sources, then a source's tables and columns.      |
| `query`                          | Run read-only SQL on the warehouse.                                    |
| `list_source_catalog`            | Find a source to connect. It returns a link the user opens to sign in. |
| `run`                            | Run a `graphed` command in the user's private cloud sandbox.           |
| `get_run`, `stop_run`            | Read more output from a long command, or stop it.                      |
| `list_sandboxes`, `stop_sandbox` | See running sandboxes, or stop one. Stopping deletes its files.        |

`run` executes on Graphed's servers, never on the user's computer. The
sandbox has the `graphed` CLI signed in as this connection, with the same
access. Start a session with `graphed --format json accounts list` to get
the account id, pass `--account <id>` to commands that need it, and run
`graphed <command> --help` before guessing a flag. Sandbox files are deleted
after 15 idle minutes, so deploy or save anything worth keeping. Free
sandboxes are small: ask before requesting more CPU or memory, because that
bills credits.

## Costs

Answering questions from the warehouse is included. Graphed Tools, deploys
and larger sandboxes use credits (1 credit is 1 cent). Check the price with
`graphed tools catalog detail <tool_id>`, tell the user what a run will cost,
and get a yes before anything over about 10 credits.

## Answer questions from their data

1. Call `explore_schema` with no arguments to list sources, then again for
   the tables and columns of the source that fits.
2. Write one `query` that answers the question. Filter by date and aggregate
   in SQL instead of pulling raw rows.
3. Answer in plain words first, then the numbers. Say which table and date
   range you used.

If a source they need isn't connected, call `list_source_catalog` and give
the user its link. Never ask for passwords or API keys in chat.

## Track competitors' ads

1. Find the ad tools: `graphed tools catalog --account <id> --query "ads"`.
   Meta's Ad Library costs a fraction of a credit per ad. B2B ads, including
   LinkedIn, cost a few credits per ad, so cap how many you pull.
2. Read a tool's input with `graphed tools catalog detail <tool_id>`, then
   run it: `graphed tools run <tool_id> --account <id> --wait --body '{...}'`.
3. Group the ads by hook, offer and format, say which angles the competitor
   tests most, and list where the ads send traffic. Quote the ad copy you
   base each point on.

To keep watching, deploy a scheduled job that pulls new ads every day (see
Build and deploy).

## Build a TAM map

1. Ask what they sell and who buys it, unless their website or earlier
   messages already say.
2. Find matching companies with company search tools
   (`graphed tools catalog --account <id> --query "company"`). Start small,
   such as 25 companies, and widen only if the user asks.
3. Score each company for fit, with a one-line reason.
4. Name the best person to contact at each, by role and name. Look up work
   emails only if the user asks, and say the cost first.

Contact details come from third-party providers such as Apollo, LeadMagic,
Wiza and Sumble. Use them only for the user's own business outreach, pull
only the people the task needs, and drop anyone who has asked not to be
contacted. Return the list as a table.

## Build and deploy a dashboard

Graphed runs whatever a `graphed.yaml` describes: web services, scheduled
jobs and Postgres databases.

```sh
graphed init my-dashboard --yes --account <id>   # a working dashboard, a job and Postgres
cd my-dashboard && graphed deploy --account <id>
graphed services list --account <id>             # the live URL
graphed logs --account <id>                      # when something fails
```

- Start from `graphed init`, then change its queries and charts to answer
  the user's question. Check the tables with `explore_schema` first.
- Read `graphed docs manifest` before editing `graphed.yaml`. Never guess a
  field.
- Dashboards are private: only signed-in members of the account can open
  them. Keep them that way unless the user asks.
- A job in `graphed.yaml` runs on a cron schedule, such as a Monday report
  or a daily ad pull. Test it once with `graphed jobs run <job>`.
- Give the user the live URL when you're done.

## See more of what's possible

Graphed publishes complete, tested systems people build on it: an SEO tool,
an AI search tracker, an ad spy, a CRM that updates itself, lead lists and
analytics dashboards. Point the user to https://www.graphed.com/skills to
browse them.

## When something breaks

If a command fails in a way its `--help` and `graphed docs` don't explain,
open a ticket with `graphed tickets open` and tell the user. Don't quietly
work around it.
