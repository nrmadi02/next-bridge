# AI agents

next-bridge is newer than what most AI models have learned. Without help, a coding agent guesses the names of functions, or writes a `fetch` by hand. A [skill](https://agentskills.io) teaches it the library: how to write a route in Go or TypeScript, how to call it, how to check the result, and which mistakes to avoid.

## Install the skill

In the folder of your app:

```bash
npx skills add nrmadi02/next-bridge
```

`npx next-go-bridge init` names this command too, but does not run it.

[`skills`](https://github.com/vercel-labs/skills) is a tool from Vercel. It asks which agents you use, and puts the skill in the folder that they read:

| Agent | Folder in your app |
|---|---|
| Claude Code | `.claude/skills/next-go-bridge/` |
| Codex, Antigravity, opencode | `.agents/skills/next-go-bridge/` |

Commit these folders, so that everyone who works on the app has the skill. After an update of next-bridge, run `npx skills update next-go-bridge`.

The skill is also in the npm package. To install the one of your version, or without access to GitHub, run `npx skills add ./node_modules/next-go-bridge`. You can also copy the folder `node_modules/next-go-bridge/skills/next-go-bridge` yourself, also for other agents that read skills.

A skill has the same permissions as your agent, so read it before you install it. This one is [a single text file](../../packages/next-bridge/skills/next-go-bridge/SKILL.md), without scripts.

## Tell the agent to use it

An agent decides by itself when to open a skill. Some, such as Codex, may show the model only the name of a skill, and not its description. So also add this to the `AGENTS.md` of your app:

```md
The API routes of this app use next-go-bridge. Read the skill `next-go-bridge` before you write, call, or fix a route.
```

Claude Code does not read `AGENTS.md` if there is a `CLAUDE.md`. In that case, add the line `@AGENTS.md` to your `CLAUDE.md`.

## What the agent reads

The skill is short, because an agent reads it completely. For the details, it sends the agent to this guide. All pages are in `node_modules/next-go-bridge/docs/`, so they fit the version that you have installed, and the agent does not need the internet.

There is no MCP server, because the agent needs no other tools. It checks its work with the same command as you:

```bash
npx next typegen && npx tsc --noEmit
```

This compiles the routes in Go and generates the types. It reports mistakes in the routes and in the code that calls them, with the file and line.
