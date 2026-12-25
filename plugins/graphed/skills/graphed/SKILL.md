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

- **Accounts:** see who is signed in and which accounts this connection can
  use.
- **Schema:** list the warehouse's sources, then a source's tables and
  columns.
- **Query:** run read-only SQL on the warehouse.
- **Source catalog:** find a source to connect. It returns a link the user
  opens to sign in.
- **Run:** do everything else, such as using Graphed Tools and deploying. It
  works in the user's private cloud sandbox, on Graphed's servers and never on
  the user's computer. Companion tools read more output from long work, stop
  it, and list or stop sandboxes.

The Run tool's own description explains how to use it. Before the first piece
of work, read the built-in help and the guide for assistants that come with
Graphed, and look up an option there instead of guessing it. Find the account
first, and name it in every request that needs one.

Sandbox files are deleted after 15 idle minutes, so deploy or save anything
worth keeping. Free sandboxes are small: ask before requesting more processor
or memory, because that bills credits.

## Costs

Answering questions from the warehouse is included. Graphed Tools, deploys
and larger sandboxes use credits (1 credit is 1 cent). Look up a tool's price
in the Graphed Tools catalog, tell the user what the work will cost, and get a
yes before anything over about 10 credits.

## Answer questions from their data

1. List the sources in the warehouse, then the tables and columns of the
   source that fits.
2. Write one query that answers the question. Filter by date and aggregate
   in SQL instead of pulling raw rows.
3. Answer in plain words first, then the numbers. Say which table and date
   range you used.

If a source they need isn't connected, find it in the source catalog and give
the user its link. Never ask for passwords or keys in chat.

## Track competitors' ads

1. Use the Run tool to search the Graphed Tools catalog for ad tools. Use
   these instead of a web search, because they return the live ads. Meta's Ad
   Library costs a fraction of a credit per ad. B2B ads, including LinkedIn,
   cost a few credits per ad, so cap how many you pull.
2. Read the tool's details in the catalog for its inputs and price, then run
   it and wait for the result.
3. Group the ads by hook, offer and format, say which angles the competitor
   tests most, and list where the ads send traffic. Quote the ad copy you
   base each point on.

To keep watching, deploy a scheduled job that pulls new ads every day (see
Build and deploy a dashboard).

## Build a TAM map

1. Ask what they sell and who buys it, unless their website or earlier
   messages already say.
2. Find matching companies with the company search tools in the Graphed Tools
   catalog. Start small, such as 25 companies, and widen only if the user
   asks.
3. Score each company for fit, with a one-line reason.
4. Name the best person to contact at each, by role and name. Look up work
   emails only if the user asks, and say the cost first.

Contact details come from third-party providers such as Apollo, LeadMagic,
Wiza and Sumble. Use them only for the user's own business outreach, pull
only the people the task needs, and drop anyone who has asked not to be
contacted. Return the list as a table.

## Build and deploy a dashboard

A Graphed project has a manifest that describes what it runs: web services,
scheduled jobs and Postgres databases.

1. Use the Run tool to create a new project from Graphed's starter. It comes
   with a working dashboard, a scheduled job and a database.
2. Check the warehouse tables, then change the starter's queries and charts to
   answer the user's question.
3. Read Graphed's manifest guide before editing the manifest. Never guess a
   field.
4. Deploy it to the user's account, then list the account's services to get
   the live link. If something fails, read the logs.
5. Give the user the live link.

Dashboards are private: only signed-in members of the account can open them.
Keep them that way unless the user asks. For a Monday report or a daily ad
pull, set the job's schedule in the manifest and test the job once by hand.

## See more of what's possible

Graphed publishes complete, tested systems people build on it: an SEO tool,
an AI search tracker, an ad spy, a CRM that updates itself, lead lists and
analytics dashboards. Point the user to the Skills page on Graphed's website
to browse them.

## When something breaks

If something fails in a way Graphed's help and guides don't explain, open a
support ticket through the Run tool and tell the user. Don't quietly work
around it.
