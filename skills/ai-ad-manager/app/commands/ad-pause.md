---
description: Report what the AI Ad Manager pause engine retired — reads the latest daily sweep from the app and posts a digest to your ads channel. Also triggers an on-demand sweep or previews what would be paused.
---

# /ad-pause

Tells the team what the automatic ad pauser did, and why, in your ads chat channel.

**Pausing is not this command's job.** The Graphed cron job `pause-sweep` (in
`graphed.yaml`) evaluates every active Meta ad each day, pauses the losers and
records every decision in Postgres. That half runs in the cloud so it cannot be
stopped by a sleeping laptop or a missing connector.

This command is the **reporting** half: it reads the sweep back and posts the
message. Reporting may be late; the decisions are durable and the dashboard
(`/#pauser`) shows them anyway.

## Usage

```
/ad-pause                 # report the latest sweep → post to the channel
/ad-pause preview         # what WOULD be paused right now (live dry run, nothing recorded)
/ad-pause run             # trigger a sweep now, then report it
/ad-pause full            # same report, with the full reason per ad
/ad-pause 7               # report a past sweep by run id
/ad-pause preview --quiet # print the digest here, don't post
```

## Setup

Set these once for the person running the command:

- `AD_PAUSE_REPORT` = absolute path to this app's `bin/pause-report.js`
- `AD_PAUSE_CHANNEL` = the chat channel id to post to

The report tool signs in to the private app itself (a Graphed session cookie from
`graphed services list`), so the `graphed` CLI must be signed in.

## Steps

### 1. Pull the sweep

Call the tool by **absolute path**; do not `cd` into the repo first (Node can fail to
resolve a working directory under some launch agents with `EPERM ... uv_cwd`, and the
tool does not need the repo as cwd).

```sh
node "$AD_PAUSE_REPORT"                # latest recorded sweep (default)
node "$AD_PAUSE_REPORT" --preview      # live dry-run hit list
node "$AD_PAUSE_REPORT" --run          # trigger a sweep, then report it
node "$AD_PAUSE_REPORT" --full         # full reasons
node "$AD_PAUSE_REPORT" --run-id <n>   # a past sweep
```

Map the user's words to flags: "preview" / "what would it pause" → `--preview`;
"run" / "sweep now" → `--run`; "full" / "why" → `--full`; a bare number →
`--run-id <n>`.

**Exit code 3** = the tool failed. Read stderr before naming a cause: usually the
app is unreachable or the `graphed` CLI is not signed in (`graphed services list`);
an `EPERM ... uv_cwd` line is the working-directory problem above. Say what the
error said and stop; never invent a digest.

If the tool prints `No pause sweeps have run yet.`, say so and offer `/ad-pause run`.
Do not post an empty digest.

### 2. Post it, verbatim

Send the tool's stdout to the channel **exactly as printed** with the chat
connector's send-message tool (e.g. Slack `slack_send_message`, channel
`$AD_PAUSE_CHANNEL`).

**Do not convert to Slack mrkdwn.** The connector takes standard markdown
(`**bold**`, `[text](url)`) and converts it itself; converting first turns bold into
italic and links into literal angle brackets. (A raw incoming webhook is different:
it needs mrkdwn.)

Keep every number as printed; do not round, summarize or reorder the ad list — the
numbers let a reviewer tell whether each call was right. If a digest ever exceeds the
message limit, post the header plus the rule sections and link the dashboard for the
rest rather than cutting mid-list.

Do not @-mention the person whose account posts: Slack never notifies you about your
own message.

Skip this step if the user passed `--quiet` or asked not to post.

### 3. Report back here

One or two lines: how many ads were paused (or would be), the biggest single waste
retired, and anything a guardrail protected that is worth noticing. Then the
dashboard link (`<app url>/#pauser`).

If the digest header says **DRY RUN**, say so: "we paused 25 ads" and "we found 25
ads to pause" are easy to confuse.

## The rules

The authority is `src/pauser.js` and the README; summarized here so the command can
answer "why was this paused?" without reading code. Numbers are the defaults (all
tunable with `PAUSER_*` env).

| Rule | Fires when |
|---|---|
| `dead_clicks` | ≥ 1,000 impressions in 14d and ≤ 1 click |
| `peer_ctr` | CTR < 50% of its ad set's peer CTR on both 7d and 14d |
| `concept_no_conversions` | concept spend since launch ≥ the limit with zero conversions |
| `active_cap` | ad set over the active-ad cap → overflow retired, starved first |

**Priority matters.** The first three judge an ad on its own numbers and draw from
the full per-run budget. `active_cap` only judges crowding, so it spends what the
others leave and has its own smaller quota. A digest that is all `active_cap` means
nothing was failing that day; say so.

Guardrails: **any ad with a conversion is never paused** (CTR does not predict
conversion; a low-CTR ad can be the best converter); never take an ad set to zero
active ads; new ads are exempt from `peer_ctr` and `active_cap` for a grace window;
ad sets with almost no spend are skipped by the cap; a per-run pause limit; ads the
engine already paused stay out until a person resumes them.

## Two locks

Nothing is paused for real unless **both** `PAUSER_LIVE` and `ACTUATOR_LIVE` are
`"true"` for the project (and listed under `jobs.pause-sweep.env`).

A secret change alone does not take effect: `graphed deploy` rolls out only when the
image changes. To flip a lock:

```sh
graphed secrets set PAUSER_LIVE      # true to arm, false to disarm
# bump "version" in package.json so the image differs
graphed deploy
```

Then check the RUNNING process, not the deploy log: `GET <app url>/health` →
`pauser.armed`.

## Notes

- **Never change ad state from this command.** Resume goes through the dashboard's
  Resume button (`POST /api/pauser/resume/:adId`), which records the override; a
  person disagreeing with the engine is the best recalibration signal there is.
- If someone pushes back on a pause, capture which ad and why. That maps to a
  threshold (`PAUSER_PEER_CTR_RATIO`, `PAUSER_ACTIVE_CAP`,
  `PAUSER_CONCEPT_SPEND_LIMIT`, `PAUSER_NEW_AD_GRACE_DAYS`): recalibration is
  `graphed secrets set` + deploy, never a code change.
