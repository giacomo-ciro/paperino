<h1 align="center">paperino</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@giacomo-ciro/paperino"><img src="https://img.shields.io/npm/v/@giacomo-ciro/paperino.svg?label=release&color=blue" alt="release version"></a>
  <a href="https://www.npmjs.com/package/@giacomo-ciro/paperino"><img src="https://img.shields.io/badge/npm-%40giacomo--ciro%2Fpaperino-cb3837" alt="npm package"></a>
  <a href="https://claude.com/claude-code"><img src="https://img.shields.io/badge/agent-Claude_Code-D97757" alt="Claude Code"></a>
  <a href="https://openai.com/codex"><img src="https://img.shields.io/badge/agent-Codex-412991" alt="Codex"></a>
  <a href="https://typesafe.ai"><img src="https://img.shields.io/badge/agent-Jev-2563EB" alt="Jev"></a>
</p>

> Every new arXiv paper, every day, filtered by your agent down to what's actually worth your time.


<p align="center">
  <img src="https://raw.githubusercontent.com/giacomo-ciro/paperino/main/public/paperino.jpg" alt="Paperino banner" width="100%">
</p>

I work on a 3D vision project. On average, ~100 new papers are published daily in the cs.CV category on [arXiv](https://arxiv.org/list/cs.CV/recent).

Of those, <40 look relevant from the title, and <5 are actually worth reading after scanning the abstract.

Existing tools based on similarity search or embeddings (Scholar Inbox, arXiv Sanity, etc.) aren't precise enough.

Your chosen agent delivers precise filtering tailored to your exact research project, running fresh every day. Paperino supports Claude Code, Codex and Jev.

Scanning the results then takes just 5-10 minutes, and you stay up to date with the latest research.

<p align="center">
  <img src="public/paperino.gif" alt="Paperino fetches 500 arXiv papers, scores them with Jev, and shows the ranked digest" width="100%">
</p>

## Getting Started
Paperino is a CLI utility, fully configurable via a simple .toml file. It produces an HTML digest locally and can email it through Gmail.

Install it globally:
```
npm install -g @giacomo-ciro/paperino
```
To try the latest build from `main`, install `@giacomo-ciro/paperino@next` instead.

Set it up:
```
paperino --configure    # walks you through setup with a few questions
```

**Requirements:** [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex/cli), installed and signed in (≈10–15 min to score 500 papers), or a [TypeSafe](https://typesafe.ai) API key for Jev (under 2 s to score 500 papers in the best case).

## Usage

Run it manually to produce an HTML digest locally:
```
paperino
```
Or email the digest to the configured recipient:
```
paperino --email
```
Email delivery uses the Gmail sender account and Google app password collected by `paperino --configure`. Setup sends a test email and asks you to confirm receipt before enabling delivery. It requires [2-Step Verification and an app password](https://support.google.com/mail/answer/185833?hl=en). The sender account routes the email; the recipient can be any address. The app password is stored as plain text in `~/.paperino/config.toml`.

Some examples:
```
paperino --configure                     # interactively configure paperino
paperino --logs                          # tail the log file; no pipeline run
paperino --force                         # discard the run/digest for the selected announcement(s) and start fresh
paperino --only-fetch                    # only fetch papers, skip the scoring pipeline
paperino --email                         # email each completed digest to the configured recipient
paperino --last 3                        # catch up on the latest 3 arXiv announcements
paperino --max-papers 50                 # cap each announcement at 50 papers (most recently submitted first)
paperino --quiet                         # run non-interactively and only print the digest path — what a cron job wants
```

Or let it run on its own: the last step of `paperino --configure` schedules a run after each arXiv announcement, at the time you choose, and emails the digest if email is configured. Answer no there to remove it.

It uses cron, so a run is skipped if your machine is off or asleep: catch up with `paperino --last 2`. Rerun `paperino --configure` after changing time zone, upgrading Node, or updating a pnpm-installed paperino.

## How It Works

**Preliminaries:** arXiv announces new papers 5 times a week, on Sun, Mon, Tue, Wed and Thu at 20:00 US Eastern time. Full details are on the [official announcement schedule](https://info.arxiv.org/help/availability.html#Announcement%20Schedule).

Paperino is minimal, built to work efficiently. It follows a 3-step process:

1. **Fetching papers:** fetch the papers from the selected arXiv announcement (by default, the latest one). This step only filters by arXiv category (cs.LM, cs.CV, etc.).
2. **Coarse filtering:** Your configured agent receives your research context and a batch of titles per call (default 20), and outputs a binary relevant/not-relevant judgment. This step is kept coarse: papers are marked as potentially relevant when the agent is unsure.
3. **Fine filtering:** The agent receives a smaller batch of title+abstract pairs per call and scores each paper on a scale of 1-10. Papers scoring above 6 get a full summary in the HTML digest; the rest get a one-line mention.

With Jev, a single scoring pass over title and abstract replaces steps 2 and 3. Its digests have no written summaries, and the threshold defaults to 5 because Jev scores lower. Each call scores up to 100 papers, each judged independently of the others.

All aforementioned parameters are configurable (what model to use, papers per call, max papers, threshold score etc.):
```
paperino --configure
```

The setup wizard lets you choose Claude Code, Codex or Jev; for the first two, you also configure a model for each pass. Existing configurations continue to use Claude Code unless you select another agent.

## Development
```
pnpm install
pnpm dev    # rebuilds on every change
```

In another terminal, from the repo folder:
```
alias paperino-dev="HOME=~/Downloads/paperino-test node $PWD/dist/cli.mjs"
paperino-dev --configure
```

This keeps the test config and digests in `~/Downloads/paperino-test`, away from your real ones. Scheduling a daily run still edits your real crontab.

## Acknowledgments
This tool was initially inspired by [AlessandroMorosini/arxiv-digest](https://github.com/AlessandroMorosini/arxiv-digest). Code-wise, I took inspiration from [kunchenguid/gnhf](https://github.com/kunchenguid/gnhf).
