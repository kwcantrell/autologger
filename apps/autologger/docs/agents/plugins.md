---
title: Plugins
section: agents
order: 20
description: The AutoLogger Claude Code plugins — what each plugin and skill does, and how to install them.
---

# Plugins

AutoLogger has ready-made Claude Code skills for working with your sessions: imports, transcript
cleanup, chapters, logged moments, dashboards, the show wiki, questions, compilations and briefs.
A skill is a set of instructions Claude follows when your request matches it, using AutoLogger's
MCP tools.

The plugins live in the [Nrvo repository](https://github.com/nrvo-ai/nrvo), which holds
AutoLogger, under [`plugins/`](https://github.com/nrvo-ai/nrvo/tree/main/plugins); the
repository is also the marketplace.

## Install

```sh
claude plugin marketplace add nrvo-ai/nrvo
claude plugin install autologger@nrvo
```

Inside Claude Code the same works with `/plugin marketplace add …` and `/plugin install …`.

The marketplace was renamed from `autologger` to `nrvo` when the repository moved to
`nrvo-ai/nrvo`. If you added it earlier as `autologger` (from `kwcantrell/autologger` or the older
`kwcantrell/autologger-marketplace`), remove it first (`claude plugin marketplace remove autologger`)
and add the new one; plugins are now installed as `<plugin>@nrvo`. The `autologger-ask` plugin is
now part of `autologger`.

When you install `autologger`, Claude Code asks for your **AutoLogger URL**: your server's address
without a trailing slash, such as `https://autologger.example.com`. The plugin connects to
`<your URL>/mcp` and signs in through your browser the first time; run `/mcp` to sign in. If you
already added the server by hand, see [Connecting agents](/docs/agents/connecting-agents).

## Use a skill

Ask in plain words, such as "chapter yesterday's episode", and Claude picks the matching skill. Or
run one by name, such as `/autologger:session-topics`. Everything a skill writes is attributed to
you plus the client name, and can be undone from the session's Agents tab. Wiki pages, event
buttons and show settings belong to the show, not a session: undo those from the show's **Changes** page.

## autologger

For producers and operators.

| Skill                            | What it does                                                                                                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/autologger:import-videos`      | Imports a YouTube video or playlist into a show, one session per video (optionally with its YouTube comments), then optionally annotates each one. Also sets up the team's YouTube sign-in.                                                   |
| `/autologger:import-files`       | Imports local audio or video files into a show, one session per file (a folder, a CSV manifest of titles and dates, or a few files), or adds a recording to an existing session.                                                              |
| `/autologger:transcript-cleanup` | Fixes systematic transcription mistakes (misheard names and terms, numbers, spoken math), names speakers and notes what changed.                                                                                                              |
| `/autologger:session-topics`     | Generates or rewrites a session's topics (chapters) from its transcript.                                                                                                                                                                      |
| `/autologger:log-moments`        | Finds moments you describe (laughs, ad reads, guest intros, quotable lines) and logs them with the show's event buttons.                                                                                                                      |
| `/autologger:session-dashboard`  | Designs and saves a dashboard for a session: event counts, talk time, topic timeline, custom stats.                                                                                                                                           |
| `/autologger:show-wiki`          | Writes one session's recap and keeps the people, running-bit and topic pages up to date.                                                                                                                                                      |
| `/autologger:knowledge-graph`    | Makes a whole show searchable as a [knowledge graph](/docs/agents/knowledge-graph): conventions, one read per session (cleanup, topics, events, recap), shared entity pages, then a check. Level `recaps` skips cleanup, topics and events.   |
| `/autologger:ask`                | Answers "when did we talk about X" or "what has Tom said about pricing" with session titles and timecode ranges, including moments viewers flagged in YouTube comments. Saves answers that span two or more sessions as cited question pages. |
| `/autologger:compile-clips`      | Turns ranges, or a question page's citations, into one MP4 built by the server from the YouTube sources.                                                                                                                                      |
| `/autologger:session-brief`      | Read-only. Writes an editor's or producer's brief in chat: rundown, highlights, clip candidates, problems, follow-ups.                                                                                                                        |
| `/autologger:report-issue`       | Files a GitHub issue when a tool or skill got in the way, or for work left for later.                                                                                                                                                         |

It also has two agents: `session-document`, which `knowledge-graph` runs on many sessions in
parallel, and `session-scan`, which `ask` runs to read sessions end to end when search leaves them
unresolved.

## study

For people running a [Study](https://github.com/nrvo-ai/nrvo/blob/main/apps/study/docs/study.md) research wiki: the `research-wiki` pipeline
skill and its source-reader, synthesizer, theme-writer and skill-builder agents, and `survey`, which answers
questions about a whole space community by community, from their theme pages where they are current (with
its community-reader agent). Add the Study MCP server under
the name `study` first.

## Plugins for contributors

`nrvo-dev` is for people changing AutoLogger itself: a guided first tour, the pull request
workflow, a guide for each area of the code, review, QA and design agents, and guard hooks. See
[Contributing](/docs/developers/contributing).

## Without the plugins

Any MCP client can use AutoLogger's tools directly. The server describes each tool for agents, and
offers three prompts: `generate_topics`, `build_dashboard` and `update_show_wiki`.
