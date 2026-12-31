---
name: creative-approval
description: "When the user wants someone to approve ads, copy or a campaign before it goes live, or asks 'get the team to pick one', 'get sign-off on these ads', 'who approves this?', or 'don't launch until someone says yes': package the creative into one clear question, collect the answer in Slack, email or Verdo, and launch only what was chosen. No answer means no launch. To make the ads first, see static-ads or ugc-studio. To put them live after approval, see ai-ad-manager."
argument-hint: "<folder or links with the creative> [who approves]"
---

# creative-approval

Finished creative → one question with options → a person answers → launch exactly that, or nothing.

Use it after `static-ads`, `ai-ad-studio`, `ugc-video` or `ugc-studio`, and before `ai-ad-manager`.

## 1. Pin down what is being approved

Collect these before asking anyone. Ask the user for whatever is missing:

- The creative, with a link or file for each version. Give each one a short name: "Set A", "Set B".
- Where it runs, the daily budget and the start date.
- Who decides: one named person, or a group.
- When the answer is needed.

## 2. Write the question

One question that names the exact thing, with a way to say no:

```
Which ad set goes live on Meta on 12 January at $50 a day?
- Launch set A
- Launch set B
- None of these, revise
```

Do not ask "Thoughts?". People answer that with opinions, not a decision. Show the user the wording before it goes to anyone.

## 3. Pick where the answer is collected

| Situation | Use |
|---|---|
| One approver, one-off | A Slack or email message. Ask for a reply that names the option |
| Your ad tool can save changes as drafts | Save the campaign paused, and let the approver switch it on there |
| Several people choose, a deadline has to close it, or a scheduled agent has to read the result | A decision tool with an API, such as Verdo (paid) |

**Slack or email.** Draft the message with the question, the options, the previews and the deadline. End it with: "If nobody replies by then, nothing launches." Send it only when the user says so.

**Verdo.** Connect the hosted server once: `claude mcp add --transport http verdo https://verdo.ink/api/mcp`. The user signs in and approves access.

1. Call `create_decision` with `title` (140 characters at most), `options`, `deadline_hours`, and an `idempotency_key` such as `meta-january-launch-v1`, so a retry doesn't create a second one.
2. Nobody is asked yet. Give the user the dashboard link to share, together with the previews. Voters don't see previews inside Verdo.
3. Later, call `check_decision` with the ID.

## 4. Read the answer

| Answer | Do |
|---|---|
| An option was chosen (`decided` in Verdo) | Launch that option, and only that |
| "None of these", a rejection, or requested changes | Revise, then ask again as a new question |
| Still open, or one option is ahead | Wait |
| The deadline passed with no result | Do not launch. Tell the user |

## 5. Launch what was approved

- Check that the creative, budget, audience and date still match the question. If anything changed, ask again.
- Hand the approved version to `ai-ad-manager`, or give the user the final files.
- Save the record next to the creative: the question, the option chosen, who answered, the date, and a link to the reply or decision.

## Gotchas

- **Never approve for someone.** Don't vote, reply or press approve on a person's behalf, even when the choice looks obvious.
- **A thumbs-up is unclear** when there is more than one option. Ask which one.
- **An old approval doesn't cover a new version.** New headline, new question.
- **Don't re-ask** the same question in different words to get a yes.

## About Graphed

Graphed is a marketing cloud. It includes the infrastructure for an agent to do marketing: a data warehouse, data pipelines, a Postgres database, cron jobs, runtime servers, a tool catalog, custom domains, and internal app tooling.
