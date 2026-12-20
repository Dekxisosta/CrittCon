# agents (name-tbd)
> why is it so hard to name things bro...

A local, black-and-white console for running and orchestrating CLI agents. Each session is a real PTY with an interactive terminal in the browser.

![The console with demo data: 24 agents in four teams on the floor view, and the selected agent's terminal on the right](docs/screenshot.png)

**[Read the wiki](https://dekxisosta.github.io/agents-console/)** for step-by-step guides.

## Run

```
npm install
npm start
```

Open http://localhost:4777. The server listens on 127.0.0.1 only.

## Features

- **Spawn agent**: starts a PowerShell PTY and runs an optional command (`claude`, `copilot`, `codex`, `gemini`, or anything else). Each session has a name, a group, a cwd, an idle timeout, and an icon.
- **Agent cards**: click to show the terminal, shift-click to set it as the prompt target, right-click for stats.
- **Terminals**: one xterm.js terminal for the selected agent, with clear context, interrupt (Esc + Ctrl+C), restart and close.
- **Prompt**: writes text to stdin of a single session, a group, all idle sessions, or all sessions (broadcast). Choose *send now* or *queue until idle*.
- **Pipeline**: sequential steps across sessions. Each step waits for the previous session to go idle, and `{{prev}}` is replaced with that step's output. The output is read from a headless terminal mirror, with prompts and the echoed input removed.
- **Status**: `running` while the session prints output, `idle` after the timeout, `exited` when the process ends. Sessions running `claude` also tail Claude Code's JSONL transcripts in `~/.claude/projects/` to report the current tool call and when a turn ends.
- **Logs**: spawn, send, queue, pipeline and exit events.
- Sessions are saved to `roster.json` and respawned when the server restarts.

## Layout

The agents are in the center, and the selected agent's terminal and the prompt box are on the right. Logs and the pipeline share the drawer below the floor.

The **floor** view (default; **cards** is the old grid) has centered containers: one idle lounge per team, then one room per workspace.
- **Workspaces:** project folders. Any folder an agent works in gets a room automatically; **+ workspace** adds one before anyone works there. Agents in a git worktree belong to the main repository's room.
- **Movement:** running critters go to their desk in their workspace, and the monitor glows in their color. Idle critters rest in their team's lounge, and their desk keeps their name. Exited critters stay at their desk.
- **Click** shows the agent's terminal, **right-click** opens its stats (kill, restart, move, clear context and icon are there too), and **shift-click** targets it in the prompt box.
- **Drag onto a workspace** to reassign the agent. It restarts there with a fresh context. In a git project, AI agents get their own worktree in `<project>-worktrees/<agent>`, so their branches don't clash. Worktrees are never deleted by the console.
- **Drag onto another lounge** to change its team. A manager joining a team that already has one becomes a worker.
- **Teams** can have members in several workspaces, plus a **specialty** (set it under **teams**) that shows on the lounge.
- **Clear context** starts a fresh conversation without restarting (`/clear` for Claude). The agent must be idle. The **teams** panel can clear a whole team.
- **Project panel:** click a workspace's name to see its folder, git branch, agents, MCP servers and dependencies. Env vars, headers and args are never sent to the browser.

For plain shell sessions, a prompt counts as done only once the shell prompt returns, so silent long commands still show as running. TUI agents (claude, copilot, …) use the idle timeout, and claude also uses its transcript.

## Teams, managers and the secretary

A team is the set of agents that share a group name. Open **teams** in the header to set roles and give a team one goal.

- **Manager (optional, one per team):**
  - The manager gets the goal plus a brief listing its team.
  - It delegates with the `team` CLI, which is on every agent's PATH. Each agent has its own token in `NIDUS_TOKEN`.
  - Use an AI CLI such as `claude` as the manager. A plain shell manager gets the goal only as a one-line comment, because a multi-line brief would run as commands.
- **No manager:** the goal goes to every member (broadcast) or to the first idle member. The run ends when every task finishes.
- **Secretary (one per console):**
  - After every run, or when you click **brief me now**, the secretary is asked to read `team digest` and post a short report with `team publish`.
  - If there is no secretary, or it is a plain shell, a built-in summary is published instead.
  - Reports are listed under **reports** and saved to `reports/*.md`. The **team runs** tab there shows each run's tasks, results and manager notes.

```
team members                     team assign <name> "<task>"     team wait [--timeout 100]
team output <name>               team report "<note>"            team done "<summary>"
team digest                      team publish "<markdown>" | --file report.md
```

## Claude accounts

Open **accounts** in the header to register more than one Claude login. **+ add account** names it and opens a terminal running `claude auth login`; finish signing in with that account in your browser and the terminal closes itself. Pick the account when you spawn a `claude` agent, or change it in the agent's stats (this restarts the agent). Agents never switch accounts on their own.

Each account is a separate Claude Code folder in `~/.claude-accounts/<name>`, so your personal settings, hooks and MCP servers from `~/.claude` don't apply there. Names are kept in `accounts.json`; logins are stored by Claude Code itself and never read by the console.

### Without Claude Code

Claude Code is optional. Plain shells and other installed CLIs (`codex`, `gemini`, `copilot`) work without it; tools that aren't on this PC are crossed out in the spawn dialog with install instructions. If an account's plan doesn't include Claude Code, use **use API billing** to sign in through the Anthropic Console instead (charged per token).

## Lean product teams

**teams → + new team** creates a manager (`dev` branch) and the members listed in `lean/team.json`, each in its own git worktree, for a new or existing project. **create secretary** adds the one agent that talks to you. Agents sleep until they get a task, load only coding tools, and start each new task with a fresh context. To change their instructions, models and permissions, copy `templates.example/` to `templates/`, edit it and restart the server. `templates/` is ignored by git, and changes apply to teams created afterwards.

1. Drop the spec on the team's card. It is saved in `docs/spec` on `dev`.
2. Click **assign goal**. Leave the goal empty to build what the spec describes.
3. Questions go up: member → manager → secretary → you. Yours appear at the top of **teams**, and your answer goes straight back to whoever asked.

Agents run in Claude Code's auto mode, where a safety check approves or refuses commands instead of asking you; the secretary still asks. Agents may edit their own folder, commit, install packages and run tests. Pushing and reading `.env` files are blocked by rules, which are guardrails and not a sandbox. Nothing is merged into `main`; you do that.

## Agent profiles

Right-click a critter, card or roster entry, or click a log line, to open that agent's profile. The profile shows:
- **Stats:** status, uptime, tasks done, failures, average task time, queue, stability.
- **History:** every prompt it received, with where the prompt came from and its result. History is saved in `history.json`.
- **Logs and live output:** the agent's log entries and the output of its current task.
- **Move:** reassigns the agent to another project folder. It restarts there with the same name, team, role, icon and history, but as a fresh session; a running task stops and its queue is cleared.

## Hooks

Click **hooks** in the header. A hook means *when an event happens, for agents in a scope, run an action*. Hooks are saved to `hooks.json`.

- **Events:** agent spawned · prompt sent · task complete · output line matches a regex · process exited · pipeline complete.
- **Scope:** all agents, one agent, a project, or a group.
- **Actions:**
  - *run shell command*: PowerShell on Windows, `sh` elsewhere. Runs in the agent's cwd unless you set one, with a 2-minute timeout.
  - *send prompt*: goes to the triggering agent (`self`), another agent, a project, a group, idle agents, or all agents.
  - *POST webhook*: sends JSON.
  - *interrupt* or *restart* an agent.
  - *write to log*.
- **Event data:**
  - Shell commands get it only as environment variables (`HOOK_AGENT`, `HOOK_PROJECT`, `HOOK_OUTPUT`, `HOOK_PROMPT`, `HOOK_EXIT_CODE`, `HOOK_LINE`, `HOOK_MATCH`, …). It is never pasted into the command line, so agent output can't inject shell code.
  - Prompt, log and webhook text can use `{{agent}}`, `{{output}}`, `{{prompt}}` and the other placeholders.
- **Safety:**
  - Each hook has a cooldown.
  - A prompt sent by a hook can trigger further hooks, up to 3 levels deep.
  - Output hooks ignore shell prompts and the echoed prompt text.
- **Panel tools:** presets cover common cases (log on done, run tests after a task, hand output to a reviewer agent, auto-restart on exit, interrupt on "rate limit", webhook on pipeline done). **test** runs a hook immediately with sample data, and **recent runs** shows each run's result and command output.

The project panel also lists each project's **Claude Code hooks**, read-only, from `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json`.

## Security

The server accepts requests and websocket connections only from its own page (`localhost`, `127.0.0.1` or `[::1]` on its port). Requests from other websites and DNS-rebinding Host headers are refused, so a web page you visit can't reach the local shells or hooks.

## Icons

Critters can be any color: pick a swatch or a custom color in the spawn dialog or the icon editor.

Every session gets a procedurally generated pixel critter: a monochrome blocky body with dot eyes and legs, plus varied ears, antennae, arms and mouth. Critters walk while running, blink while idle, and get X eyes when exited.

To use your own image instead, do any of these:
- Drop an image onto an agent card.
- Hover a card and press Ctrl+V to paste an image.
- Click **icon** on a card to pick a critter, choose a previous upload, or drop, paste or browse for a new image. Drag to position it and scroll to zoom.
- Upload one in the spawn dialog.

Uploads are stored in `public/portraits/`.

## Config

`PORT` changes the port, and `NIDUS_SHELL` changes the shell (for example `pwsh.exe`).

## Credits

Reading Claude Code's transcripts to show live agent status was inspired by [pixel-agents](https://github.com/pixel-agents-hq/pixel-agents) (MIT) by Pablo De Lucca. No code or art from it is included.
