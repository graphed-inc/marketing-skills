# Marketing Skills for AI Agents

![Marketing Skills](marketing-skills-hero.jpg)

Skills that let your coding agent do marketing work, not only give advice. Your agent researches keywords and competitors, tracks where ChatGPT and Google AI name you, makes static and UGC video ads, edits podcasts, builds lead lists with verified emails, and deploys the tools your team uses every day. Works with Claude Code, OpenAI Codex, Cursor, Windsurf, Gemini CLI, and any agent that supports the [Agent Skills spec](https://agentskills.io).

Built by [Graphed](https://www.graphed.com/skills?ref=marketingskills). The skills run on [Graphed Tool Router](https://www.graphed.com/tools?ref=marketingskills): one account for DataForSEO, Apollo, MillionVerifier, Exa, Seedance, GPT Image, transcription and 2000+ more, so your agent needs no vendor keys. Want marketing agents built and run for you? Graphed's forward-deployed engineers set them up with your team in 5 business days. [Book&nbsp;a&nbsp;call&nbsp;→](https://www.graphed.com?ref=marketingskills)

**Contributions welcome!** Have a skill to add or a fix for one? [Open a PR](#contributing).

Have a problem or a question? [Open an issue](https://github.com/graphed-inc/marketing-skills/issues).

## What are Skills?

Skills are markdown files that give an AI agent the knowledge and the steps for one job. Add them to your project or your agent, and the agent sees when you ask for a marketing task and follows the right skill.

Most skills in this repo go one step further than advice. They hold tested code and a runbook, so your agent can deploy a working app (an SEO tool, an ad library, a lead table) or make a finished file (an ad, a video) and hand you the result.

## How Skills Work Together

Every skill uses the same base: the `graphed` CLI and Graphed Tools. Your agent logs in once, and each skill can call data vendors, AI models, the warehouse and cloud hosting through it.

<pre align="center">
                         ┌───────────────────────────────────────────┐                     
                         │         graphed CLI + Graphed Tools       │                     
                         │  (data vendors, AI models, warehouse,     │                     
                         │   hosting: used by every skill)           │                     
                         └─────────────────────┬─────────────────────┘                     
                                               │                                           
     ┌──────────────┬──────────────┬───────────┴───┬───────────────┬───────────────┐       
     ▼              ▼              ▼               ▼               ▼               ▼       
┌──────────┐  ┌───────────┐  ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌────────────┐
│  SEO &   │  │   Ads &   │  │   Video    │  │ Outbound & │  │ Analytics  │  │  Agents    │
│AI search │  │ creative  │  │            │  │   leads    │  │            │  │            │
├──────────┤  ├───────────┤  ├────────────┤  ├────────────┤  ├────────────┤  ├────────────┤
│seo       │  │google-ads │  │ugc-video   │  │outbound    │  │analytics-  │  │ai-         │
│ai-seo-   │  │ad-spy     │  │ugc-studio  │  │tam-map     │  │ dashboard  │  │ marketing- │
│ tool     │  │static-ads │  │ai-video-   │  │enrichment- │  │            │  │ agent      │
│ai-search │  │           │  │ editor     │  │ tables     │  │            │  │            │
│          │  │ai-ad-     │  │ai-story-   │  │post-       │  │            │  │            │
│          │  │ studio    │  │ shorts     │  │ engagers   │  │            │  │            │
│          │  │           │  │post-to-    │  │enrich-     │  │            │  │            │
│          │  │           │  │ video      │  │ linkedin-  │  │            │  │            │
│          │  │           │  │            │  │ engagers   │  │            │  │            │
└────┬─────┘  └─────┬─────┘  └─────┬──────┘  └─────┬──────┘  └─────┬──────┘  └─────┬──────┘
     │              │              │               │               │               │       
     └──────────────┴──────────────┴───────────┬───┴───────────────┴───────────────┘       
                                               │                                           
                          Skills hand work to each other:                                  
                            ad-spy → static-ads, ai-ad-studio, ugc-studio                  
                            ai-seo-tool ↔ ai-search                                        
                            tam-map → enrichment-tables → outbound                         
                            enrich-linkedin-engagers → post-engagers                       
</pre>

Each skill's description names the related skill to use instead, so your agent picks the right one.

## Available Skills

<!-- catalog:start -->

<table>
<tr>
<td width="33%" valign="top">
<a href="skills/seo/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/seo/thumbnails/dark.webp"><img src="skills/seo/thumbnails/light.webp" alt="SEO" width="100%"></picture></a>
<p><a href="skills/seo/SKILL.md"><b>SEO</b></a><br>Researches keywords and drafts articles. When you connect Ghost, WordPress, or Strapi, it can publish them, and it can refresh posts that are already live.</p>
</td>
<td width="33%" valign="top">
<a href="skills/google-ads/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/google-ads/thumbnails/dark.webp"><img src="skills/google-ads/thumbnails/light.webp" alt="Google Ads" width="100%"></picture></a>
<p><a href="skills/google-ads/SKILL.md"><b>Google Ads</b></a><br>Reviews the Google Ads account every day and lines up budget moves, winning keywords, and search terms to stop paying for. Nothing in the account changes until you turn that on.</p>
</td>
<td width="33%" valign="top">
<a href="skills/outbound/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/outbound/thumbnails/dark.webp"><img src="skills/outbound/thumbnails/light.webp" alt="Cold email" width="100%"></picture></a>
<p><a href="skills/outbound/SKILL.md"><b>Cold email</b></a><br>Connects to Instantly, keeps a playbook for each campaign, and drafts replies or sends them for you.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/analytics-dashboard/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/analytics-dashboard/thumbnails/dark.webp"><img src="skills/analytics-dashboard/thumbnails/light.webp" alt="Analytics Dashboard" width="100%"></picture></a>
<p><a href="skills/analytics-dashboard/SKILL.md"><b>Analytics Dashboard</b></a><br>Build an analytics dashboard from the data in your warehouse.</p>
</td>
<td width="33%" valign="top">
<a href="skills/feedback/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/feedback/thumbnails/dark.webp"><img src="skills/feedback/thumbnails/light.webp" alt="Feedback" width="100%"></picture></a>
<p><a href="skills/feedback/SKILL.md"><b>Feedback</b></a><br>Asks you to open a Graphed ticket when the product or the docs are wrong or missing.</p>
</td>
<td width="33%" valign="top">
<a href="skills/post-to-video/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/post-to-video/thumbnails/dark.webp"><img src="skills/post-to-video/thumbnails/light.webp" alt="Post to video" width="100%"></picture></a>
<p><a href="skills/post-to-video/SKILL.md"><b>Post to video</b></a><br>Turns one X or LinkedIn post into a short motion-graphic video, timed to a music beat.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/tesseract-motion/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/tesseract-motion/thumbnails/dark.webp"><img src="skills/tesseract-motion/thumbnails/light.webp" alt="Tesseract motion" width="100%"></picture></a>
<p><a href="skills/tesseract-motion/SKILL.md"><b>Tesseract motion</b></a><br>Builds an editable motion graphic in Tesseract: type, diagrams, lower thirds, and overlays on footage.</p>
</td>
<td width="33%" valign="top">
<a href="skills/enrich-linkedin-engagers/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/enrich-linkedin-engagers/thumbnails/dark.webp"><img src="skills/enrich-linkedin-engagers/thumbnails/light.webp" alt="LinkedIn engagers" width="100%"></picture></a>
<p><a href="skills/enrich-linkedin-engagers/SKILL.md"><b>LinkedIn engagers</b></a><br>Pulls people who engaged with a LinkedIn profile or post, finds their emails, and verifies which ones can be delivered.</p>
</td>
<td width="33%" valign="top">
<a href="skills/post-engagers/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/post-engagers/thumbnails/dark.webp"><img src="skills/post-engagers/thumbnails/light.webp" alt="Post engagers" width="100%"></picture></a>
<p><a href="skills/post-engagers/SKILL.md"><b>Post engagers</b></a><br>Deploys a LinkedIn lead tool for your team. Paste a post, or track a profile every day, and get everyone who reacted or commented, with their profile and a verified work email.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/enrichment-tables/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/enrichment-tables/thumbnails/dark.webp"><img src="skills/enrichment-tables/thumbnails/light.webp" alt="Enrichment tables" width="100%"></picture></a>
<p><a href="skills/enrichment-tables/SKILL.md"><b>Enrichment tables</b></a><br>Deploys a spreadsheet for lead lists. Each column finds something for every row: people, work emails, phone numbers, company data, or AI research, and you export the result as CSV.</p>
</td>
<td width="33%" valign="top">
<a href="skills/static-ads/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/static-ads/thumbnails/dark.webp"><img src="skills/static-ads/thumbnails/light.webp" alt="Static ads" width="100%"></picture></a>
<p><a href="skills/static-ads/SKILL.md"><b>Static ads</b></a><br>Reads a brand's current ads and website, then generates static Meta ads aimed at the angles those ads miss.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ugc-video/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ugc-video/thumbnails/dark.webp"><img src="skills/ugc-video/thumbnails/light.webp" alt="UGC video" width="100%"></picture></a>
<p><a href="skills/ugc-video/SKILL.md"><b>UGC video</b></a><br>Turns a script into a finished vertical talking-head video ad. A cloned voice reads the script, the avatar is rendered speaking it, and missed words are fixed on your machine.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/ugc-studio/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ugc-studio/thumbnails/dark.webp"><img src="skills/ugc-studio/thumbnails/light.webp" alt="UGC studio" width="100%"></picture></a>
<p><a href="skills/ugc-studio/SKILL.md"><b>UGC studio</b></a><br>Deploys a video studio for your team. Write scripts from your website, pick avatars, and render a grid of talking-head ads in parallel, each checked word by word against the script.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ad-spy/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ad-spy/thumbnails/dark.webp"><img src="skills/ad-spy/thumbnails/light.webp" alt="Ad spy" width="100%"></picture></a>
<p><a href="skills/ad-spy/SKILL.md"><b>Ad spy</b></a><br>Deploys a competitor ad library that pulls Meta, Google and LinkedIn ads every day, grades every landing page those ads send traffic to, and maps what your buyers say that no competitor ad says yet, with ad ideas for each gap.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-video-editor/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-video-editor/thumbnails/dark.webp"><img src="skills/ai-video-editor/thumbnails/light.webp" alt="AI video editor" width="100%"></picture></a>
<p><a href="skills/ai-video-editor/SKILL.md"><b>AI video editor</b></a><br>Deploys a video review and editing app for your team. Upload your cameras and mics, and your agent cuts the episode, renders it in minutes, and applies the notes you leave on the video.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/ai-seo-tool/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-seo-tool/thumbnails/dark.webp"><img src="skills/ai-seo-tool/thumbnails/light.webp" alt="AI SEO tool" width="100%"></picture></a>
<p><a href="skills/ai-seo-tool/SKILL.md"><b>AI SEO tool</b></a><br>Deploys an SEO app for your team and your agent. Research keywords, backlinks and competitors, find the keywords and links they have that you don't, track rankings every day, and see where AI answers mention you.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-marketing-agent/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-marketing-agent/thumbnails/dark.webp"><img src="skills/ai-marketing-agent/thumbnails/light.webp" alt="AI marketing agent" width="100%"></picture></a>
<p><a href="skills/ai-marketing-agent/SKILL.md"><b>AI marketing agent</b></a><br>Deploys an AI teammate into your Slack. Mention it or send it a message and it pulls your numbers, researches, and makes files with your Graphed data and tools, then answers in the thread with tables, charts and next-step buttons. It remembers your company and shows what each task cost.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-search/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-search/thumbnails/dark.webp"><img src="skills/ai-search/thumbnails/light.webp" alt="AI search" width="100%"></picture></a>
<p><a href="skills/ai-search/SKILL.md"><b>AI search</b></a><br>Deploys an AI search tracker for your team and your agent. See how often ChatGPT, Google AI, Gemini, Copilot, Perplexity and Claude name you or a competitor for the questions your buyers ask, which pages they cite, and how many visits AI sends you.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/tam-map/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/tam-map/thumbnails/dark.webp"><img src="skills/tam-map/thumbnails/light.webp" alt="TAM map" width="100%"></picture></a>
<p><a href="skills/tam-map/SKILL.md"><b>TAM map</b></a><br>Deploys a market map for your team. It builds your full list of target companies from your website, scores how well each one fits, watches for buying signals like funding, hiring and news, and writes today's list of accounts to contact with a first email.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-story-shorts/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-story-shorts/thumbnails/dark.webp"><img src="skills/ai-story-shorts/thumbnails/light.webp" alt="AI story shorts" width="100%"></picture></a>
<p><a href="skills/ai-story-shorts/SKILL.md"><b>AI story shorts</b></a><br>Turns a true story or a person's crazy facts into a 30–60 second vertical cartoon short. Your agent checks the facts, writes the script, designs the characters, animates every shot and edits it with a narrator voice, captions and music.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-ad-studio/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-ad-studio/thumbnails/dark.webp"><img src="skills/ai-ad-studio/thumbnails/light.webp" alt="AI ad studio" width="100%"></picture></a>
<p><a href="skills/ai-ad-studio/SKILL.md"><b>AI ad studio</b></a><br>Deploys an ad maker for your team. Give it your product photos and one line about the ad, and your agent makes a finished static ad where the product, the background and every line of text are separate layers you can move and change, then export as a PNG. It can also split an ad you already have into layers.</p>
</td>
</tr>
<tr>
<td width="33%" valign="top">
<a href="skills/ai-crm/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-crm/thumbnails/dark.webp"><img src="skills/ai-crm/thumbnails/light.webp" alt="AI CRM" width="100%"></picture></a>
<p><a href="skills/ai-crm/SKILL.md"><b>AI CRM</b></a><br>Deploys a CRM for your team that fills itself in. Connect your email, calendar and meeting notes, and your agent keeps every company, person and deal up to date, shows the email or call behind each value, writes follow-up drafts for you to send, and tells you each morning the 3 things to do today.</p>
</td>
<td width="33%" valign="top">
<a href="skills/ai-ad-manager/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/ai-ad-manager/thumbnails/dark.webp"><img src="skills/ai-ad-manager/thumbnails/light.webp" alt="AI Ad Manager" width="100%"></picture></a>
<p><a href="skills/ai-ad-manager/SKILL.md"><b>AI Ad Manager</b></a><br>Deploys an ad manager for your team. It shows Meta and Google Ads spend next to the deals each channel brought in, keeps every creative in one library, holds new ads for approval, and lists the losing ads and wasted search terms to cut. Nothing in your ad accounts changes until you turn that on.</p>
</td>
<td width="33%" valign="top">
<a href="skills/tam-database/SKILL.md"><picture><source media="(prefers-color-scheme: dark)" srcset="skills/tam-database/thumbnails/dark.webp"><img src="skills/tam-database/thumbnails/light.webp" alt="TAM Database" width="100%"></picture></a>
<p><a href="skills/tam-database/SKILL.md"><b>TAM Database</b></a><br>Deploys one shared database of your target accounts. Import your list, and it keeps every value with its source and date, hides customers and open deals using HubSpot, ranks the accounts to work now, and only buys missing data after you approve the cost. Your team's agents read it through a simple API.</p>
</td>
</tr>
</table>

<!-- catalog:end -->

## Installation

### Option 1: CLI Install (Recommended)

Use [npx skills](https://github.com/vercel-labs/skills) to install the skills straight into your agent:

```bash
# Install all skills
npx skills add graphed-inc/marketing-skills

# Install specific skills
npx skills add graphed-inc/marketing-skills --skill ai-seo-tool static-ads

# List available skills
npx skills add graphed-inc/marketing-skills --list
```

The CLI finds the agents you have installed and asks where to install. For Claude Code it installs into `.claude/skills/`; other agents share `.agents/skills/`.

> [!TIP]
> If you run the command from **inside** an agent session (for example, you ask Claude Code to install the skills), the CLI runs without prompts and can install only to `.agents/skills/`, which Claude Code does not read. Name the agent:
>
> ```bash
> npx skills add graphed-inc/marketing-skills -a claude-code
> ```

### Option 2: Claude Code Plugin

Install with Claude Code's plugin system:

```bash
# Add the marketplace
/plugin marketplace add graphed-inc/marketing-skills

# Install all marketing skills
/plugin install marketing-skills@graphed
```

> **Note:** `/plugin` works only in an interactive Claude Code session. In Claude Code on the web, GitHub Actions, or other remote sessions, use **Option 1** or the same commands from your terminal:
>
> ```bash
> claude plugin marketplace add graphed-inc/marketing-skills
> claude plugin install marketing-skills@graphed
> ```

### Option 3: OpenAI Codex Plugin

```bash
# Add the marketplace
codex plugin marketplace add graphed-inc/marketing-skills

# Then browse and install from inside a Codex session
/plugins
```

Select **marketing-skills** to install all skills. To get new releases later, run `codex plugin marketplace upgrade`.

### Option 4: Graphed CLI

The `graphed` CLI installs these skills for Claude Code, Cursor, Codex, Gemini CLI and OpenCode, and keeps them current in the background:

```bash
npm i -g @graphed-inc/cli
graphed login
graphed skills sync
```

The skills then show up as `/graphed:<skill>`, for example `/graphed:ai-seo-tool`, `/graphed:seo`, `/graphed:google-ads`, and `/graphed:outbound`.

### Option 5: Clone and Copy

```bash
git clone https://github.com/graphed-inc/marketing-skills.git
mkdir -p .agents/skills
cp -r marketing-skills/skills/* .agents/skills/
```

### Option 6: Git Submodule

```bash
git submodule add https://github.com/graphed-inc/marketing-skills.git .agents/marketing-skills
```

Then point your agent at `.agents/marketing-skills/skills/`.

### Option 7: Fork and Customize

1. Fork this repository.
2. Change the skills for your team.
3. Clone your fork into your projects.

## What You Need

- A coding agent (Claude Code, Codex, Cursor, or another agent that reads skills).
- For skills that call vendors, deploy apps or read your data: the `graphed` CLI and a Graphed account (`npm i -g @graphed-inc/cli`, then `graphed login`). Each skill tells your agent to say the cost in Graphed credits before any paid run.

## Usage

After you install them, ask your agent for the marketing job in normal words:

```
"Find the keywords my competitors rank for that I don't"
→ Uses ai-seo-tool

"Does ChatGPT recommend us when people ask for the best X?"
→ Uses ai-search

"Show me every ad my top 3 competitors ran this month"
→ Uses ad-spy

"Make 5 static Meta ads for acme.com"
→ Uses static-ads

"Make a Christmas ad for this product that I can edit layer by layer"
→ Uses ai-ad-studio

"Turn this script into a talking-head video ad"
→ Uses ugc-video

"Build me a list of 200 target accounts with buying signals"
→ Uses tam-map

"Get everyone who commented on this LinkedIn post, with emails"
→ Uses enrich-linkedin-engagers
```

You can also call a skill directly. The name depends on how you installed it:

| Installed with | Call it as |
|---|---|
| `npx skills`, clone and copy, submodule | `/ai-seo-tool`, `/static-ads`, `/ugc-video` |
| Claude Code or Codex plugin | `/marketing-skills:ai-seo-tool`, `/marketing-skills:static-ads` |
| Graphed CLI (`graphed skills sync`) | `/graphed:ai-seo-tool`, `/graphed:static-ads` |

## Skill Categories

### SEO & AI Search
- `seo` - Keyword research, article drafts, CMS publishing, refreshes
- `ai-seo-tool` - Ahrefs-style keyword, backlink, rank tracking and site audit app
- `ai-search` - Where ChatGPT, Google AI, Gemini, Perplexity and Claude name you (GEO / AEO)

### Ads & Creative
- `google-ads` - Daily Google Ads review: budgets, winners, wasted search terms
- `ad-spy` - Competitor ad library and positioning gaps
- `static-ads` - On-brand static Meta ads aimed at gaps in current ads
- `ai-ad-studio` - Static ads with the product, background and every line of text as editable layers
- `creative-approval` - One question to get ads approved, then launch only what was chosen

### Video
- `ugc-video` - One script to one talking-head video ad
- `ugc-studio` - Scripts × avatars grid of UGC ads, rendered in parallel
- `ai-video-editor` - Multi-camera podcast edits with review links
- `ai-story-shorts` - True stories as animated vertical shorts
- `post-to-video` - An X or LinkedIn post as a motion-graphic video

### Outbound & Leads
- `outbound` - Instantly campaigns, playbooks and reply drafts
- `tam-map` - Total addressable market, buying signals, today's accounts to work
- `enrichment-tables` - Clay-style enrichment table with email waterfalls
- `post-engagers` - LinkedIn engagers as a daily lead list
- `enrich-linkedin-engagers` - One-off pull of a post's or profile's engagers with verified emails

### Analytics
- `analytics-dashboard` - Dashboards and KPIs from your warehouse data

### Agents
- `ai-marketing-agent` - An AI teammate in your Slack with your data and tools

## Contributing

Have a way to make a skill better, or a new skill? PRs and issues are welcome.

This repo is published from Graphed's main codebase. When we accept a PR, a maintainer copies it there and it ships in the next release. Read [AUTHORING.md](AUTHORING.md) for the layout, the rules for skill and kit files, and how the catalog above is made.

## License

[MIT](LICENSE). Use these however you want.
