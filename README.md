<a href="https://www.buymeacoffee.com/mrginger" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-violet.png" alt="Buy Me a Coffee" width="217" height="60"></a>

# Starwright

**A command center for your AI coding agents.**

Starwright is a Windows desktop app that runs **Claude Code**, **Codex**, an **API model** (any AI service you have a key for) and a **local model** together on your projects. You give it a request and it decides who does what. Claude leads and plans, then hands self-contained work to whichever agent fits it best, based on your settings, what each plan has left and each agent's track record. The agents share one memory of the project. You can see what every request cost and who did the work, and every change can be undone.

Around the agents, Starwright has what a project needs day to day:

- a live preview, a terminal and a file browser
- one-click Deploy
- schedules that run on their own
- plugins you or the agents write
- Remote access from a phone or another computer

It runs on the subscriptions you already have (Claude, ChatGPT), a local model on your own PC (LM Studio or llama.cpp), and optionally an API key for any AI service, such as OpenRouter, with a monthly spending limit you set.

> **Status:** a personal project, shared as is, and used daily on Windows 11. macOS and Linux build targets are set up but have never been tried.
>
> *Formerly VibeApp, renamed in 0.11.0. An installed VibeApp updates to Starwright by itself and keeps all its data.*

---

## Contents

- [The crew](#the-crew)
- [Directing the work](#directing-the-work)
- [Seeing what it costs](#seeing-what-it-costs)
- [Shared memory](#shared-memory)
- [The workspace](#the-workspace)
- [Automation](#automation)
- [Plugins](#plugins)
- [Remote access, phones and other computers](#remote-access-phones-and-other-computers)
- [Safety and privacy](#safety-and-privacy)
- [Install](#install)
- [First run](#first-run)
- [Building from source](#building-from-source)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Known limits](#known-limits)
- [License](#license)

---

## The crew

| Agent | Role | Needs |
|---|---|---|
| **Claude Code** | Leads: talks with you, plans, builds, and decides what to hand off | A Claude subscription (Pro or Max) |
| **Codex** | Takes harder hand-offs, reviews what the others build, and takes over when Claude's plan runs out | A ChatGPT plan with Codex |
| **API model** *(optional)* | Starwright's own coding agent on a model at an AI service: takes hand-offs, can lead requests, and can run the background memory jobs | An API key for OpenRouter, OpenCode Go, DeepSeek, Moonshot, Z.ai, OpenAI, Gemini, Mistral, Groq, xAI, Together, Fireworks or any OpenAI-style service; paid per use, within your spending limits |
| **Local model** *(optional)* | Takes simple jobs for free, on your own computer | [LM Studio](https://lmstudio.ai) with a model loaded, or [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server` |

- **Hand-offs carry the full context:** your own words, attached images and documents, the project brief and the key facts. The result comes back with the files changed and a short diff. Starwright then checks it: script syntax, JSON, and the project's `npm test`.
- **Every change gets a second look.** Whoever leads, a different agent reviews the result, and the leader fixes what's real. The leader also checks what every hand-off sends back. With only one agent set up, there's nobody to ask, so this is skipped.
- **Takeover.** When Claude's plan runs out or its service is down, Codex carries on with the same memory, and Claude is told what happened when it's back. If Codex is out too, the API model takes over, then the local model.
- **You need one of the four; Claude Code is recommended.** With Claude, the others add capacity, and whatever an agent you don't have would do falls back to Claude. Without it, Codex, the API model, the local model or one of your team leads each request. Generating themes needs Claude.
- **The Chat tab** talks to any of the four directly, without building anything. Switch agents mid-conversation, and whoever answers sees everything said so far.

---

## Directing the work

- **Three modes for each message:**
  - **Build** makes the change.
  - **Plan** looks around without changing anything, then shows a numbered plan to approve, edit or cancel. Each step says whether the leader builds it or hands it off, and how hard it is.
  - **Ask** answers from your files on a cheaper model. Plain questions typed in Build are answered this way automatically.
- **"Plan it first?"** When a request sent in Build looks big, Starwright offers a plan before anything changes, whoever leads. Haiku judges the size when Claude leads; otherwise a small model on your PC does, with your local model's opinion if it's loaded and free. You can also have big requests always planned, or never.
- **The work equalizer** has a fader for each agent, from Off to First choice. Beside each fader, a meter shows what that agent actually built this week.
  - Set the faders by hand, use Auto, or pick a preset: Balanced, Save Claude, Free first, Best quality, API leads or Local only.
  - **Who leads** picks the agent that takes your requests, for every project or only one: Claude, Codex, the API model, the local model or one of your team. Whoever leads splits bigger requests between the others and checks what comes back, with one API spending limit for the whole request. With another agent leading, Claude's fader says how much work it's handed (the hard pieces first); at Off, no request or background job uses your Claude plan.
  - With Claude at Off, whichever of Codex, the API model and the local model is highest leads every request: it plans, builds and answers questions. **Local only** puts everything on the local model, background jobs included, with no plan usage at all and no fallback.
  - A project can have its own settings instead: with the project open, choose **Only** *its name* in the equalizer. Other projects keep the global settings.
  - If you turn Claude Off, Codex plans, builds and answers everything.
- **A track record** for each agent and model. An agent that keeps failing at a kind of task is offered it later, and the chat says when that happens and why.
- **Smart model switching:** Haiku for quick edits, and Sonnet when Claude's plan is running low. The model you choose is the most it will use.
- **Autopilot** lets the agents run without asking first. Some things stay blocked even then: deleting GitHub repositories, changing who can see them, and reading your GitHub sign-in.

---

## Seeing what it costs

- **Usage meters** for the Claude and Codex plans in the top bar, and for what the API model has spent this month against your limit. With less than 15% of the limit left, Starwright gives the API model only the work no other agent can take; at the limit it takes none until next month. A single task also stops at its own limit ($1 by default).
- **Live token counts** on the working line while a request runs, for Claude and for each hand-off.
- **A usage report:**
  - where the tokens went, by request, agent, model and kind of task
  - hand-offs and the track record
  - the versions of the tools in use
- **Tool updates you choose, then checked.** When there's a newer Codex, Starwright says so, links to what's new, and marks a version it hasn't been tested with. It never updates them by itself, because a new version can change things Starwright relies on. Press **Update** and it waits for running work to finish, installs the new version with npm, and checks that the version is right, that it still accepts the options Starwright passes it, and that a short run through Starwright's safety hook works. If the check fails, the tool gets no work until you put the old version back (one click) or keep the new one.

---

## Shared memory

- **One local SQLite database** holds the project's facts, procedures, to-dos and brief. Claude, Codex and the API model all read and write it (the local model reads it).
- **Found by meaning.** "Put it online" finds the fact about deploying, even with no word in common. A small language model does this on your computer, and nothing is sent anywhere for it.
- **Facts that go together come together.** Starwright learns which facts are needed at the same time, so finding one brings the others along.
- **Knows when a fact may be old.** Facts are linked to the files they're about. When those files change a lot, the agents are told the fact may be out of date, and the tidy-up checks it. Facts nobody has used in two months are retired, and can be restored.
- **Background helpers** do the upkeep:
  - save what's worth remembering
  - merge duplicates
  - keep a project brief of about 500 words
  - map the code
- **Long chats are compacted in place**, keeping the rules, decisions and work in progress. A meter shows how full the chat is.
- **Keeps a record of how it's doing:** which facts each agent was given, which of them mattered, and when you had to tell an agent something memory already held. The usage report's Memory section shows it week by week, so you can see whether memory is getting smarter or just bigger.
- **Checks its own health.** Once a day it looks over what's saved for what goes wrong: the brief repeating its own instructions, a fact saved twice in other words, a test step saved as a procedure, the same lesson learned in several projects. Each comes with a fix (rewrite the brief, merge, unmark key, forget, make it one fact for all projects) on the Memory screen, and nothing changes until you choose one. The usage report says when a problem turns up in several projects, which points at Starwright itself.
- **Hand-offs bring back what was learned.** Codex, the API model and the local model end each hand-off with what's worth knowing next time, and it's saved like anything else.

---

## The workspace

- **Live preview** of your app beside the chat. Use **Point** to click on the part you mean, and **Something broke** to send an error to be fixed.
- **Terminal:** a real command line in the project's folder, under the preview. It keeps running when folded away.
- **Files:** browse the project's files without leaving the chat.
  - A dot marks each file changed since the last checkpoint.
  - Code is highlighted, and Markdown is formatted.
  - Files that usually hold keys are listed but never shown.
- **Notes and to-dos** for each project. **▶ Build this** sends a to-do to the chat, and the agents add their own leftovers.
- **Undo and redo for every message**, plus named checkpoints and a full history to restore from. Git runs underneath, and you never have to touch it.
- **Panes you can resize or fold away.** It fits a narrow window, an iPad or a phone.

---

## Automation

- **One-click Deploy.** Claude writes the deploy recipe once, from how you've deployed before, and you check it. After that, Starwright runs it without AI, with a site check and optional rollback.
- **Schedules** run a request, a deploy or a site check on a timetable: at a time of day, every few hours, or after each deploy. Each one has a daily cap and a usage guard.
- **GitHub.**
  - Back up to GitHub, automatically after each request if you like.
  - Pick up newer work from another computer.
- **Notifications:** Windows notifications, phone alerts through the free [ntfy](https://ntfy.sh) app, and a system tray mode.

---

## Plugins

A plugin adds something Starwright doesn't have, for one project or for all of them. It's a folder with a `plugin.json`, and you, Claude or Codex can write one. A plugin can have:

- **Panels:** pages in the 🧩 Plugins pane, such as a dashboard. They can read the project's files and Starwright's records.
- **Commands:** programs it runs on this computer. They run from a button, from a hook (when a request, hand-off or Deploy finishes) or on a schedule.

Nothing in a plugin runs until you approve it, and the approval covers the exact files you saw. If a file changes afterwards, you approve it again. Panels run in a locked-down frame with no internet access. A plugin that keeps failing is turned off, and **Pause all** or `--safe-mode` stops every plugin at once.

Starwright comes with two examples:

- **Project Pulse:** requests, tokens, hand-offs and scheduled runs, as charts.
- **TODO Finder:** finds TODO comments after each change, and drafts a request to fix one.

To write your own, see [docs/plugins.md](docs/plugins.md). The agents get the same guide, and a tool to check a plugin they've written.

---

## Remote access, phones and other computers

Remote access is off by default. Turn it on in **Settings → Remote access**. There are two modes:

- **This computer only:** listens on `127.0.0.1`, for tools like Claude Code on the same PC.
- **Local network:** HTTPS, with a certificate Starwright makes itself.

The whole app works in a browser or on a phone, including the terminal and plugin panels. Phones can install it as an app.

**How a device connects**

- Each device **pairs once** with a 6-digit code. The code works once, and wrong guesses are rate-limited.
- The device gets its own token, which Starwright stores only as a hash.
- In Settings you can see the paired devices, disconnect any of them, or make them read-only.
- A remote device can never change the remote-access settings.

> **Never expose Starwright to the internet** (no port forwarding). It can run commands on your computer. To reach it from outside your home, use [Tailscale](https://tailscale.com). With MagicDNS and HTTPS certificates turned on in Tailscale, Starwright gets a trusted certificate.

**Driving Starwright from Claude Code.** Starwright comes with an MCP server, so Claude Code can drive a Starwright on this computer or, over Tailscale, on another one:

```
claude mcp add vibeapp -- node "<Starwright data folder (%APPDATA%\vibeapp)>/vibeapp-mcp.cjs"
```

Settings shows the exact command. The server's tools can:

- list projects
- send a message and wait for the reply
- answer questions and approve plans
- read the chat, notes, to-dos and memory
- stop or compact a request
- deploy
- report usage
- read the hand-off log: what each agent was asked, how it went, and its report

---

## Safety and privacy

**Where your code and chats go.** Your code, chats and memory stay on your computer, except what you send to the AI services you've signed in to:

| Service | What it receives |
|---|---|
| Anthropic | What Claude reads and writes |
| OpenAI | What Codex reads and writes |
| The AI service you gave a key for *(only if the API model is set up)* | Code excerpts and the task for its hand-offs and requests, and chat text for background jobs if you switch those on. The key is stored encrypted and sent only to that service. |
| LM Studio or llama.cpp *(only if set up)* | Hand-offs and chat sent to the local model, on your computer or one you choose |
| ntfy *(only if phone alerts are on)* | A project name and what's waiting, never code or chat text |

**How it's protected**

- **Secrets** are encrypted with your Windows account (DPAPI) and stored outside your projects. Some are never given to the agents. Starwright warns before a key ends up in the chat, a file, a commit or a published site.
- **Destructive commands need your OK**, unless Autopilot is on.
- **Plan mode is enforced by Starwright**, not left to the agent. Edits, commands that aren't read-only, Deploy and hand-offs are turned away while planning.
- **The API model's and the local model's every action is checked** before it runs (Starwright carries out each one itself):
  - They work only inside the project; a command that reaches outside gets the Allow/Deny prompt.
  - Commands that delete folders, push or wipe history are blocked.
  - Their only tools are reading, searching, editing files and running commands, plus extensions you give them (never the browser).
- **The preview** only shows `localhost`, with no access to Starwright's own controls.
- **Plugins** run only once approved, from the copy you approved, without the project's secrets.
- **Your sign-ins** stay with Claude Code, Codex and the GitHub CLI. Starwright never stores or reads them.

**Reporting a vulnerability:** please use GitHub's [private vulnerability reporting](../../security/advisories/new) rather than a public issue.

---

## Install

1. Download `Starwright-<version>-setup.exe` from the [Releases](../../releases) page.
2. Run it. **The installer isn't code-signed**, so Windows SmartScreen will say it "protected your PC". Choose **More info → Run anyway**. If you'd rather not, [build it yourself](#building-from-source).
3. Open Starwright from the Start menu or the desktop shortcut.

Requires Windows 10 or 11 (64-bit).

**Updates.** When there's a new version on this repository's Releases, a banner offers **What's new**, **Update and restart**, **Skip this version** and **Not now**. The download is checked against the release's SHA-512. You can turn automatic checks off in **Settings → Updates**.

---

## First run

Starwright opens on the **Dashboard**. **Settings → Accounts** sets up everything it drives, from inside the app:

- **Claude Code:** installs it, then you sign in with your Claude account in the built-in terminal.
- **Codex:** installs it, then you sign in with your ChatGPT account.
- **Node.js** and **Git:** installs them if they're missing. The shared memory uses Node's built-in SQLite, so you need Node.js 22.5 or newer.

The optional agents:

- **API model:** in **Settings → Models**, under **API model**, pick the service (OpenRouter gives one key for hundreds of models), paste your key, choose a model and set your spending limits. Then press **Test the API model**.
- **Local model:** start LM Studio's server with a model loaded. Starwright finds it, and you can point it at LM Studio on another computer.
  - **Or llama.cpp:** in Settings → Models, under Local model, choose llama.cpp and give the server's address (default `http://localhost:8080`). Start it with one model, e.g. `llama-server -m model.gguf -c 32768 --jinja`, or with `--models-dir` for several (router mode): Starwright then loads the chosen model when a job needs it and unloads it when idle. Add `--host 0.0.0.0` to reach it from another computer. The context comes from how it was started (`-c`).
- **Your own team:** in **Settings → Models**, under **Your team**, add named agents, each on a model of its own: several models on one OpenCode Go or OpenRouter key, different services, or local models on other computers. Say which kinds of task each one takes and how hard; Starwright gives each hand-off to one that takes it, or you can ask for one by name ("have Builder do this"). They work one at a time and share the monthly spending limit.

Then go to **Projects**. Start a new project in an empty folder, open an existing one, or get one from GitHub. Give projects tags to filter the list by.

---

## Building from source

**You'll need**

- Windows 10/11 x64.
- **Node.js 22.5+** and **Git**.
- **Visual Studio 2022 Build Tools** with the *Desktop development with C++* workload **and the "Spectre-mitigated libraries"** component, for the `node-pty` terminal. Install the Spectre libraries from an elevated (administrator) installer.
- Python 3, which node-gyp uses.

**Commands**

```powershell
git clone https://github.com/mrg1nger/starwright.git
cd starwright
npm install          # also applies patches/ and rebuilds node-pty for Electron
npm run dev          # run with hot reload
npm run build        # build into out/
npm run package      # make release/Starwright-<version>-setup.exe
npm run typecheck
```

**Making a release** (for maintainers):

1. Step the version with `npm version X.Y.Z --no-git-tag-version`.
2. Add a `## X.Y.Z` section to CHANGELOG.md.
3. Run `npm run package`, then `npm run release`. Add `-- --draft` to check it on GitHub first.

The release script uploads the installer, its `.blockmap` and `latest.yml`. The in-app updater needs `latest.yml`, so publish releases this way rather than by hand. The script uses the GitHub CLI's own sign-in (`gh auth login`).

**Gotchas**

- **`ELECTRON_RUN_AS_NODE` must not be set.** If it is, Electron starts as plain Node and `electron.app` is undefined. Clear the variable and run it again.
- **The node-pty patch** drops the old winpty build target, which doesn't build on modern Windows. node-pty uses ConPTY instead.

**Built with** Electron, electron-vite, React, TypeScript, the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), the Codex CLI, OpenAI-compatible AI services (LM Studio, llama.cpp, OpenRouter and others), SQLite (`node:sqlite`) with [sqlite-vec](https://github.com/asg017/sqlite-vec), the [gte-small](https://huggingface.co/Xenova/gte-small) language model on the ONNX runtime, highlight.js, xterm.js and node-pty. The language model isn't in this repository: `npm install` fetches it (34 MB, checked against a checksum) into `resources/models/`.

---

## Tests

```
npm test               # unit tests: fast, offline, no plan usage
npm run smoke          # the real Claude Code and Codex CLIs (uses a little of both plans)
npm run smoke -- api-model # the API model on a real service (VIBEAPP_API_KEY, or VIBEAPP_API_URL)
npm run try-tool -- codex  # a new Codex in a throwaway install, before updating
npm run e2e            # the built app, clicked through end to end, with its own data folder
npm run e2e:remote     # Remote access: the API, a real browser, the MCP server, HTTPS
npm run e2e:mobile     # every screen at phone size
npm run eval           # real tasks, measuring who did what and what it cost
```

The tests never touch your real projects, memory or settings, because they run against a temporary data folder. See [tests/README.md](tests/README.md) for details. Run the smoke tests after updating Claude Code, Codex or the Agent SDK, because Starwright relies on some of their less-documented behaviour. For a new Codex or Cline, `npm run try-tool -- <codex|cline> [version]` does that before anyone updates. It installs the version into a throwaway npm folder, runs the smoke tests against it, and writes the release notes since the tested version, and what its `--help` gained or lost, to `test-results/try-tool/`. Add `--mark` to raise the tested-with version when everything passed, or `--quick` for the notes alone with no plan usage.

---

## Project layout

```
src/main/           Electron main process
  orchestrator/     Claude sessions, routing, takeover, plans, command safety
  delegation/       hand-offs to Codex, the API model and the local model
  cli/              running Claude Code and Codex, and the local model's servers
  api/              the API model's service: keys, models, spending
  local/            Starwright's own coding agent (the local model and the API model)
  memory/           shared SQLite memory, its MCP server, search by meaning, scribe, tidy, brief, code map
  plugins/          plugin approval, panels, commands, hooks and schedules
  remote/           Remote access server, pairing, Tailscale certificates, MCP server
  review/ deploy/ schedule/ backup/ github/ publish/ secrets/ preview/ ...
src/preload/        the bridge between the window and the main process
src/renderer/       the React UI
src/remote-bridge/  the same UI in a browser
shared/             types and logic used on both sides
resources/plugins/  the example plugins
docs/               guides (writing a plugin)
tests/              unit, smoke, e2e and eval tests
patches/            patch-package fixes for dependencies
```

[CHANGELOG.md](CHANGELOG.md) lists what changed in each version.

---

## Known limits

- **Windows only in practice.** The command handling assumes Windows (PowerShell, Git Bash, `.cmd` shims).
- **It depends on the CLIs' behaviour.** A Claude Code or Codex update can change things Starwright relies on, which is why it only updates Codex when you press Update, and checks the new version afterwards. Each release is tested against particular versions (Settings shows a newer one as not yet tested), and the smoke tests are how such changes show up.
- **Bring your own subscriptions.** Starwright drives the official CLIs with your own sign-ins. Check each provider's current terms for how you use them.
- **The API model's spending is Starwright's own count**, from what the service says each step cost (OpenRouter) or the model's prices (listed by the service, or typed in Settings). Without either, it can't keep to the limits; check the service's own dashboard too.
- **Not code-signed.** Windows SmartScreen warns on first install. Updates are checked against the release's SHA-512. That protects against a damaged download, but not against someone who controls the GitHub account.

---

## License

[MIT](LICENSE) © 2026 Mr.Ginger

The installer also carries, under their own licences: the gte-small language model (trained by Alibaba DAMO Academy, whose model card gives the licence as MIT; shipped in Xenova's ONNX conversion), the ONNX runtime (MIT) and sqlite-vec (MIT or Apache-2.0).

It also carries Google's EmbeddingGemma 300M, in onnx-community's 4-bit ONNX conversion, which judges how big a request is. Gemma is provided under and subject to the [Gemma Terms of Use](https://ai.google.dev/gemma/terms), not the MIT licence. By using or passing on that model you agree to those terms, including the restrictions in their [Prohibited Use Policy](https://ai.google.dev/gemma/prohibited_use_policy). Copies of both are installed next to the model and kept in [scripts/licences](scripts/licences).
