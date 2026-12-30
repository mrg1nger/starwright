# Changelog

The version goes up with each improvement that ships: the middle number for new features, the last for fixes only. Settings shows the version a computer is running. (Starwright was called VibeApp up to 0.10.0.)

## 0.66.0 (2026-12-30)

- **A second opinion whoever leads.** Only Claude's changes were reviewed, by Codex. Now, when Codex, the API model, the local model or one of your team leads, a different agent reviews the result for bugs, security problems and anything you asked for that's missing. The leader fixes what's real before the request is done.
- **Who reviews:** Codex first, then Claude, then an API model. So Claude's changes still get a review when Codex isn't there. No agent reviews its own work, and reviewers can only look. An API model's review costs a little and counts towards your monthly limit.
- **It's skipped** for small changes, and when no other agent is set up or has enough of its plan left. An agent at Off in the equalizer doesn't review either; Codex at Off used to.
- **The local model can give it too, if you allow it** (Settings, off by default). It's only asked when nobody else can. In a small test with 8 planted mistakes, Qwen3.6 35B found all 8, as Claude and Codex did, and raised no false alarms. It takes longer: about half a minute for a small change, 4 minutes at most.
- To-dos done in the background get the same: Codex's are now reviewed as well.
- **What reviews find is now kept,** and so is your answer to "Plan it first?", so Starwright can learn from them later. Both stay on this computer, with the project's secrets masked, and go when you delete the project's data.

## 0.65.1 (2026-12-30)

- **Fixed: Starwright stopped responding once a day while it backed itself up.** On one computer the whole app, Remote access included, froze for over two minutes each time. Backups are now made in the background, so you can keep working. The same goes for **Back up now**, exports, and the copying before a restore.
- A backup cut short because Starwright was closed is cleared away by the next one. An old backup that can't be deleted no longer makes the new one count as failed.
- Each backup notes how long its parts took, so a slow one can be traced.

## 0.65.0 (2026-12-30)

- **"Plan it first?" now works whoever leads.** It was only offered when Claude led. With Codex, the API model, the local model or one of your team leading, a big request went straight to building, even with "Always plan them first" set.
- **Big requests are spotted without Haiku.** A small model on your PC judges the size when another agent leads, Claude's plan is nearly out or Haiku is switched off. Nothing is sent anywhere. If your local model is loaded and free, it's asked too, for 2.5 seconds at most. Before this, only the length of the message and lists in it counted, which missed nearly all of them: 3 caught of 101 big requests in a test on 476 real ones, against 72 now, or 81 with a local model.
- It gets some wrong: about one in ten smaller requests was offered a plan too. "Just build" carries on as before.
- **The download is about 160 MB bigger (454 MB),** for that model (Google's EmbeddingGemma, under Google's own terms, which are installed with it).
- **"How Starwright works" is no longer told as Claude's story.** The map has a leader any agent can be, the steps describe every leader, and a table shows what depends on who leads.

## 0.64.0 (2026-12-30)

- **Attach documents to a message.** Use the 📎 button, or paste or drop them into the chat: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), and text files such as .txt, .md and .csv. Up to 15 MB each. It works in Build, Plan and Ask, and in messages waiting in line.
- **Every agent can read them,** whoever leads: Starwright takes the text out and keeps it with the project. Agents get the start of a long document and look up the rest, so you can also ask about it days later without attaching it again. Deleting the project's data deletes its documents too.
- **Scanned PDFs** (pictures of pages) can only be read by Claude, in Build and Plan. The other agents are told they can't read them.
- When you build from a document, the check against your request goes by what's in the document too.
- A document that can't be read (a password, an old .doc or .xls) says why, and your message goes back in the box.
- **Fixed: the ✅ / 🔧 / ⚠️ list ran together.** Each point now has its own line.
- **Fixed: "Plan it first?" dropped attached images.** Whatever you attached now goes along with either answer.

## 0.63.0 (2026-12-30)

- **Work is checked against your request before it counts as done.** Whoever led the request, Claude or another agent, goes back over everything you asked for, looks at each point in the project, and does what was missed. You get a short list: ✅ done, 🔧 was missing and fixed now, ⚠️ not done and why.
- This happens before the automatic checks and Codex's review, so anything added late is checked too. When you approve a plan, the work is checked against the plan.
- Requests with one small thing in them, quick edits, and requests that changed no files skip it. It uses a little more of the leader's plan or credit; you can switch it off in Settings ("Check the work against your request").
- **Codex's review also looks for anything you asked for that was left out,** and now sees the whole approved plan instead of only your "Approved" message.

## 0.62.3 (2026-12-30)

- **Fixed: plans that came up blank, or showed an older version.** Claude often saves its plan and asks to show it in the same step, and Starwright read the plan before it was saved. The card now always shows the plan as it was saved.
- **Asking for a cancelled plan again works.** Cancelling clears the saved plan, so the same plan put back up came out blank. Claude is now told to write it out again first.
- **A blank plan can't be approved.** Blank cards already in your chats say so, and their Approve button is off.

## 0.62.2 (2026-12-29)

- **The "How Starwright works" page is up to date.** It still described Claude as the one leading every request. It now covers any leader, with a new part on what changes when Codex, the API model, the local model or one of your team leads: who hands out what, what gets checked, and who steps in if your pick can't lead.
- It also explains what happens to replies that get cut off and to edits that don't fit the file, and says llama.cpp works as well as LM Studio. A test result that may not have been a fair comparison is gone.
- Nothing in the app itself changed.

## 0.62.1 (2026-12-29)

- **The agent you name gets the piece, even if the leader forgets to say so.** When you ask for a particular agent and the one leading leaves the name out, Starwright now asks who the piece is for before anything starts. Until now it picked someone itself, which could be the wrong one.

## 0.62.0 (2026-12-29)

- **Who leads is now separate from how much Claude is used.** Picking another leader no longer turns Claude off: its fader stays where you set it, and the leader can hand it pieces of the work. To keep everything off your Claude plan, background jobs included, turn Claude's fader to Off. If you had already picked another leader, Claude stays at Off until you turn it up.
- **Any agent can hand work to any other.** Codex can now split up a request when it leads, which it couldn't before, and Claude can be given pieces by the others. Claude follows the same rules as the other helpers: it stays in the project, and can't pass its piece on.
- **If nobody else can lead, Claude does,** unless its fader is at Off, and the chat says why.
- **Fixed: errors in the preview page went unreported after using Run view.** Back on the page, the "Something broke in your app" message no longer appeared.
- **Fixed: a confusing prompt in Plan mode.** When Claude asked to leave Plan mode, a raw "Claude wants to use mcp__vibe_tools…" prompt came before the one that says what and why.

## 0.61.0 (2026-12-29)

- **A reply that gets cut off no longer counts as finished work.** When the local or API model ran into a length limit part-way through a reply, Starwright could take the half reply as its final report, even with nothing changed. The model is now told what happened and asked to go on in smaller steps. After three cut-off replies in a row the task stops, and the reason is given.
- **The local model can't write on and on in one reply.** One reply is limited to 12,000 tokens, or less with a small context. Before, a single reply could take many minutes and fill the model's whole memory.
- **More help with edits, for the local and API models.** When an edit doesn't match the file, the model is shown the closest text and its line numbers. When an edit leaves a JavaScript or JSON file with a syntax error, it's told right away. In our tests with Qwen this didn't change how many jobs passed, as it rarely gets edits wrong.

## 0.60.2 (2026-12-29)

- **Go Nutz is now called Autopilot.** Only the name and the wording around it changed. It works as before, and projects that had it on still do.

## 0.60.1 (2026-12-29)

- **Who did what, from Starwright's own records.** When an agent other than Claude leads and hands out pieces, its report now ends with a list of who did each one. Until now that was left to the leader, which could get it wrong.
- **An agent you ask for by name gets the work.** If the leader only mentioned the name in the task, Starwright could give it to someone else. It now goes to the one you named.
- Over the remote connection (MCP), the note on who is handling a request now names the real leader and the reason. It always said Claude was out of plan and Codex had taken over.

## 0.60.0 (2026-12-29)

- **Choose who leads.** The equalizer at the top has a new **Who leads** menu: Claude, Codex, the API model, the local model, or one of your own team. Whoever leads takes your requests, plans, builds and answers. Set it for every project, or only for the one you have open.
- **Other agents can hand out work.** The API model, the local model or a team agent now splits bigger requests between the other agents, as Claude does, and checks what comes back before reporting. Each piece shows in the chat on its own card with who did it. Small requests it does itself. Codex can lead too, but does each request on its own for now.
- **Kept in bounds.** An agent given a piece can't pass it on, a request is split into at most 12 pieces, and the leader's spending limit for one task covers the whole request, hand-offs to API models included.
- With anyone but Claude leading, nothing uses your Claude plan, background jobs included. If your leader can't work right now, the agent with the highest fader leads instead and the chat says so.

## 0.59.0 (2026-12-29)

- **Claude's service being down no longer stops your work.** If Anthropic's servers fail or can't be reached, another agent takes the request, as already happened when Claude's plan ran out. Claude Code first keeps retrying by itself, which can take about three minutes. After that, requests go straight to the other agent for ten minutes before Claude is tried again.
- **The local model is now the last fallback.** With Claude out, Codex takes a request first, then the API model, and now the local model if neither can. It also steps in when the internet is down and neither service answers. It stays out if its fader is at Off or its hand-offs are switched off.
- The setting in **Settings → Models** for what happens when Claude runs out covers both cases, and the chat says which one it was.

## 0.58.0 (2026-12-29)

- **Starwright works without Claude.** If Claude Code isn't installed or signed in, projects now open as long as another agent is set up: Codex, the API model or the local model. That agent plans, builds and answers each request, following the equalizer's faders, with Claude counted as Off. Sign in to Claude later and it leads again from your next request.
- The Dashboard and the equalizer say when Claude isn't signed in and what that means, and the chat says who took the request. With no agent set up at all, Starwright points you to both Accounts and Models in Settings.
- Some things still need Claude: handing parts of a request to different agents, your team of agents, and generating themes.

## 0.57.0 (2026-12-29)

- **Your own team of agents.** In **Settings → Models**, under **Your team**, add up to eight named agents, each on its own model: several models on one OpenCode Go key, different AI services, or local models, each with its own server address if you like. Say which kinds of task each takes, the hardest work it gets, a spending limit per task and its role in your words. When Claude hands work off, Starwright picks an agent that takes that kind of task, preferring one you gave that kind to, and the chat shows who has it. Ask for one by name ("have Builder do this") and it goes first.
- The API model and the local model in Settings stay as the all-rounders: they lead requests, answer questions and do background work. Agents work one at a time, the equalizer's API and local faders cover every agent of that kind, and the monthly spending limit covers them all together. If one fails, one more of the same kind is tried before the task moves on.
- **Calibrate covers the team.** Tick any of your agents to run the standard coding tasks on them and compare. Each also has its own track record, and the usage report lists how each one's hand-offs went.
- **A Models tab in Settings.** Claude's and Codex's models, the API model, your team and the local model moved there from General.

## 0.56.0 (2026-12-28)

- **A Dashboard.** Starwright now opens on it. It shows the period at a glance (projects, requests, hand-offs, tokens and working time), your recent projects to open with one click, tokens used per day by Claude, Codex, the API model and the local model, and the versions of Starwright and its tools. Switch between the last 7 and 30 days at the top.
- **Arrange it your way.** Press **Edit** to drag cards around, make them wide or narrow, remove them, or add more: latest requests, open to-dos from every project, what's scheduled next, who did the work, and backups. The arrangement is kept on the computer running Starwright, so your phone shows the same one. **Reset** brings back the usual cards.
- **Accounts moved into Settings,** on a tab of its own. If Claude Code isn't installed or logged in yet, the Dashboard says so and takes you there.

## 0.55.1 (2026-12-28)

- **Claude at Off in one project now covers its background jobs.** With Claude's fader at Off only in a project's own equalizer, saving memory, the project brief and file summaries could still fall back to Haiku when neither the local model nor the API model could do them. They're now skipped, as they already were with Claude at Off for every project. A project with Claude on also keeps its background jobs when the global fader is at Off.
- With Claude at Off for every project, Starwright no longer starts the Haiku session that sorts messages when it opens.
- The "How Starwright works" page says what happens to message sorting with Claude at Off.

## 0.55.0 (2026-12-27)

- **Publishing to Vercel is gone, and Publish is now called GitHub.** The button backs the project up to GitHub, and its window opens faster because it no longer checks for a Vercel sign-in. Apps already on Vercel stay online, and nothing in your projects is changed; manage them at vercel.com. To put a project online from Starwright, use **Deploy**, which works with any host.

## 0.54.0 (2026-12-27)

- **The footer says which computer this is.** It shows the name of the computer Starwright runs on, its network address and, when Tailscale is connected, its Tailscale name. From a phone or another computer it still shows the computer running Starwright, not the one you're holding.
- **The API meter says what it's for.** At the top, the API model's usage shows the service and the model in use (for example OpenCode Go, deepseek-v4.1-flash) instead of just "API", and follows when you change them.

## 0.53.1 (2026-12-26)

- **Every model shows in the API model's list.** The Model box only suggested models matching what was already in it, so with OpenCode Go (which starts on Kimi K3) only the Kimi models showed. It's now a dropdown of every model the service lists, with each one's price and context; **Other model…** lets you type an id the service doesn't list.
- **OpenCode Go's use is counted.** Go reports a cost of 0 for everything inside your plan's allowance, so the spending meter stayed at $0.00 and the spending limits did nothing. Starwright now counts the list price Go gives with each reply. It's an estimate of what the plan covers, not a charge.
- **Server jobs aren't cut off.** The API model and the local model are asked to stop after 16 commands without changing the project, which catches debugging in circles. It also stopped jobs that are all commands, such as inspecting a server over SSH or running a benchmark. Those now run on, and commands on another machine don't count for any task.
- **A report before the steps run out.** An agent close to its 60 steps is told so, then asked for its report. Before, it could use them all and leave nothing for the next agent; now work that passes the checks is kept.
- The API model's track record starts afresh from this version, as those stops had counted against it.

## 0.53.0 (2026-12-26)

- **OpenCode Go in the API model's list.** Pick **OpenCode Go** in Settings → API model and paste a key from opencode.ai/console to use your Go subscription's open models (Kimi, GLM, DeepSeek, MiniMax, MiMo and others). Only the models Go serves in the format Starwright's agent speaks (Chat Completions) are listed; its Anthropic-format models (Qwen, MiniMax M3) aren't. Each model shows its context and Go's price per million tokens, which Starwright counts against your spending limits as an estimate (Go itself is a monthly plan with its own usage caps). Go asks for a session id on every request, and Starwright sends one per task.

## 0.52.0 (2026-12-26)

- **The API model takes Cline's place.** ClinePass ends on January 15, 2027, so Cline is gone from Starwright. In its place, Starwright's own coding agent (the one the local model runs on) can now use a model at any AI service you have an API key for. Set it up in **Settings → API model**:
  - Pick the service: **OpenRouter** (one key for hundreds of models, including Kimi, DeepSeek, GLM and Qwen, the models ClinePass had), DeepSeek, Moonshot (Kimi), Z.ai (GLM), OpenAI, Google Gemini, xAI, Mistral, Groq, Together, Fireworks, or **Custom** for any service with an OpenAI-style API.
  - Paste your key. Starwright checks it with the service before keeping it, stores it encrypted on this computer, and only ever sends it to that service. Each service keeps its own key, so switching back loses nothing. A key can't be entered from a phone or another computer over Remote access, and nor can the Custom address.
  - Choose a model from the service's list, which shows each model's price and context where the service gives them. **Test the API model** sends one tiny request.
- **Spending limits.** It costs money per use, so there's a limit a month ($10 to start) and one for each task ($1). A hand-off, a question or a whole request stops when it reaches its limit, and at the month's limit the API model takes no work until next month. The top bar's **API** meter shows what it has spent this month. Starwright counts the cost from what the service says each step cost (OpenRouter does), or from the model's prices.
- **It does what Cline did.** Its fader in the equalizer replaces Cline's (yours carry over, globally and per project), and **API leads** replaces the Cline leads preset. It takes hand-offs, can plan, build and answer every request with Claude at Off, takes over when Claude and Codex are both out, does background to-dos, answers on the Chat tab, and can be measured with Calibrate. Background memory jobs can run on it too, but that's off until you switch it on. Extensions you gave Cline carry over to it.
- **The same rules as the local model.** It can only list, read, search and edit files and run commands, and Starwright carries out each step itself: only inside the project, nothing destructive, no pushing. A command that reaches outside the project gets the Allow/Deny prompt, and Go Nutz works as it does for the local model. When the service says "too many requests", it waits and tries again; a key turned down or an account out of credit ends the task with a plain reason.
- Cline's updates, its usage meter, its model menus and its Settings section are gone. Past hand-offs keep Cline's name in the history and reports.

## 0.51.2 (2026-12-25)

- **Claude Agent SDK 0.3.358** (Claude Code 2.1.358), up from 0.3.332. Its new SavePlugin tool, for Claude's own app, isn't offered in Starwright. Claude Code's own tool descriptions are longer in this version, so what Claude reads on every request grew from about 23,000 to about 29,000 tokens. It's mostly cached after the first message.

## 0.51.1 (2026-12-25)

- **Cline can answer questions and make plans again.** Newer versions of Cline refuse a one-off run in a folder that isn't on Cline's own trusted list, so a question or a plan given to Cline (and a review by Cline) stopped with "is not a trusted folder". Starwright now tells Cline to trust the project you opened. What Cline may do there is still decided by Starwright's rules. Building wasn't affected.

## 0.51.0 (2026-12-25)

- **Cline or the local model can lead, and Local only.** With Claude's fader at Off, Codex used to take every request, and Codex couldn't be turned off too. Now whichever of Codex, Cline and the local model has the highest fader leads: it plans, builds and answers questions itself. Codex wins a tie, then Cline. If the one in front isn't available (Cline not set up, the local model's server not answering), the next one takes the request.
  - **Cline leads** (a new preset): Cline builds on your ClinePass plan, and makes plans and answers questions while only looking. Codex and the local model still take hand-offs.
  - **Local only** (a new preset: everything at Off but the local model): the local model plans, builds and answers every request, and does the background jobs (memory saving, summaries). Nothing uses Claude, Codex or Cline. If the local model can't be reached, nothing runs and Starwright says why. If it can't finish something, nothing else takes over.
  - The local model gets twice a hand-off's time for a whole request, and is told it works for you directly. It gets the extensions you gave it on the Extensions screen (never the browser), and Go Nutz applies as for its hand-offs. For a question or a plan it can only list, read and search.
  - A command from the leading Cline or local model that reaches outside the project now gets the Allow/Deny prompt, as in a hand-off, instead of being refused outright.
  - The chat, the plan card and the equalizer say who is leading. Claude's next message is told what the others did while it was off, as it was for Codex.
  - Only turning everything off is refused now: with Claude off, someone has to lead.

## 0.50.0 (2026-12-21)

- **The local model can run on llama.cpp.** Until now the local model had to be in LM Studio. Settings → Local model now has a choice: **LM Studio** or **llama.cpp** (its `llama-server`), each with its own address and model, so switching back loses nothing. Background jobs, the Chat tab, coding hand-offs and Calibrate work the same on either.
  - **One model** (`llama-server -m model.gguf -c 32768 --jinja`): Starwright uses that model and reads the context it was started with, and fits each hand-off to it. llama.cpp names the model by its file path; Starwright shows the file name.
  - **Router mode** (`--models-dir`): Starwright lists the models, loads the one you chose when a job needs it, and unloads it once it's been unused for the time set. A model you loaded yourself is never unloaded.
  - The default address is `http://localhost:8080`, llama-server's own. Start it with `--host 0.0.0.0` to use it from another computer.
  - Labels say which server is in use: the top bar's light, the Test button, and the messages when it can't be reached.

## 0.49.0 (2026-12-17)

- **Faders for each project.** The work equalizer used to be the same for every project. Now a project can have its own settings: Auto or Manual and all four faders. A firmware project can keep the local model off while a website uses it first, for example.
  - With a project open, the equalizer has a switch: **All projects** or **Only** *the project's name*. Its own settings start as a copy of the global ones; after that, the faders and presets change only that project. A dot on the equalizer button shows when the open project has its own settings.
  - They apply everywhere the faders do in that project: who gets hand-offs, how much Claude hands off, background to-dos, plan steps, and Claude at Off, which then hands that project's requests to Codex while the others still use Claude.
  - **All projects** puts it back on the global settings. Changing the global faders doesn't change a project with its own.
  - Projects with their own settings show **Own faders** on the Projects tab. The request log and the route tag say "(this project)", and the connection for other tools lists them.
  - They come back if you remove a project but keep its data, then add it again.

## 0.48.0 (2026-12-17)

- **"Redone" now means the work was actually redone.** A hand-off used to count as redone whenever Claude, or a later hand-off in the same request, changed the same file. In plans that build one step on another, that was nearly every step: on one computer it marked 44 of Codex's 81 hand-offs redone, and the track record, which counts redone as bad, moved Codex down for bugfixes, features and tests although it had failed 2 of 81. The work went to agents that failed more often.
  - Now each hand-off remembers fingerprints of the lines it added (not the code itself). When the request ends, after any review and its fixes, it counts as redone only if at least 3 in 10 of those lines, and at least two, were removed or rewritten. Later steps that add to the same file don't count.
  - The old marks are cleared once, when this version first starts, so agents moved down by them get their work back.
- **The local model uses the shared memory.** It had a tool to search it but was never told to use it, and in three weeks on one computer it made no look-ups in 40 hand-offs, against Codex's 721 in 81. Its instructions now say when to use it. When one of its commands fails, Starwright looks up what memory holds about that command (`npm test`, `pio run`, `qb64pe`) and adds it to the result, once per command in a run.
- **The local model reports what it found instead of running out of time.** Most of its failed hand-offs were debugging something it couldn't crack: 30 to 50 steps of throwaway probe scripts and re-run tests, until the time limit ended the run with no report, so the next agent started from nothing.
  - After 10 commands in a row without a change to the project, it's told to make the fix or write up what it found. After 16, it's asked to stop and report. Scratch files don't count as changes.
  - With a fifth of its time left, it's asked to finish and report.
  - A report like that, with nothing changed, still counts as a failed hand-off, but the next agent is told what it found. Changes that pass the checks are kept, with a note for Claude to check what's left.
- **A hand-off log for other tools.** The connection for Claude Code and other tools (the MCP server) can read the hand-off log: what each agent was asked, how it went, and its report. That makes it possible to see why an agent's hand-offs fail without opening the computer they ran on.

## 0.47.0 (2026-12-14)

- **Tags for projects.** The Projects tab was one long list. Now each project can have tags (website, esp32, server, test…), and the tags above the list filter it.
  - **Tags** on a project opens its tags underneath: click one to switch it on or off, or type a new one (several at once with commas). A tag is spelled the same on every project, so "esp32" and "ESP32" don't become two.
  - Click a tag above the list to see only those projects; click a second to see projects with both. **No tags** shows the ones still to sort. Starwright remembers the filter.
  - **Search projects** looks at names, folders and tags.
  - Each project shows when it was last opened.
  - Tags are in the backups, and come back if you remove a project but keep its data, then add it again. The connection for other tools lists them too.

## 0.46.0 (2026-12-14)

- **The local model no longer reports finished work while the checks fail.** When it says it's done, Starwright checks what it changed (script syntax, JSON files, the project's `npm test`). If something fails, it gets the failure back and carries on, up to three times. If the checks still fail, the hand-off counts as failed: its changes are undone and the next agent takes the task. On the five realistic calibration tasks with Qwen3.6, 20 of 20 runs passed with this, against 16 of 20 without.
  - Starwright runs `npm test` once before the local model's first code change, so tests that were already failing aren't held against it. The time the checks take isn't counted against its time limit, but a slow test suite makes its hand-offs longer.
  - Changes to docs or pictures only are not checked.
- **A failed `npm test` now shows the failure.** What agents were told was often only the test runner's own internal stack lines, which come last; those are left out now, for every agent.

## 0.45.0 (2026-12-10)

- **The Run view: a preview for command-line apps and scripts.** A project that isn't a web page used to show "Nothing to preview." Now the preview runs the program in a terminal instead.
  - Starwright guesses the command from the project's files (`python main.py`, `node cli.js`, `npm start`, `dotnet run`, `cargo run`, `go run .`, a single script…). If it can't tell, it asks you to type the command once.
  - **▶ Run** starts it in the project folder, with the project's Secrets as environment variables, and you can type into it. You can also save what to type into it, one line at a time, so a program that asks questions runs on its own.
  - Save several ways to run it (＋, then pick one from the list): with `--help`, on a sample file, with different answers.
  - It runs again by itself after each request, the way a web page reloads, unless nothing changed since its last run. A run that started by itself stops after a minute, in case it's waiting for you to type something.
  - A line under the toolbar says how it went: finished OK or its exit code, how long it took, and whether the output changed since last time (**Show last time** shows the old output).
  - **📍 Point** sends what it printed, or just the part you selected, to Claude with your next message, as Point does for a page.
  - **▶ Run view** in a web project's preview switches to it (for a project that's both), and **🌐 Page** switches back. Starwright remembers the choice for each project.
- Fixed a test that sometimes failed on Windows because a file's time can read slightly earlier than the clock.

## 0.44.0 (2026-12-10)

- **Claude's own changes are checked too.** After Claude changes code itself, Starwright now runs the same quick checks it runs after every hand-off: script syntax, JSON files, and the project's `npm test`. A line in the chat says how they went. If they fail, Claude is told what failed and fixes it once, in the same request, before Codex's review; the checks then run again and the chat says whether the fix held. Claude is told to leave a failure alone (and say so) if it was there before the request. Changes to docs or pictures only don't run them. **Check Claude's changes** in Settings turns this off; a slow test suite adds its time (up to 90 seconds).
- **Remove what a failed hand-off left behind.** When the last agent that could take a hand-off fails or is stopped part-way, its half-done changes used to stay in the project. Now the chat shows them with **Remove its changes**: files still as it left them go back to how they were before it started (files it made are removed, files it deleted come back), and any file that changed again since (Claude carried on with it, you edited it) is left alone and listed. **Put them back** reverses it. Claude is told either way with your next message. It works once the request has finished.

## 0.43.1 (2026-12-10)

- **Background to-dos are reviewed before they come in.** When Cline did the to-do, Codex reviews its work in the copy first, as it reviews Claude's. If Codex finds real problems, Cline gets one go at fixing them there, so what comes in is the fixed version. The review's verdict shows with the message, and its findings show with the report. Codex's own background work isn't reviewed (no agent reviews its own work), and the message says so. Reviews switched off in Settings, or a nearly used-up Codex plan, skip it as usual.
- The Remote access test checks the equalizer instead of the old Claude/Codex slider, which the equalizer replaced in 0.15.0.

## 0.43.0 (2026-12-10)

- **Background to-dos: Codex or Cline does a to-do while you carry on with Claude.** Each to-do in the Notes tab has **🌙 In the background**. Starwright makes a copy of the project as it is right now, unsaved work included, and Codex or Cline (whichever the equalizer picks) does the to-do there. Your chat and your files carry on as normal meanwhile.
  - When it's done, and no request is running, its work is merged with whatever you and Claude changed in the meantime. It comes into the chat as one message with its own **Undo**, the helper's report is beside it, and the to-do is ticked off. Claude is told about it with your next message.
  - If you both changed the same lines, it waits for you to choose: use the helper's version there, keep yours, or drop it all. Everything that doesn't clash comes in either way.
  - One background to-do per project at a time. A strip above the message box shows it, with **⏹ Stop** to drop it. If it fails or changes nothing, nothing comes in and the to-do stays on the list.
  - The copy shares the project's installed packages instead of copying them, so the helper is told not to install any. A background to-do running when Starwright closes is dropped, and the to-do stays on the list.
- **Messages from Claude Code wait in line too.** A message sent through Starwright's MCP server (`send_message`) while a request is running in that project now joins the same line as one typed in the app, instead of being sent straight in while the other one is still working. The reply that comes back is for that message only. If the line is paused (Stop, a problem, a plan waiting for approval), it says so and why instead of waiting silently, and `wait_for_reply` picks up where it left off.

## 0.42.0 (2026-12-08)

- **Queue your next message while a request is running.** The message box stays open while Starwright works. Type the next thing and press Enter (or **⏳ Queue**): it waits in line above the box and goes by itself as soon as the request before it is done.
  - Each waiting message can be changed (✎), moved up or down, or removed (✕) before it goes. Several can wait, and they go one at a time, in order, as Build, Plan or Ask (whichever was picked when you typed it). Pictures and a part you pointed at go with it.
  - The line waits for you instead of carrying on when the request before needs you: after **Stop** or a problem it pauses until you press **▶ Resume**; while a plan waits for approval, or Starwright asks how to go on (plan it first? let Codex do it?), it carries on once that's answered.
  - It's kept by Starwright itself, not the window: it keeps going while you look at another project or Settings, a phone over Remote access sees and changes the same line, and it survives a restart (paused then, so nothing starts on its own).
  - Each message still gets its own Undo, so undo, preview and the review work as they always have.

## 0.41.0 (2026-12-05)

- **Download straight from the Files list over Remote access, and whole folders as a .zip.**
  - Every file and folder in the list has a ⬇ at the end of its row. A file saves onto the device as it is, with no need to open it first. A folder saves as one .zip, and **⬇ .zip** at the top saves the whole project.
  - A .zip holds what the Files list shows there: no `node_modules` or other ignored folders. Files that usually hold passwords or keys are left out, and the list says how many.
  - A .zip is written as it's sent, so nothing is held in memory or written to disk first. One download is at most 20,000 files and 2 GB; past that, download a folder inside it.
  - As before, it needs full access, and the buttons only appear on a phone or another computer's browser.
- **Starwright notes what it was doing when it stops responding.** On one computer it hung after updating to 0.40.0, and Windows recorded only that it hung. Now, when it stops responding for 5 seconds, it writes to `logs/hangs.log` in its data folder:
  - which actions were under way;
  - where it was in its code;
  - how long the hang lasted, once it's over.
  
  Nothing leaves the computer. It can be read over Remote access, so the next freeze can be tracked down.

## 0.40.0 (2026-12-05)

- **Download project files over Remote access.** In the Files tab on a phone or another computer's browser, an open file now has a **Download** button that saves a copy onto that device. It's most useful for files the tab can't show, such as builds, archives and databases.
  - It needs full access, the same as opening a file there. A read-only device still only sees the names.
  - Files that usually hold passwords or keys (`.env`, keys, certificates) can't be downloaded, the same as they aren't shown. Nothing outside the project folder or in `.git` can be reached.
  - Big files go straight to the device's downloads rather than through the page. If a file can't be downloaded, the tab says why.
  - On the computer itself, where the file is already, the button isn't shown.

## 0.39.1 (2026-12-03)

- **A hand-off that needed a second go reports the work of both goes.** When an agent runs out of time part-way, it gets one more go to finish. The result only listed what changed in the second go: one that only checked the first go's work came back "no files changed", with no diff for Claude to review. The files changed, the diff, the checks and any leftover files now count from before the first go.
- **Notes about one agent aren't added to another agent's hand-offs.** The remembered conventions Claude checks a change against included notes about Codex (what to do when it times out, a text-encoding bug it makes) on the local model's hand-offs. A note that names only another agent is now left off. General notes, and notes about the agent that did the work, are kept.

## 0.39.0 (2026-12-02)

- **The local model can search Starwright's memory while it works.** Its new **recall** tool searches this project's memory and what's kept for the whole computer, such as where a tool is installed and how to run it.
  - Before, it only had a short summary chosen before it started. Anything else it had to work out again, or install again.
  - It can't save to memory: saving stays with Claude, since its reports aren't always right.
  - Secrets in what it finds are hidden, as in a command's output.
- **A hand-off's result points out files it seems to have left behind.** New files named like scratch or backups (`_debug.mjs`, `physics.js.bak`, `scratch.py`, `main.old.js`) are listed with a note to delete them unless the task wanted them.
  - Before, they only appeared in the list of changed files. In one project the local model left three behind, and Claude had to notice each one.
  - It applies to every agent's hand-offs. Files that were already there don't count.

## 0.38.1 (2026-12-02)

- **The local model gets more time when it writes slowly,** instead of running out of time on work it was getting right. In one project it ran out of time on 6 of its 13 hand-offs: it wrote at 30-40 tokens a second and took about 40 s a step.
  - The usual limits (15 minutes, or 10 for simple work with another agent lined up) assume about 60 tokens a second. A model writing slower gets longer in proportion, up to 2½ times: at 35 tokens a second, 15 minutes becomes about 26.
  - The speed is measured as it works and remembered for the next hand-off. It never gets less than the usual time.
  - The hand-off says when it was given longer, and if it still runs out of time, how long it had and why.
  - A model that stops writing or reads too slowly is still stopped early, as before.

## 0.38.0 (2026-12-02)

- **Tools installed while Starwright is running are found by name from the next request on.** Before, Starwright kept the PATH it started with, so a newly installed tool was "not recognized" until Starwright restarted, and the next project often installed it again. This happened on one computer with arduino-cli, Go and Python.
  - Starwright now picks up folders newly added to PATH before each request, terminal and Deploy.
  - It restarts Claude, keeping the conversation, when the PATH has changed.
- **The agents check before installing a tool for the computer** (PlatformIO, arduino-cli, Go, a compiler, a CLI):
  - They look in Global memory, the tool's usual folder and `python -m <tool>`. A tool installed with `pip --user` isn't found by name but is still there; PlatformIO was installed twice this way.
  - When they install one, or find how to run one, they save it to Global memory with where it is and the command that runs it, so every project knows.

## 0.37.0 (2026-12-02)

- **Claude, Codex and Cline can look at how your other projects did something similar,** so they don't research it again. The new **other_projects** memory tool searches the other projects on the same computer:
  - their remembered facts (setup, procedures, decisions, pitfalls);
  - the plans you approved there;
  - the commands that worked there;
  - what you asked for there.

  Without a search, it lists the other projects and what each one is.
- Each result names its project. The agents are told to adapt what they find, not copy another project's servers, paths or names.
- They're told to check it before working out something new, such as a deploy, a server setup, logins or payments.
- **What's left out:**
  - a project's own preferences (your general ones are already global);
  - commands that failed;
  - projects taken off the Projects list.
- Each computer has its own memory, so projects on another computer aren't included.

## 0.36.0 (2026-12-02)

- **Agents can look up what was actually run before.** Every command run for a request is now kept in searchable history:
  - commands Claude runs, and those a hand-off runs (Codex, Cline or the local model);
  - other programs' tools (such as a Hyper-V server's);
  - the saved Deploy.

  Each one is kept with whether it worked, the start of its output, and the request it was for. Commands that only look around (`ls`, `cat`, `git status`) are left out.
- The **history** tool has a new `kind` option: `conversation` (as before), `commands` or `all`. So "how did we restart the VM last time?" finds the command that worked instead of working it out again. Claude is told to check it before deploys, restarts and other jobs that were done before.
- Building an approved plan is filed under the request that led to the plan, not "✅ Approved the plan".
- **Each project's older chat log is moved over once,** shortly after the project's chat is first opened. On the biggest project on Lazarus (about 2,500 commands) that takes under a second.
- Secret values stay hidden: the project's secrets are masked as in the chat, and keys that look like secrets are hidden too. Deleting a project deletes its commands as well.

## 0.35.0 (2026-12-01)

- **Global memory has its own tab at the top**, next to Chat. It shows what Claude, Codex and Cline remember for every project: your preferences, and lessons that aren't about one project. You can add, edit, tidy up and health-check them there without opening a project.
- **A project's 🧠 Memory now shows only that project's memory.** The "This project / All projects" switch is gone. A link in it opens Global memory.
- **Fixed: a request could look finished after a visit to Memory.** Before Claude gets a request, Starwright takes a few seconds to get it ready: it saves the Undo copy, sorts the request, and sometimes compacts a long conversation first. If you opened Memory (or Settings, or another project) in those seconds and came back, the chat showed neither your message nor that Claude was working. Now it shows both. Schedules and GitHub backups also wait for a request in that stage, as they already did for a running one.

## 0.34.0 (2026-11-30)

- **The Cline model menus in Settings show each model's price** next to its test results, for example "$0.25 in / $8.80 out per M" (dollars per million tokens). The prices are Cline's pay-as-you-go rates, from the same public model list Cline itself reads; no key or account is sent.
- ClinePass is flat-rate, and Cline doesn't say how each model counts against its limits, so the prices are a guide to which models are costly, not a bill.
- A model with no exact match in Cline's list (such as Qwen3.8 Max, which is only listed in dated versions) shows no price rather than a guess.

## 0.33.0 (2026-11-30)

- **A Calibrate button in the work equalizer.** It runs the standard coding tasks on the agents you tick (Claude, Codex, Cline and the local model). Each agent works the way its hand-offs run, in a throwaway folder, and is checked with tests it never sees.
  - **It shows** each agent's pass rate and time.
  - **It suggests fader positions**, says why for each, and puts them on in one click.
  - **Quick:** the 5 small tasks once, a few minutes per agent.
  - **Full:** those plus 5 real-size tasks, twice each, an hour or more.
- **It's only run when you press it.** It uses real plan usage, and Claude is unticked by default, because its fader is about how much of your Claude plan to spend, not quality.
- **It keeps going if you close the panel.** It can be stopped, and the last result is kept across restarts.
- **How the faders are suggested:**
  - Codex and Cline by pass rate: 90% or more Often, 70% Sometimes, 40% Rarely, otherwise Off. Running out of time costs a step.
  - The local model keeps simple hand-offs if small tasks pass 4 in 5, each under 3 minutes, with no timeouts. Otherwise it goes back to background jobs only.
  - Claude's fader, and any agent that wasn't run, stay where they are.
- The calibration eval now uses the same runner as the button.

## 0.32.4 (2026-11-30)

- **A calibration test that measures each coding agent on the same work.** `VIBEAPP_CALIBRATE=1 npm run eval -- calibrate` gives Claude, Codex, Cline and the local model the same 10 tasks, each run the way its hand-off runs: the 5 small ones, plus 5 in a 22-file bookshop project. Those are a discount code over three files, a bug two files away from the failing test, tests that must catch planted bugs, a refactor and a web page fix. Hidden checks score the results. Without the switch, it only checks itself for free: every hidden check fails untouched work and passes a correct solution.
- **First results (2 runs a task):**
  - Claude, Codex and Cline on Kimi passed 20/20, and Cline on deepseek-v4-pro passed 20/20 too, but 4–7× slower.
  - The local model (Qwen3.6) passed 10/10 small tasks and 6/10 real-size ones, so it keeps simple coding hand-offs only.

## 0.32.3 (2026-11-30)

- **The Claude Agent SDK is updated to 0.3.332** (Claude Code 2.1.332, was 0.3.283).
- **Claude in a project only sees the project's own skills.** The new Claude Code lists every skill on every request: the ones in your claude.ai account and those from your own Claude Code (Word, Excel, PowerPoint, Chrome, computer use, Docs, scheduling and more). That came to about 6,000 tokens, and none of them work in a Starwright project. Now only skills in the project's own `.claude/skills` folder are offered.
- Some new Claude Code tools aren't offered either, because they belong to the claude.ai apps: artifacts, designs, sending files or messages to your phone, notifications, feedback, and Chrome setup.
- **Claude now reads about 22,100 tokens at the start of a build session.** It was 30,000 this morning: measured with a real request both times.
- The Plan mode test copes with the newer Claude declining a writing command on its own. It asks once more, so Starwright's guard still gets tested, and nothing may be written either way.

## 0.32.2 (2026-11-30)

- **Claude in a project only gets the tools Starwright gives it.** Before, it also picked up the tool servers and claude.ai connectors set up for Claude Code on the same computer. On this PC those were connections to Starwright on Lazarus and DevBox, so a build request could in principle have sent work to another computer. Claude had never done that, but nothing stopped it.
  - **What Claude still gets:** the project's own servers in its .mcp.json (Starwright now reads that file itself, including `${NAME}` values), your extensions from the Extensions screen, and Starwright's own tools.
  - **Your own Claude Code** keeps its connections.

## 0.32.1 (2026-11-30)

- **Claude reads less on every request.** At the start of a build session it used to get about 30,000 tokens before your message. Now it's about 6,500 less, about a fifth. Each step of a request reads that again, and a new or compacted session pays for it in full, so this saves plan usage on every request.
  - **Claude Code's own file memory is off in Starwright.** It told Claude to keep notes in files under `~/.claude/projects/`, beside Starwright's memory, and cost about 3,900 tokens a request. Starwright's memory is unchanged, and your own Claude Code keeps its memory.
  - **Tools that don't work in Starwright aren't offered:** Claude Code's own scheduling (Starwright's schedules stay), worktrees (work in another folder that the preview, Undo and the review would miss), background-task tools (already switched off), code-review findings, other sessions, phone notifications and design sync.
  - A new test counts what Claude reads, without anything leaving the computer, and fails if it grows past a set limit.
- **Test runs no longer leave empty memory folders** under `~/.claude/projects/`.

## 0.32.0 (2026-11-30)

- **Claude and Codex search the web when an answer needs it.**
  - They do it on their own, without asking, when the answer depends on something current or that they aren't sure of: the latest version of something, a library's docs, prices, news, an error message they don't recognise. They prefer official sources and say where the facts came from.
  - **Chat tab:** Claude and Codex can now search. Before, they couldn't look anything up.
  - **Questions in a project** (Ask, or a plain question sent from Build): the same.
  - **Build requests:** Claude could search before, but its web tools were hidden until it looked them up, so it rarely did. Its instructions now say when to search.
  - Cline and the local model can't search. Cline, run in the background, uses a set of tools that has no web search.
  - **Settings › Search the web when needed** turns it off for all of them. It's on by default and applies to new chats and questions.
- **The tests clean up after themselves.** Each test run gets one temp folder, deleted at the end, and Codex's list of trusted projects no longer fills up with test folders. `npm run clean-tests` clears what older runs left behind.

## 0.31.0 (2026-11-28)

(0.30.0 is kept for lessons shared across projects.)

- **Give an extension to Cline and the local model too.**
  - Each installed extension now has **Also for Cline** and **Also for the local model** in the Extensions screen. Both are off until you switch them on.
  - **Cline** gets the extension's tools in its hand-offs.
    - Starwright's safety check allows them only when Cline is building.
    - They're started in a way that works even when a folder has a space in its name.
    - An extension that needs keys isn't offered to Cline: its tool settings are written to a file for each run, and the keys would be in it.
  - **The local model** gets the extension's tools next to its own six. Starwright starts the extension for the hand-off, passes each call on, and stops it afterwards.
    - What an extension says is hidden from secrets like a command's output.
    - An extension that won't start is named in the task and the hand-off. The others still work.
    - At most 24 extension tools are offered, because each one is read on every step.
  - **Browser tools stay with Claude and Codex.** Both switches are greyed out for Playwright, as decided in 0.29.3.
- **Claude is told who has which tools.** The hand-off tool now lists the extensions Codex, Cline and the local model each have, and who has a browser, from your switches. In 0.29.3 it said "only Codex has the browser", which was wrong once Playwright was switched off.

## 0.29.3 (2026-11-28)

- **Browser checks stay with Claude and Codex.**
  - Claude was told every helper has the Playwright tools. Only Codex does: the local model and Cline don't, so asking them for a browser check had both trying to install and script a browser.
  - Claude is now told only Codex has the browser, and to do the browser check itself when the local model or Cline took the task.
  - The local model and Cline are told they have no browser: do the rest of the task, and say which browser checks are left for Claude.
- **The local model's finished work isn't undone when it gets stuck afterwards.**
  - When it makes the same call four times, it's now asked for its report instead of being failed. It used to be failed, and its changes were undone before the next agent started. On a real install that undid a correct edit, because the model only got stuck on the browser check after it.
  - If it still keeps calling tools, it's stopped as before.
  - Writing a file with exactly what it already holds now says so, so the model tries something else sooner.

## 0.29.2 (2026-11-27)

- **Cline's "Submission recorded (verified):" note no longer starts its answers.**
  - When a brief, summary or hand-off report was written by Cline, the note it adds on handing the answer in was kept at the front. It turned up at the top of a project brief, which every agent is given with every request.
  - It's left out now.
  - A brief that already has it is cleaned by the health check's **Rewrite the brief**.

## 0.29.1 (2026-11-27)

Fixes from building a small app through Starwright on a real install to test memory.

- **A private temp folder for the work Starwright runs.**
  - A test the local model wrote "cleaned up" by emptying the computer's whole temp folder.
  - Code that deletes files can't be seen by the command check, and the local model has no sandbox.
  - Hand-offs to the local model and Cline, Codex when it runs without its sandbox, and the project's tests after a change now get their own folder inside the temp folder (`starwright-helpers\<project>`) as TEMP, TMP and TMPDIR. A clean-up like that can only empty that folder.
  - What's left in it for a day is cleared.
  - Every hand-off is also told that tests may only delete what they created themselves.
- **One question per risky command.** After you allowed a command in Starwright's prompt, Claude Code's own check asked about the same command again. Allowing it once is enough now.
- **Every way of deleting a folder asks first.** PowerShell's `rm -r folder` ran without a question: the check knew `-Recurse` and `rm -rf`, but not `rm -r` alone or PowerShell's shortened `-r` and `-rec`.
- **The note-taker keeps the lessons:**
  - **Stronger model when it matters:** a request where something went wrong or nearly did (a mistake Claude caught, something deleted by accident, a security risk found in review), or where a hand-off reported "Worth knowing next time", is noted by Cline or Haiku when one is set up, not the local model. On the real install, the local one let the biggest lesson of the build go.
  - **Room for it:** such a request may save up to 5 facts, not 3.
  - **Told so:** a problem the assistant reports is always worth a pitfall about how to avoid it.
  - **The helpers' points** are each to be saved, or left when temporary or trivial (a port used for one check).
  - **The last look before a fresh session** now reads the recent hand-offs' points too.
- **A feature you asked for is a decision, not a house rule.**
  - It's only saved as a preference when you said it as one: "always", "never", "from now on", "by default"…
  - On the real install, an API-key feature had ended up in the brief's rules.
- **Claude's own check isn't a procedure.** A temporary server started and stopped with data in the temp folder isn't saved as one.
- **The brief follows a corrected key fact within minutes,** not up to three hours later. It had said the old port for an hour.
- Unit tests for each.

## 0.29.0 (2026-11-27)

Memory checks its own health, and what goes wrong in it is stopped where it starts. Both come from reading what a real install had saved:
- a brief that listed the brief-writer's own instructions ("At most 500 words, plain text, no preamble") as the user's rules
- the same pitfall and the same deploy saved twice
- a "start it with a test key, after deleting the data" command saved as a key procedure, so every agent was given it with every request
- the same Alpine lessons learned separately in each project

**The causes:**
- **The brief checks itself.** Lines that repeat its instructions, "rules" the user never gave (a decision or an approved plan isn't one), and whole command lines already saved as a procedure (they become a pointer to it) are taken out before it's saved. The writer is also told plainly that only the user's rules go under CONVENTIONS AND RULES.
- **The same fact saved again in other words** replaces the old one instead of sitting beside it, when it means the same and keeps the old one's details. The old wording can be restored. Less alike than that, the health check suggests a merge.
- **Procedures earn their place.**
  - A procedure is never a key fact.
  - A step for trying something out isn't saved as one: a test key, wiping data to start again, killing a leftover process.
  - Commands run with a test key aren't shown to the note-taker as material for a procedure at all. (A model had folded the test run into the deploy.)
  - The tidy-up never makes a procedure key either.
- **Hand-offs bring back what was learned.** Codex, Cline and the local model end each hand-off with "Worth knowing next time" (at most 3 points, or nothing). The note-taker reads that from the hand-off's saved report and saves what lasts, as it does with Claude's side.

**The health check:**
- **What it looks for:**
  - The brief repeating its instructions, rules the user never gave, or whole commands.
  - Two facts that say the same thing, found by meaning. Two approved plans or two dated decisions are never taken for one.
  - Test steps saved as procedures, and procedures that delete things marked key.
  - The same lesson saved in two or more projects.
- **When it runs:** once a day per project, after a request; or **Check now**.
- **No model to find things.** A background job only drafts the wording of a merge, or of the one fact for all projects. Every number in a draft has to be in the facts it came from, or the fullest wording there is is used instead.
- **Memory screen → Health:** each suggestion shows the facts involved, the brief lines it would take out and why, and what the fix would save. The buttons are **Rewrite the brief**, **Merge**, **Unmark key**, **Forget**, **Make it one fact for all projects** and **Dismiss**.
  - Nothing changes until one is pressed.
  - A suggestion whose facts changed since the check is dropped rather than applied.
  - A dismissed suggestion isn't made again.
  - Retired facts can be restored.
- **Over Remote,** a read-only device can see the suggestions, and only a full-access one can apply or dismiss them.
- **The usage report has a Memory health section:**
  - what the last checks found, by kind and project, saying when a kind turns up in several projects ("likely Starwright's own doing": the line to act on in Starwright itself)
  - the helpers' memory look-ups against their hand-offs
  - how many suggestions were applied and dismissed, which is what a later "make this automatic" will go by

**Tests:**
- Unit tests for each part.
- Two new cases in the memory evaluation:
  - A test start isn't saved as a procedure, while the deploy is, and isn't key. Haiku passes it.
  - What a helper found out is saved.
- On LM Studio's Qwen, the test start was never saved as a procedure, but sometimes the deploy wasn't saved either.
- An end-to-end step on the Memory screen.

## 0.28.2 (2026-11-27)

- `npm run try-tool` without `--suites` dropped the tool's name, and stopped at its usage line (the Codex runs in 0.28.1 had the option or came before it). It also no longer suggests marking a version that's already tested. Cline 3.0.76 passes it: 12 of 12 Cline smoke tests and the update check.

## 0.28.1 (2026-11-27)

- **Codex 0.172.0 is tested with Starwright,** so it isn't marked untested. Its takeovers, Ask, the Chat tab, hand-offs (one, a second continuing the same session, two at once), an MCP server given to it and the check an update gets all pass. Cline stays at 3.0.76.
- **Starwright starts the first Codex or Cline on the PATH,** as a terminal would. It used to prefer any `codex.exe` or `cline.exe` it could find, even one further along the PATH, which could be a different copy from the one just updated.
- **`npm run try-tool -- <codex|cline> [version]`** tries a new version before anyone updates. It installs into a throwaway npm folder, so your own copy isn't touched, and puts it first on the PATH. It then runs the smoke tests against it, checking that Starwright really starts that copy. Last, it writes the release notes since the tested version, and what its `--help` gained or lost, to `test-results/try-tool/`. `--mark` raises the tested-with version when everything passed; `--quick` gives the notes alone, with no plan usage; `--suites` picks which smoke tests to run.
- The tests read the tested-with versions from the code, so raising them doesn't break the tests.

## 0.28.0 (2026-11-27)

Starwright can update Codex and Cline for you, when you press **Update**. It then checks the new version still works with Starwright, and if it doesn't, puts the old one back with one click. This is the check that would have caught Cline 3.0.75 stopping every run at its end.

- **An Update button** in the new-version notice and in **Settings → Updates**, for a Codex or Cline installed with npm. Installed some other way, Starwright says to update it the way it was installed; if it can't tell, it shows the command as before.
- **What's new** links to the version's release notes on GitHub.
- **Not yet tested with Starwright:** each release names the newest Codex and Cline it was tested with (now Codex 0.158.0 and Cline 3.0.76). A newer one is marked, so you know you're going first. You can still update.
- **What Update does:**
  - New work goes to the other agents. Hand-offs, background jobs or Codex's usage check already running on that tool finish first, for up to 15 minutes. A Cline that Starwright keeps running between requests is stopped.
  - If the tool is running outside Starwright (in a terminal, an editor, or left over), it stops before npm touches anything: on Windows a running program can't be replaced, and npm stopping part-way can leave a broken install. Close it, and press Update again.
  - It runs `npm install -g` for that exact version. Nothing can start the tool meanwhile.
  - It checks the new version:
    - `--version` says the new version (not another copy earlier on the PATH)
    - its `--help` still lists every option Starwright passes it, and Codex still has `exec resume` and `app-server`
    - a short real run through Starwright's safety hook answers. Codex runs once; Cline runs once as background jobs use it and once as hand-offs use it. A tool call the hook refused counts as a failure. This uses a little of that plan.
- **If the check fails,** the notice turns orange, lists what went wrong, and the tool gets no work until you choose:
  - **Put the old version back:** reinstalled the same way, and the bad version is skipped in the notice.
  - **Check again:** after fixing a sign-in or a plan limit, say.
  - **Keep it:** your call, when the problem isn't the update.

  This holds across restarts. An update cut off by closing Starwright counts as failed, since its new version was never checked.
- **The usage report's Tools section** says when an update failed its check, or is under way (Settings, Remote and the `usage_report` tool).
- **Over Remote,** only a device with full access can update, put back or keep. The Update button only installs the newest version Starwright found on npm.
- Unit tests for each step, smoke tests that run the check on the Codex and Cline installed here and `npm install -g` into a throwaway folder, and end-to-end steps that drive the notice through a failed check, putting the old version back and one that passes.

## 0.27.0 (2026-11-26)

Memory keeps a record of how it's doing: which facts it put in front of each agent, which of those mattered, and when you had to tell an agent something it already held. The usage report has a Memory section, so over a few weeks you can see whether memory is getting smarter or just bigger. Also a fix for Cline 3.0.75, which stopped every Cline run at its very end.

- **What each agent is given is recorded:** each fact put in front of an agent, which agent, and how it got there:
  - **pushed** with a request or hand-off
  - **brought along** by a linked fact
  - **looked up** with the recall tool

  Key facts aren't listed, because every request has them. Records are kept for 180 days.
- **After each request, the note-taker judges what was given:** which of those facts bore on the exchange. The report shows the share that mattered, for each way of being given.
- **It notices when you repeat something memory held:**
  - **missed:** you had to correct or remind the agent, and the fact hadn't been put in front of it in the last few requests. Search let it down.
  - **ignored:** you had to correct or remind it, and it had been given the fact, or the fact is key.
  - **said up front:** you mentioned it in a new request without anything having gone wrong. This isn't counted as a failure.

  A fact memory had wrong, which you correct, is updated as before and isn't counted. A correction that came from what you said is now marked so on the fact it replaced.
- **A fact search keeps missing isn't retired as unused.** Facts nobody has used in two months are retired. A fact you had to repeat was clearly needed, so it's kept.
- **The note-taker's own search no longer counts as using a fact.** It looked up 15 facts after every request, which made almost every fact look used. So "never used" and retiring unused facts meant very little.
- **The usage report's Memory section** (Settings, and the `usage_report` tool) shows:
  - facts given, by way, with how many mattered
  - look-ups by agent
  - misses by kind, and by week
  - the facts missed most often
- **Cline 3.0.75 works again.** That version ends a run with a new `submit_and_exit` tool, which Starwright's safety hook didn't know, so it refused it and stopped the run.
  - Every background job on Cline fell back to Haiku, which used your Claude plan.
  - The tool is now allowed: it only hands in an answer.
  - The answer it hands in, and what Cline said just before, become Cline's result, on both the hosted and the one-off Cline.
  - A background job's JSON is found even with Cline's "Submission recorded…" line after it.
  - When a background job's answer doesn't fit the format, the reason now quotes the start of what Cline said.
- Unit tests for each, four new cases in the note-taking evaluation (`VIBEAPP_EVAL_ONLY=memory npm run eval -- helpers`), and the real Cline smoke tests (12 of 12).

## 0.26.0 (2026-11-24)

Plugins, parts 2 and 3: a plugin can now do things as well as show them. It can run commands from a button, after each request, hand-off or Deploy, or on a schedule. Claude and Codex know how to write plugins, and their panels open over Remote. Starwright comes with a second example, **TODO Finder**, that uses all of it.

- **Commands.** A plugin can list programs it runs on this computer, from the project's folder: a list like `["node", "{plugin}/scan.js"]` (`node` is Starwright's own, so it works without Node installed), or a command line for the shell. It doesn't get the project's secrets.
  - **Shown word for word.** Each command is on the approval screen exactly as it will run, with when it runs by itself.
  - **Only the approved copy runs.** Its own scripts run from a copy of the files you approved, so a script changed afterwards never runs; the plugin waits for you to approve it again.
  - **What it prints is kept** with each run (secrets masked). Lines starting `::status`, `::note`, `::notify` and `::json` give the run a one-line summary, add a line to the chat, send you an alert (with the new `notify` permission), or hand data to the plugin's panel.
  - **Stopped when it runs too long:** after 2 minutes, unless the plugin says otherwise (up to an hour).
- **Buttons** in the Plugins pane run a command, and how it went shows in the chat. Each plugin's card shows its latest run, with a list of runs and what each printed, and a Stop link while one is running.
- **Hooks** run a command when something happens in the project: a request finishes, a request changed files, a hand-off finishes, or a Deploy finishes. The command gets the event as JSON. Open panels with `records:read` hear the same events.
- **Schedules** run a command daily at a time or every so many minutes (at least 5), while Starwright is running. A time missed by more than 3 hours is skipped, and they stop while schedules are paused. A plugin for every project runs its schedules in each project opened in the last two weeks.
- **A plugin that keeps failing is turned off.** If its runs from hooks and schedules fail 3 times in a row, Starwright turns it off and says why in the chat and on its card.
- **Pause all** in the Plugins pane stops every plugin at once: no panels, commands, hooks or schedules until you resume them. Starting Starwright with `--safe-mode` starts with them all paused.
- **More for panels:** `starwright.commands.run` and `.runs`, `starwright.onEvent`, `starwright.notify` (with `notify`), and `starwright.chat.draft`, which puts text in the message box for you to send or not (with the new `chat:draft` permission).
- **Claude, Codex and Cline can write plugins.** They have two new tools:
  - `plugin_guide` hands them `docs/plugins.md`.
  - `plugin_check` checks a plugin they wrote: plugin.json, the files it names, whether its scripts parse, and whether anything a panel loads would be blocked. It also says whether you've approved it.

  Claude is told to use them when you ask for something Starwright doesn't have. They can't approve or run a plugin. When a request changes a project's plugin, the chat says it needs approving.
- **Over Remote,** the Plugins pane lists plugins and opens their panels, served from Remote's own address under a one-time token, in the same locked-down frame. A device with full access can use their buttons. A read-only device's panels can only read. Approving, turning on and off, adding and pausing stay on the computer. On a phone, Plugins is a tab beside Chat, Preview, Notes and Files.
- **TODO Finder** (Add TODO Finder in the Plugins pane) finds the TODO, FIXME and HACK comments in the project's code: after each request that changes files, every morning, and when you press Scan now. Its panel lists them by file, and Ask Claude puts a request about one in the message box. When a scan finds more than last time, it says so in the chat.

## 0.25.0 (2026-11-24)

Plugins, part 1: add things to Starwright that it doesn't have, starting with dashboards. You, Claude or Codex can write them, and Starwright comes with one: **Project Pulse**.

- **🧩 Plugins sits beside Preview, Notes and Files.** It lists the project's own plugins (`.starwright/plugins/<name>` in the project, so they go into git with it) and the plugins for every project (Starwright's `plugins` folder).
- **What a plugin is:** a folder with a `plugin.json` (name, version, description, what it asks for, and its panels) and the pages it shows. Its `plugin.json` is checked, and a plugin with problems says what's wrong. `docs/plugins.md` explains how to write one.
- **Nothing runs until you approve it,** and only on the computer running Starwright. The approval screen lists what the plugin asks for in plain words. What you approve is a fingerprint of all its files as you saw them, so if any file changes, or it asks for something new, it won't open until you approve it again, with anything new marked. A plugin can be turned off and on again without losing its approval.
- **A panel runs in a locked-down frame.** It gets the files you approved, copied when it opens, from an address of its own (`starwright-plugin://`). It has no internet, no other sites, no pop-ups or forms, and no way into Starwright's page, your keys or settings, or the rest of the computer.
- **A panel reaches Starwright only through `window.starwright`,** and each call is checked against the plugin's permissions:
  - reading this project's files (never files that usually hold keys, and nothing outside the project)
  - its own small store of data (1 MB for each project)
  - reading Starwright's records for this project: requests and how they ended, tokens by agent, hand-offs, and scheduled runs
- **Panels follow the theme.** They get Starwright's colours and font as CSS variables, which update when the theme changes.
- **Project Pulse** (in "Add the Project Pulse example") shows, for the last 7, 30 or 90 days:
  - requests and how many were done
  - requests each day, as a chart you can hover for details
  - tokens by agent, read and written
  - hand-offs by agent, with the models used and how many were done
  - each scheduled run's last result
  - how many files changed since the last checkpoint

  It remembers the range you chose. It's drawn without any library, because a panel can't load anything from the internet.
- **Not yet:** commands, buttons, hooks and schedules for plugins (part 2), tools for Claude and Codex to create, check and reload plugins, and plugins over Remote (part 3). From a phone or browser, the pane says plugins open on the computer for now.

## 0.24.0 (2026-11-24)

Memory learns which facts go together, so finding one brings along the others it's usually needed with.

- **Facts that keep mattering in the same requests are linked.** Two facts count as mattering together when both were written during one request (by Claude, Codex, Cline or the note-taker) or when both are about files the request changed. A file that a lot of facts are about (more than 8, like a big shared file) doesn't link them, because changing it says little about which facts belong together. A request that was stopped or ended in an error doesn't count.
- **A pair needs to matter together at least twice before it counts.** A request where a handful of facts mattered counts fully for each pair. One where many did counts less for each pair, and past 24 facts it isn't counted. Links fade by half every 60 days without counting again, and the faintest are removed.
- **Being shown together doesn't link facts.** Being attached to a request or turning up in a search doesn't count, so facts aren't linked just because they were shown together, which would then get them shown together more.
- **A fact found for a request brings up to three partners along**, even when they're worded nothing like the request. For example, "how do we release?" also gets "the build fails unless ELECTRON_RUN_AS_NODE is cleared". The agent is told that each one was brought along and which fact it came with. An agent's own memory search adds up to two partners of its top three results. Key facts neither bring partners nor come along, because they're in every request already.
- **Links follow a fact through changes.** A fact that's corrected, merged in a tidy-up or replaced by a newer one keeps its links. Deleting a fact removes its links, and erasing a project removes all of its links.
- **The Memory screen shows a fact's partners** on a 🔗 "Often needed with" line.
- **Measured on the memory search evaluation.** Ten requests were each worded like only one fact of a pair. Without links, one got both facts attached. With links, four did: every request that found the first fact also got its partner. Agent searches still put the right answer in the first five 93% of the time, the other requests' attachments didn't get worse (19 → 20 of 60 right), and off-topic messages still get nothing.

## 0.23.0 (2026-11-23)

A Files pane: look through the project's files without leaving the chat.

- **📁 Files sits beside Preview and Notes.** It lists the project's files as a tree, folders first, leaving out what `.gitignore` leaves out (`node_modules`, build output and so on). Without git, the usual package and build folders are skipped. Find a file by typing part of its name or path.
- **What the agents changed is marked.** A dot shows each file changed since the last checkpoint (green when it's new), and folders show how many changed inside. The list loads again when a request ends or changes are undone, as does the open file.
- **Click a file to read it.** Code is highlighted, with line numbers, in colours that suit the theme. Markdown is shown formatted, with a switch to its text. Pictures are shown. Only the first 512 KB of a big file is shown, and a binary file shows just its size.
- **Mention in chat** puts the file's path in the message box, ready to ask about it or have it changed. **Open in editor** opens it in its own program on the computer.
- **Read-only, and only the project.** Nothing in it changes a file. Nothing outside the project folder can be opened: no `..`, no absolute paths, nothing in `.git`, and no link that leads out of the folder. Files that usually hold passwords or keys (`.env`, `.pem`, `.key`, SSH keys, `.npmrc` and the like) are listed by name but never shown; `.env.example` is.
- **On a phone it's a tab** next to Chat, Preview and Notes, and Mention in chat goes back to the chat. Through Remote access, a full-access device can open files, a read-only one sees only the list, and Open in editor isn't offered, since it would open on the computer.

## 0.22.0 (2026-11-22)

Tokens show while a request runs, and Starwright says when there's a newer Codex or Cline than the one installed.

- **The "working…" line counts as Claude works**: the time so far, what Claude has written this request (its tool calls and edits included), and the conversation's size now, e.g. "Claude is working… · 1m 24s · ↓ 2.3k written · 148k context". What's being written is counted as it arrives (about 4 characters a token) and corrected to the exact figure as each step ends, so the line ends on the same number as the request's usage line. Helper agents' writing counts too.
- **A hand-off shows its own tokens** next to its clock, "Codex is working · 0:12 · read 19k · wrote 163", counting up step by step: Codex from its session file as it writes it (its events only give them at the end), Cline from its per-step figures, the local model as it reads and writes. They stay on the card when it's done, until the chat is reopened.
- **Remote screens get the same line.** The live figures aren't kept in the chat history; the usage line at the end still is.

- **A notice under the top bar** names the new version, the one Starwright is using, and the command to update it (`npm i -g @openai/codex@latest` or `npm i -g cline@latest`). It only says so. A new version can change what Starwright relies on, so you choose when to update, while nothing is running, and try a small task afterwards. Skip this version, or Not now until the next start. A newer version still shows after a skip.
- **Settings, Updates lists the tools** with the version in use and the newest on npm, a Check tools button, and skipped versions to bring back. The Claude Agent SDK is listed too. It's built into Starwright, so a newer one comes with a Starwright update and gets no notice.
- **Checked a minute after start and twice a day**, while "Look for new versions automatically" is on. Only each tool's public npm entry is asked; nothing about the computer is sent. On a remote screen, the notice is about the computer running Starwright.
- **The usage report has a Tools section** with the same versions.

## 0.21.0 (2026-11-20)

Starwright keeps a track record of each agent and model, and uses it when it hands work out.

- **Every hand-off records the model that did the work, as the agent reports it.** For the local model, that's LM Studio's model. For Cline, it's the model Cline says it ran. For Codex, the model and reasoning effort come from Codex's own saved session, since its live events don't say. Each hand-off also records the Starwright version that ran it. Earlier hand-offs get their model filled in once, from the token log and Codex's sessions. Reviews record the models of the hand-offs whose work they checked.
- **An agent that keeps failing at a kind of task is tried later for it.** Three bad results in its last 5 hand-offs of that kind (failed, checks failed, or redone soon after), in the last 30 days, move it behind the next agent. It still gets the task when that agent can't do it. An agent you ask for by name is never moved. A hand-off you stopped, or one that failed because Starwright refused something, doesn't count.
- **A record is per agent and model, and starts again after a fix.** A new model starts with a clean record. Failures from before a fix that dealt with them don't count: Cline's from before 0.19.2, and the local model's from before 0.20.1.
- **You can see it.** The chat says when an agent was moved down and why. The result Claude gets says so too. The request's record notes it next to the faders, and the hand-off's record keeps the order the agents were offered it in. The usage report lists hand-offs by kind and model, and has a Track record section: who's moved down now, who's had some bad results lately, and how often the order changed and how those hand-offs went.

## 0.20.1 (2026-11-19)

The local model's hand-off shows what it's doing, and only slow reading hands its task over.

- **A fix to 0.20.0's slow-step check.** 0.20.0 timed whole steps, writing included. At 11 tokens a second, a step that wrote a medium-sized file took more than 90 seconds, so once the context was half full a working model was stopped, and its changes undone. Now only the time spent reading the context before it writes anything counts, and it takes two such slow steps in a row. The step after older output is trimmed doesn't count either, since it reads the whole conversation again once.
- **You can see whether it's still working.** Starwright now streams the local model's replies from LM Studio. A step that runs more than a few seconds gets a live line in the hand-off: "reading its context, about 40%", then "writing: 340 tokens, 11 tok/s". When the step ends, the line records what it took. The card's header shows the same line.
- **A model that stops part-way is noticed.** Nothing for two minutes in the middle of a reply ends the run, so the next agent gets the task. Before, it waited out the whole 15 minutes.
- LM Studio's own chat endpoint reports reading progress, but it doesn't accept the tools Starwright's local agent works through, so Starwright estimates the percentage from how fast earlier steps read. A new smoke test runs the local agent on the real LM Studio.

## 0.20.0 (2026-11-19)

Hand-offs waste less time, and quick requests after a break cost less. From a look at a week of use on another computer, where every one of the local model's failures was running out of time.

- **The local model only gets what fits.** Claude can now name the files a hand-off has to read. When they come to more than half of the local model's context, it's skipped and the next agent takes the task. This applies unless you asked for the local model by name, or there's no one else. The chat says why it was skipped. On the other computer, a 20-file task took the local model ten minutes before it gave up, and Cline then did it in 30 seconds.
- **It hands over when its steps get slow.** A step taking more than 90 seconds while its context is more than half full means it's wading through more than it can handle, so it stops and the next agent takes over. The first step doesn't count, since it may include loading the model. Slow steps with plenty of room left are just slow hardware, and carry on.
- **The next agent starts from a clean project.** When an agent fails after changing files and another one is next, its changes are undone first, scratch files included, so the next agent isn't building on a half-done change. The next agent is told what the failed one reported. If the last agent fails, its changes stay for Claude to look at, as before. On the other computer, a failed local-model run had left nine scratch scripts in a project.
- **Quick requests after a long break cost less.** After an hour or more with nothing sent, Claude's saved copy of the conversation has expired, so carrying on reads the whole conversation again at full price. That was 63k tokens to answer "how many VMs are on the server?". A quick request after a break now runs in a short fresh session, with the project's key facts and brief, and says so in the chat. The next bigger request goes back to the full conversation, and is told what the quick requests did.

## 0.19.3 (2026-11-19)

Two fixes from trying 0.19.2 on another computer.

- **The local model hands over sooner when a task doesn't fit.** Given 20 files, it read them all, had to drop the first 8 to make room, and read those 8 again until its time ran out. The read counts from 0.19.2 didn't stop it, since no file had been read more than twice. Now reading again something it had to drop counts too: it can get back up to 3 such files to make its change, and on the fourth it stops and another agent takes the task. Reading a file again after changing it still doesn't count.
- **A question passed on to Build shows once.** When a question went on as a build request, it showed twice in the chat after the chat was opened again.

## 0.19.2 (2026-11-19)

Fixes from a look at a week of use on another computer.

- **Secrets stay out of the chat.** Every agent has a project's secrets so its commands work, and a command can print one (`env`, a config dump, an error). The value is now shown as `[secret NAME]` in the chat, its saved history, the Deploy window and hand-off reports. The local model sees the label too, but only in what a command prints, so an edit never writes the label into a file.
- **The local model stops going round in circles.** With a small context it could drop files it had read, read them again, and keep doing that until its 15 minutes were up. Now it's warned on the third read of the same part of a file, and stopped on the fourth (or after 8 re-reads in all), so another agent gets the time. Reading a file again after changing it doesn't count. When older output is dropped, the note says which file it was.
- **A broken edit no longer ends a Cline run.** When the model's edit came through without a file path (a big write cut short), Starwright treated it as an edit outside the project and stopped Cline. Now the edit goes back to Cline, which can try again. An edit really outside the project still stops the run, and the log now says which file an edit was for.
- **Questions about live things get answered.** A question like "how many VMs are on the server?" went the cheap question way, which can't run commands, so it answered that it had no access. Now it goes on as a build request by itself (the chat says so), and the command gets run. In Ask mode, the answer says Build will do it.

## 0.19.1 (2026-11-18)

Starwright fits on an iPad (and in a narrow window). Before, the top bar and a project's buttons ran past the right edge, held either way round.

- **The top bar.** When everything doesn't fit on one line, the usage meters move to a row of small tiles under the tabs, as on a phone. This is measured rather than guessed from the screen size, because Safari on an iPad has none of Windows' fonts. That makes a monospace theme much wider there.
- **A project's buttons.** When they don't fit, Preview and Notes stay, and the rest (Secrets, Publish, Deploy, Schedules, Memory, History, Checkpoint, Go Nutz) go into the ⋯ list.
- **The chat.** The chat keeps at least 360px beside the preview, and its Build/Plan/Ask row wraps rather than pushing Compact into the divider.
- Full-width computer screens are unchanged.

## 0.19.0 (2026-11-18)

There's now a command line under the preview or notes.

- **Terminal** at the bottom of the preview opens a real command line in the project's folder (PowerShell on Windows). Click it again to fold it away. Drag its top bar to make it taller or shorter. Starwright remembers whether it's open and how tall it is.
- It keeps running while it's folded away or you're on another screen, and coming back shows what was there. Each project has its own. If it ends (say, after `exit`), "Start a new one" opens a fresh one. Closing Starwright ends it and anything it started.
- It works over Remote access too. A read-only connection can't open it or type into it, and doesn't get what it shows.

## 0.18.1 (2026-11-18)

In the Chat tab, each agent now answers as itself. Cline had replied "I'm Claude" right after Claude had said who it was.

- Each agent is told who it is and which model it runs (for example "You are Cline, running cline-pass/deepseek-v4-pro on the user's ClinePass plan"). It's also told that this chat is shared between four different AI agents and the user can switch between them.
- Earlier replies in the conversation now say who wrote them, either "you" or "another agent, not you". So an agent doesn't take on another's name, or repeat another's mistaken claim that the names are only labels.

## 0.18.0 (2026-11-18)

The Chat tab can talk to Cline and the local model too, alongside Claude and Codex.

- **Cline** answers on your ClinePass plan, with the Cline model chosen in Settings. **Local model** answers through LM Studio, free and on this computer.
- Each button shows only when that agent is set up: Cline when it's installed, the local model when LM Studio is running with a model.
- As before, switch whenever you like: whoever answers sees the whole conversation so far. Stop works for both, and their use is counted under Chat in Settings' usage.

## 0.17.0 (2026-11-18)

The chat and the preview (or Notes) can be resized and folded away.

- **Drag the divider** between them to make either side wider. Starwright remembers the width. Double-click the divider for the usual width again, or use the arrow keys when it's selected.
- **Fold a side away** with the small ‹ › buttons on the divider: ‹ hides the chat so the preview gets the whole width, › hides the preview so the chat does. The other button brings it back, and so does the Preview or Notes button. A folded-away preview keeps running, so it doesn't reload.
- Phones are unchanged: they still show one side at a time.

## 0.16.4 (2026-11-18)

Three fixes from a week of Lazarus's own usage records.

**The agents can't look into Starwright's own data.** A Codex hand-off looking for a password listed Starwright's secrets, deploy and memory folders. Now Codex, Cline and the local model are refused anything that reaches into Starwright's data (`%APPDATA%\vibeapp`, `~\.vibeapp`), in Go Nutz too, and told to use the project's secrets from their environment instead. For Codex this is a safety check Starwright gives each run, before every command, edit and tool call; nothing is written to your own Codex settings. A project that happens to be called VibeApp isn't affected.

**A failing Deploy isn't run over and over.** One request ran the same failing Deploy 9 times. Claude now gets one more try after fixing the cause; after two failures in a row Starwright won't run it again in that request, and Claude stops to tell you what failed and ask. Your next message starts over.

**Cline finishes big jobs instead of leaving them half done.**
- Every one of Cline's failures that week was its 10-minute limit running out on a large feature. Moderate and hard work now gets the full 15 minutes.
- When Cline or the local model runs out of time after changing files, it gets one more go to finish (Cline keeps its conversation), instead of leaving a half-built change for Claude.
- Hard work goes to Codex first when the faders are equal (it finished every hand-off it was given); moderate work is still shared by who was used least.

## 0.16.3 (2026-11-18)

**A tidier phone screen through Remote access.**
- The top bar's meters are small tiles: the name and the least left (like "Claude 73%") over its bars, so all of them fit on one line, Cline too. The equalizer shows as its bars, and the local model as its light (and "Local" when there's room); the details are in each one's tooltip, as before.
- A project's header is one line: ←, its name, and ⋯, which lists Secrets, Publish, Deploy, Schedules, Memory, History, Checkpoint and Go Nutz. Preview and Notes are in the Chat / Preview / Notes switch under it, as before, rather than twice.
- In a chat the footer links make way for the message box.
- Nothing changes on a computer screen.

## 0.16.2 (2026-11-17)

**Theme pictures work where Codex can't write files.** On some computers Codex drew the picture but wasn't allowed to save it into its folder, so the theme came out with colors only ("The read-only workspace blocked saving it"). Codex now only draws the picture, read-only, and Starwright takes it from the folder where Codex keeps every picture it makes (then removes Codex's copy).

## 0.16.1 (2026-11-17)

**A theme with a picture no longer fails with "Theme value for bg-image isn't allowed".** Claude sometimes pointed the theme's decorative background layer at the picture with url(), which a theme may never contain, so the whole theme was refused after the picture was already drawn. The picture takes that layer's place anyway, so Starwright now sets it itself; in a theme without a picture an unusable decoration is just left out. If any other value is refused, Claude is asked once more (told what was wrong) with the same picture, rather than drawing a new one.

## 0.16.0 (2026-11-17)

**Themes with a background picture.** In **Settings → Themes → Generate a theme**, tick **Draw a background picture with Codex**: Codex paints a detailed picture of what you describe (about a minute, from your Codex plan's usage), and Claude picks the theme's colors while looking at it, so the accent, panels and text match the picture.
- The picture fills the window behind everything, with the theme's own color laid lightly over it so text stays readable; panels are slightly see-through.
- The theme's card shows a small copy of its picture. Deleting the theme deletes the picture too.
- It works over Remote access as well.
- If Codex can't draw (signed out or out of usage), the theme is made with colors only and says why.
- A theme file still can't point at anything outside Starwright: the picture is kept beside it in the themes folder and shown by Starwright itself.

## 0.15.11 (2026-11-17)

**The local model is unloaded again when it isn't being used.** A model Starwright loads (0.15.10) doesn't get LM Studio's own idle timer, which only covers models LM Studio loads on demand, so it stayed in memory until ejected. Now Starwright unloads the copies it loaded itself once nothing has used them for **Settings → LM Studio → Unload it after (minutes unused)**: 60 to start with, 0 keeps it loaded. The next job loads it again.
- Never while a hand-off or background job is using it; the time counts from when the last one finished.
- Never a model you loaded yourself, including one you ejected and loaded again.
- Starwright keeps track across restarts. While Starwright is closed, nothing unloads it.

## 0.15.10 (2026-11-17)

**Starwright loads the local model itself, with enough room.** When the LM Studio model isn't loaded (after LM Studio restarts, or after it unloads an idle model), Starwright used to leave it to LM Studio to load it on the first request, with LM Studio's own default context, often only 4,096 tokens. Hand-offs then outgrew it, while Starwright thought the model had all 262,144 tokens it supports. Now:
- Before a hand-off or background job, a model that isn't loaded is loaded by Starwright with the context set in **Settings → LM Studio → Context to load the model with** (32,768 to start with; capped at what the model supports). The hand-off shows "Loading… / Loaded in N s".
- A model that's already loaded (by you, or earlier) is used as it is, and Starwright goes by the context it really has. A second copy is never loaded, and two jobs at once share one load.
- If LM Studio can't load it (not enough memory, say), the hand-off says so, and what to try, and the work goes to another agent.
- With an older LM Studio that can't be asked to load a model, Starwright plans for 8,192 tokens until the model is up, then for what it really has.

## 0.15.9 (2026-11-17)

**The local model doesn't get stuck on a command any more.** A command that started something in the background (a dev server, say) and then ended was waited on for ever, because what it started kept its output open: the hand-off sat on "run_command…" with nothing happening, past its time limit, until it was stopped by hand. Now:
- The local model carries on a moment after such a command ends, and is told the server is still running in the background.
- Whatever its commands left running is stopped when the hand-off ends.
- A command's time limit always ends it, and Stop ends it at once.
- No command can run past the end of the hand-off's own time.

## 0.15.8 (2026-11-17)

**Previews don't leave dev servers running any more.** Stopping a preview always stopped what it started, but only while Starwright was there to do it: after a crash, a forced close or an update restart, the dev servers kept running and held their ports, so the next preview failed with errors like "Port 5173 is already in use". Starwright now writes down each preview's processes while it runs, and stops whatever is still running from that list when it next opens, when a preview stops or restarts, and when a preview's server ends on its own. A process is only stopped if both its id and its start time match what was written down, so nothing else is touched, including a dev server you started yourself.
- A dev server already left running by an earlier version isn't on the list, so it has to be ended once by hand: stop the preview, find it with `Get-NetTCPConnection -LocalPort 5173 -State Listen` in PowerShell, and end that process.

## 0.15.7 (2026-11-17)

**A local model light in the top bar.** Next to the usage meters, a green or red light shows whether LM Studio's server is answering, with the model loaded under it ("Offline" when it isn't answering, "not loaded" when the chosen model isn't in memory). Hover for the address, every loaded model and its context size; click to check again. It's checked every 30 seconds, and only shows while the local model is in use (background jobs or coding hand-offs turned on in Settings → LM Studio).

## 0.15.6 (2026-11-17)

**A ClinePass usage meter.** With a Cline API key saved (Settings → Cline → ClinePass usage meter; make one at app.cline.bot → Settings → API Keys), the top bar shows ClinePass's 5-hour, weekly and monthly limits next to Claude and Codex, the same numbers as Cline's dashboard.
- The key is checked with Cline before it's kept, encrypted on this computer, and only ever sent to Cline. It can be removed in the same place, and it can't be set from a phone or browser (Remote access).
- **Starwright backs off Cline before it runs out.** With less than 15% of a ClinePass window left, Cline only gets hand-offs nobody else can take, background jobs skip it, Claude is told, and the route tag says how much is left.
- The usage report's "Plans now" line, and the `usage` tool for Claude Code, include ClinePass.
- Cline doesn't publish this as an API (it's what its own dashboard reads), so if it changes, the meter shows "—" and nothing else is affected.

**A preview on https no longer crashes Starwright.** Opening the preview of a project whose dev server runs on `https://localhost` (Vite with a certificate, say) from a phone or another computer (Remote access) brought up "A JavaScript error occurred in the main process" and left Starwright hung. The preview now passes through over https, live reload included, and Starwright's check that the preview has started works for https ones too. Anything else that goes wrong reaching a preview shows as an error on that page instead of stopping Starwright.

## 0.15.5 (2026-11-17)

**Go Nutz means no Allow/Deny prompts, for every agent.**
- Claude's own PowerShell commands could still ask in Go Nutz: while a plan was being made, or on the way into building an approved one. They don't any more. (Changing files while planning is still stopped, as before.)
- Cline and the local model don't ask in Go Nutz either, including a Cline that was already running before Go Nutz was turned on (it kept the rules it started with).
- Turning Go Nutz on answers a helper's prompt that's already waiting with Allow, so the hand-off carries on.

**Commands with a web address aren't "outside the project" any more.** The "s:/" of `https://localhost:8443/...` was read as a path on drive S:, so `curl` and `Invoke-WebRequest` calls to your own server asked every time. Web addresses are now skipped; `file://` ones still count as files.

## 0.15.4 (2026-11-17)

**Undo works again after a project's first `npm install`.** The copy Starwright saves before each message (what Undo goes back to, and what the Codex review compares against) failed in any project whose `.gitignore` lists `node_modules`, because git refused Starwright's own "leave node_modules out" rule for naming an ignored folder. From a project's first install on, messages had no Undo and no Codex review. Fixed; and if saving that copy ever fails again, the chat says Undo isn't available for that message, and why.

**Equal faders share the work.** With Codex, Cline and the local model on the same fader, every hand-off went to Codex (ties fell back to the old order). Now the agent that took fewer hand-offs this past week goes first, so 3/3/3 really splits it. A higher fader still always wins.

**The route tag names the agent that would take the work.** It said "Codex does most of the work" whatever the faders were; it now names who a hand-off would go to first ("Cline · does most of the work").

**Claude's fader at its lowest stops the step up to Opus.** With "step up to Opus for complex requests" on, big requests still moved to Opus even with Claude's fader at 1. In Manual with Claude at 1 (or Off), they stay on your chosen model.

**The usage report counts every agent's hand-offs per request.** Requests that handed work to Cline or the local model showed "0 hand-offs", since only Codex's were counted. The report now says "handed work off" rather than "used Codex".

## 0.15.3 (2026-11-16)

**A request still running shows as running when you come back to its chat.** Going to Settings, Extensions or another project and back showed the chat so far, but not that the request was still going: no "working" line and no Stop button, so it looked finished or stuck. The chat now asks whether the project is still busy when it opens, and carries on showing the request's steps as they come.

## 0.15.2 (2026-11-16)

**Cline and the local model get the same Allow/Deny prompt as Claude.** A command that might reach outside the project used to be refused outright for them, while Claude's would just ask you. Now it asks, saying which agent wants to run what, and the hand-off waits for your answer. Unanswered after 5 minutes, it's refused and the prompt goes away, so a hand-off nobody is watching doesn't hang. Destructive commands and pushing stay refused for them, as before; a one-off Cline run (when the hosted one can't be used) and a takeover still refuse, since there's no prompt to wait on.

**Commands with a sed expression aren't taken for paths any more.** `grep ... | sed 's/"//g'` was flagged as "working outside the project folder", because the `//g` looked like a path, and Cline kept retrying it. Expressions like `s/old/new/` are now read as text; files the command reads or writes outside the project still count.

## 0.15.1 (2026-11-16)

**Plans follow the equalizer.** Plan steps only knew "Claude" or "Codex", so a plan made under "Free first" still showed Codex everywhere and kept plain steps like scaffolding with Claude.
- **Steps are marked "Claude" or "Hand off" with how hard they are** (simple, moderate, hard), not with an agent: Starwright picks the agent when the step is built, from your faders. Each hand-off step shows who it would likely go to ("Hand off · simple → Local model"), and once built, who actually did it.
- **Planning is told your settings:** with the faders favouring the helpers (Free first, Save Claude), every self-contained step is marked for hand-off, scaffolding, boilerplate, tests and docs included, and simple pieces get their own steps so they can go to the free local model or Cline. Claude keeps design decisions, wiring the pieces together and the review.
- Plans written before this update, with "(Codex)" steps, are read as hand-offs.

**Backslashes in paths show as backslashes in every theme.** A theme with a Japanese font (Yu Gothic, Meiryo, MS Gothic...) drew them as ¥, so project paths read D:¥Vibe¥WebNotes. The backslash now always comes from Segoe UI, whatever the theme's font, and the theme generator is told not to pick those fonts.

## 0.15.0 (2026-11-16)

**The work equalizer** (step 3): the Claude/Codex slider in the top bar is replaced by a fader each for Claude, Codex, Cline and the local model, from Off to First choice. Click the equalizer button beside the usage meters to open it.
- **Manual:** the faders decide. A helper's fader sets where it comes in the order for each hand-off (higher first; equal faders keep the usual order: simple work to the local model, then Cline, then Codex; harder work to Codex first). Off means never, even when Claude asks for it by name. Claude's fader against the strongest helper sets how much Claude hands off. The roles still hold: the local model never gets hard work or moves ahead of the others above simple work, and a nearly used-up Codex plan still moves Codex to the back.
- **Claude can go to Off:** Codex then plans, builds and answers every request directly, as when Claude's plan is used up, without asking first, and nothing (the small background jobs included) uses your Claude plan. Codex can't be Off at the same time. When Claude comes back, it's told what Codex did meanwhile.
- **Presets:** Balanced, Save Claude, Free first and Best quality.
- **Meters beside the faders:** what each one actually built over the last 7 days. A route that isn't set up (not signed in, or hand-offs switched off in Settings) says so under its fader.
- **Auto** works as the slider's Auto did (leaning toward the plan with more left) until it learns from the quality records in a later update.
- **Your slider setting carries over:** a fixed slider position becomes the matching Manual faders; Auto stays Auto.

**Fix:** on a phone, a long plan step no longer runs off the edge of the screen.

## 0.14.1 (2026-11-15)

**Codex, Cline and the local model can use the project's secrets.** Only Claude had them: the other agents were started without them, so a hand-off (or a takeover when Claude is out) that needed an API key failed. Now each gets the same secrets Claude gets, as environment variables (Starwright's own keys still stay hidden from all of them), and its task lists their names, never their values, with how to read them. A Cline that keeps running between hand-offs starts afresh when the project's secrets change.

## 0.14.0 (2026-11-15)

**Starwright now decides who gets each hand-off** (step 2 of the work equalizer). Claude used to choose between Codex, Cline and the local model itself, and in practice almost always picked Codex: on one install, Cline and the local model got no coding work in 30 days although both were switched on.
- **One hand-off tool for Claude:** it describes the task, what kind it is (feature, bug fix, tests, refactor, boilerplate, docs) and how hard (simple, moderate, hard). Starwright picks the agent: simple work goes to the free local model first, then Cline, then Codex; moderate work to Codex first; hard work to Codex or Cline, never the local model. Tests, boilerplate and docs count as simple unless Claude says they're hard. A nearly used-up Codex plan moves Codex to the back; an agent you ask for by name goes first.
- **Passed on when one fails:** if an agent fails without changing anything, the next one gets the task (a cheaper agent with another behind it gets 10 minutes, not 15, so a stall doesn't hold things up). The chat card shows who got it, and Claude is told who did it and who passed it on.
- **Claude is asked to split bigger jobs**, handing the simple, well-specified parts off separately so they can go to the cheaper agents, even when nothing in the request suits Codex.

**Quality is now tracked as and after work is done**, for each agent and kind of task (shown on the meters and in the usage report):
- **Your reaction:** pressing Undo on a request, or saying the last result was wrong or broken ("that broke the login", "still not working"; Haiku spots it while labelling the message), counts against whoever built it.
- **Redone hand-offs:** Claude, or a later hand-off, changing the same files again in the same request.
- **Fixes that held:** after Codex's review and Claude's fixes, the automatic checks run again.
- **Why a request wasn't reviewed** (quick edit or plan, Codex built it, reviews off, Codex low, no changes...), to find out why reviews are rare. Work by Cline or the local model is now always reviewed like Claude's own.

## 0.13.0 (2026-11-15)

**Who did the work.** The first step toward a work equalizer (one fader each for Claude, Codex, Cline and the local model, in place of the Claude/Codex slider): before the faders, the meters.
- **Settings, "Where your usage goes", now opens with a meter per route:** each one's share of the building over the last week (Claude editing files itself, or a hand-off it carried out), with what else it did (requests it was in charge of, reviews, background jobs) and how its work went. Hover a row for the detail.
- **New records, for judging how good each route's work is:** whether each hand-off's automatic checks passed, and every Codex review with who built the change and how serious its findings were.
- **The usage report** (Settings, and Claude Code through the API) starts with the same breakdown, "Who did the work".

## 0.12.0 (2026-11-15)

**Secrets move to a new computer with a backup password.** Secrets and extension keys are locked to the Windows account that saved them, so until now a backup couldn't bring them to another computer.
- **Set a backup password** in Settings, Backups. Every backup (nightly, by hand or exported) then also carries the secrets and extension keys, locked with that password (AES-256 with a key made from it by scrypt). The password stays on this computer, locked with its Windows key, and never goes in a backup. Backups that carry them say "secrets included".
- **Restoring on another computer asks for it**, then locks the secrets again with the new computer's key, so they work as before. A wrong password stops the restore before anything changes. Without it (or with no password set), everything else restores and those projects simply ask for their secrets again, instead of showing "couldn't be unlocked".
- Only Starwright on the computer itself can set the backup password, not a Remote access device.
- Sign-ins to Claude, Codex and GitHub belong to those tools and are made again on the new computer; Remote access pairings stay with each computer.

**Get it from GitHub for every missing project.** Projects restored from a backup made before 0.11.1 have no saved GitHub address; "Get it from GitHub" now offers them too, with your repository list (the one with the project's name already picked), then downloads it and links it, keeping its memory and history.

Also: two backups made in the same second no longer collide.

## 0.11.1 (2026-11-14)

**Projects whose folder isn't on this computer** (after restoring a backup made on another computer, or after moving or deleting a folder):
- **Marked in the list** as "Not on this computer". Clicking one no longer opens a project that can't work; it explains, and offers:
- **Find it…:** pick where the folder is now. The project keeps its memory, chats, notes and to-dos (before, opening it from a different place started it afresh, with its memory left behind under the old one). A folder that is plainly a different GitHub project, or one already in the list, is refused.
- **Get it from GitHub:** for projects with a GitHub copy, download it and link it in one step. Starwright now notes each project's GitHub address while its folder is here, so this works after a restore.
- Requests and schedules for a project whose folder is missing stop with a clear message instead of failing partway.

## 0.11.0 (2026-11-14)

**VibeApp is now Starwright**, a better fit for what it has become: a control center where Claude, Codex, Cline and a local model work on your projects together.
- **The new name everywhere you see it:** the title, the footer, the window and taskbar, the installer and shortcuts, the tray, Windows and phone notifications, Settings, the phone and browser view, and what the agents are told.
- **Nothing moves.** Updating keeps your projects, memory, chats, settings, secrets, schedules, extensions and paired devices exactly where they were. Undo history in your projects, "Start with Windows", and Claude Code's connection to the app keep working. New backups go to Documents\Starwright Backups, unless your earlier ones are in Documents\VibeApp Backups, which stays in use.
- **New home:** https://github.com/mrg1nger/starwright. Updates come from there from now on; this version is also published in the old VibeApp repository so existing copies find it.

## 0.10.0 (2026-11-14)

**Coding hand-offs to the local model.** Claude can hand straightforward coding work to VibeApp's own coding agent running on the model in LM Studio: free, and nothing leaves the computer.
- **Turn it on** in Settings → LM Studio → "Claude can hand coding work to LM Studio" (off until you do). Claude is told it's there on requests where it might hand work off, and that it suits simple, well-specified jobs.
- **Controlled by VibeApp.** The model can only ask for six things: list, read, search, edit or write files, and run a command. VibeApp carries out each one itself, only inside the project: deleting folders, pushing and anything outside the project are refused, as for Cline.
- **Like the other hand-offs:** its steps show live in the chat ("Local model is working"); Claude gets back its report, the files changed with a diff, and the automatic checks; Codex reviews the change; and it's logged as LM Studio usage (free) in the usage report.
- **Built for a local model:** short instructions, edits that still apply when the model copies text with different line endings or spaces, older tool output trimmed when the conversation fills the model's context, and a stop when it repeats itself or runs out of steps. Thinking is off (the same score at about twice the speed).
- Tested: Qwen3.6 35B-A3B in LM Studio (RTX 4060, 8 GB) passed all five coding tasks of the hand-off eval twice (fixing a bug, adding a feature, a rename across files, a feature over three files, and a bug that isn't where the failing test points), about 24 s per task. A real Claude session handed it a task and got the change back in 21 s. Codex on LM Studio was tried first and doesn't work with this model.

## 0.9.0 (2026-11-13)

**LM Studio: VibeApp's background jobs on a model on your own computer.**
- **Settings → LM Studio.** Turn on "Background jobs on LM Studio" and saving memory, the memory tidy-up, the project brief, file summaries and chat summaries run on the model loaded in LM Studio: free, and the text never leaves the computer. Off until you turn it on.
- **First in line.** LM Studio is asked first, then Cline, then Haiku; if LM Studio is closed or can't do a job, the next one does it as before.
- **The panel finds the server** (http://localhost:1234 by default, or another address) and lists its models, loaded ones marked. Pick one or use whichever is loaded. "Test LM Studio" sends a one-word request and says how long it took. Warnings when the address is another computer or the model's context is too small.
- **Fast and checked.** The answer's format is enforced by LM Studio and checked again by VibeApp. Thinking is off except for the tidy-up (about ten times faster on Qwen3.6). Usage is logged as LM Studio, with its own section in the usage report.
- Tested: Qwen3.6 35B-A3B in LM Studio scored 8/8 on the memory-saving eval (the same as Haiku), about 21 s per job on an RTX 4060.

## 0.8.0 (2026-11-11)

VibeApp carries RedAstra Labs' branding (redastralabs.com):
- **"RedAstra Labs" with its star over the VibeApp title.** It opens redastralabs.com.
- **A footer on every screen:** the version, then links to redastralabs.com, the GitHub repository and the MIT licence, each with a small icon. On a phone it's one short line.
- **A RedAstra theme** in Settings, in the website's colours: near-black with RedAstra red. Your current theme stays as it is until you pick it.

## 0.7.0 (2026-11-11)

Third step of the memory work (Memory v3): **memory knows when it may be old.**
- **Facts are linked to the files they are about.** When the note-taker saves something after a request, it is linked to the files that request changed and the fact is about. A fact that names a file ("prices are in shop.js") is linked to it too.
- **"May be out of date."** Every request's changes are counted against the facts about those files. When a file has changed by about its own length since, or is deleted, Claude, Codex and Cline see the fact marked "may be out of date" (and why), and so does the Memory screen.
- **The tidy-up checks those first.** It reads the files as they are now and retires a fact they clearly contradict; one they don't contradict is kept and counts as up to date again. Tested on the background models: Kimi K3.1 Pro and MiniMax M3.1 Flash got all 24 cases right over three runs, Haiku all 8.
- **Facts nobody looks up are retired**: none looked up (searched, or attached to a request) for 60 days and 30 of the project's requests. Never key facts or your preferences for every project, and a project you leave alone for a while loses nothing. Retired facts stay under Show forgotten.
- **Which fact replaced which.** A corrected or merged fact says what replaced it, under Show forgotten.
- **On the Memory screen:** a "Useful lately" order (most recently looked up first); the files each fact is about; whether memory is searched by meaning on this computer; and approved plans, which open in full (from their fact, or the new Approved plans list).

## 0.6.0 (2026-11-10)

Second step of the memory work (Memory v3): **memory is searched by what you mean, not by matching words.**
- **"Put it online" finds the fact about deploying**, even though they share no word. A small language model (gte-small, 34 MB) reads every remembered fact and every file summary and compares meanings. It runs on your own computer, inside VibeApp; nothing is sent anywhere for it.
- **Claude, Codex and Cline all get it.** Their memory tools (`recall`, `where`) ask the running VibeApp, over a private channel on this computer that nothing on the network can reach. An exact name such as an error message is still found by its letters.
- **Fewer, better facts are attached to each request.** Before, any distinctive word in common was enough, so "ok do it" often came with unrelated facts. Now a fact or file is attached only when it is close in meaning.
- **Measured.** On the search test (120 questions with known answers): the right fact or file among the first five 93% of the time, against 70% before; 80% against 0% when the question shares no word with its answer. On 50 real requests from two real projects, judged without knowing which search found what: a directly useful fact among the first five for 44 requests instead of 38; three quarters of the attached facts useful instead of under half; and of 18 messages like "ok do it", 3 got a fact attached instead of 12.
- **The first start after updating** takes a moment in the background to read through everything already remembered (about a hundredth of a second per fact or file). Until that is done, and on a computer where the model can't run, memory is searched by keyword as before.
- The installer is 31 MB bigger (245 MB instead of 214 MB): the model and the program that runs it.
- For developers: the model is fetched by `npm install` (it isn't in the repository), comparing is done by the sqlite-vec add-on, and `npm run package` now checks that only the built app went into the installer.

## 0.5.5 (2026-11-10)

First step of the memory work planned in the roadmap (Memory v3):
- **Approved plans are kept whole.** A plan you approve is saved in full, and Claude, Codex and Cline can read it back (the new `plans` memory tool). Before, memory kept only the steps squeezed onto one line and cut at 950 characters. The Memory screen now shows one line per plan, such as "Approved 2026-11-10: Security review of FNotes (plan #3…)". Plans saved before are moved over once, with what was kept of them.
- **The memory test was wrong about "every project" rules, not the note-taker.** The test let a rule saved by one model count as already known to the next, so every model after the first looked as if it missed the rule. Fixed, with a harder case added. Every model ClinePass runs gets 6 of 6; Kimi K3.1 Pro and MiniMax M3.1 Flash 18 of 18 over three runs. The note-taker's instructions are unchanged, and the scores in Settings → Cline are corrected.

## 0.5.4 (2026-11-10)

- **Approved plans are remembered with all their letters.** A plan approved without numbered steps (a look over the project, a review) was saved to memory with every "s" taken out ("Thi reque t wa ju t…"), since plan mode first shipped. Those saved plans can't be repaired, so VibeApp forgets them once on start; they stay under Show forgotten.

## 0.5.3 (2026-11-10)

- **Publish remembers the last GitHub backup after a restart.** The time was only kept in memory, so after an update (which restarts VibeApp) Publish said nothing about the last backup until the next one. Backups themselves were never affected.
- **A Cline model typed into Settings can't undo a newer choice.** The text box (used only when Cline's model list can't be read) kept the value it opened with and saved it back when clicked out of, over a change made from another window, a phone or the API. Seen on 0.5.0's box, which put a background-job model back.

## 0.5.2 (2026-11-10)

- **"Default" means the same Cline model everywhere.** With no model chosen, hand-offs ran on ClinePass's default (Kimi K3.1 Pro) but background jobs and Test Cline on whatever the computer's own Cline setup defaulted to (MiniMax on one machine). They now all use ClinePass's default, so "Same as hand-offs" is true.

## 0.5.1 (2026-11-10)

- **Settings → Cline has real model menus.** They list the ClinePass models Cline offers right now (read from Cline, with their proper names), each with VibeApp's own test results, and say which model "ClinePass's default" means. A model ClinePass refuses or no longer offers is marked. The old suggestions were out of date, and one of them (Qwen3.7 Plus) is refused by ClinePass.
- **Every ClinePass model tested** on hand-off coding (three tasks checked by the project's own tests) and on saving memory. All 10 models ClinePass runs did the coding tasks; five it lists are refused (Qwen3.7 Plus and Max, MiniMax M3, MiMo V2.6 Flash and Pro). **Kimi K3.1 Pro** (ClinePass's default) is recommended for both: 3/3 at ~19 s per task, and 14/15 memory cases at under 4 s.
- Fixed: VibeApp's automatic `npm test` check after a hand-off could report a pass for failing tests when VibeApp itself ran under a test runner (found by the new coding test, which had the same flaw).

## 0.5.0 (2026-11-10)

Cline hand-offs run on a Cline that stays running, the way editors such as Zed and JetBrains host it (`cline --acp`):
- **No start-up wait.** A one-off Cline took 4–12 s just to start; the hosted one starts in about a second, once. A second hand-off in the same request starts at once (1.3 s for a short one in testing) and remembers the first.
- **Every step is checked twice.** VibeApp's safety hook still runs first (and tells Cline why something was refused), and now Cline also asks VibeApp's permission for each step, which VibeApp answers with the same rules.
- **Always on ClinePass.** Left to itself, a hosted Cline starts on Cline's pay-as-you-go billing; VibeApp pins ClinePass and checks the model before sending anything.
- Token usage still shows in the usage report (read from Cline's own session record).
- If the hosted Cline can't start, the hand-off runs the old way. Background jobs and reviews still use one-off runs.
- Hand-offs with no model chosen now use ClinePass's default for hosted sessions (Kimi K3.1 Pro); pick one under Settings → Cline.

## 0.4.3 (2026-11-10)

- **Fewer background jobs fall back to Claude.** Cline's newer default model sometimes left out an empty list in its answer, and VibeApp threw the whole answer away and asked Haiku instead (half the memory saves on one computer). A left-out list now counts as empty.
- Tested nine ClinePass models on saving memory: **MiniMax M3.1 Flash** got all 15 cases right and was the fastest, so it's the one to choose under Settings → Cline for background jobs. Three models in ClinePass's list (Qwen3.7 Plus, Qwen3.7 Max, MiMo V2.6 Flash) are currently refused.

## 0.4.2 (2026-11-10)

- **Plan mode really changes nothing now.** It used to rely on Claude following its instructions: Claude Code's own plan mode lets commands run, and VibeApp approved its own tools (Deploy, hand-offs to Codex and Cline) in every mode. Found on a real install, where a "done" sent while the switch was still on Plan deployed, migrated a production database over ssh and handed work to Codex. Now VibeApp checks every step while planning, Go Nutz or not: reading, searching, read-only commands (`git status`, `ls`…), memory, notes, to-dos and drafts are fine; edits, other commands (ssh included), Deploy, hand-offs and installs are turned away.
- **One prompt to leave Plan mode.** When your message needs something done now, Claude asks once, saying what and why: **Switch to Build and allow** (the rest of the request is a normal Build, and the switch moves to Build) or **Keep planning** (it carries on planning and doesn't ask again in that request).

## 0.4.1 (2026-11-10)

- **After an update, VibeApp says so once:** "VibeApp was updated to 0.4.2 (from 0.4.1)", with a What's new link. It starts with the update after this one, since versions before 0.4.1 didn't record which version ran last.

## 0.4.0 (2026-11-10)

VibeApp updates itself from GitHub Releases:
- **A banner when there's a new version,** across the top of every screen. It has a **What's new** link to the release page, **Update and restart**, **Skip this version** (a newer one still shows) and **Not now**.
- **Update and restart** downloads the new installer and checks it against the release's SHA-512. VibeApp then closes, installs it quietly and opens again. If a project is still working, it asks first.
- **Settings → Updates:** the running version, **Check for updates**, a link to all releases, **Look for new versions automatically** (on; at start and every 6 hours), and **Remind me again** for a skipped version.
- Remote browsers see the banner too, but installing happens on the computer.
- For whoever makes releases: `npm run release` publishes the packaged version with the files the updater needs, and the changelog section as the notes.

## 0.3.1 (2026-11-09)

Security check before the code goes public:
- **Links can only open web pages or email.** The window used to hand any kind of link (file:, ms-…: and other program launchers) to Windows, and nothing stopped it leaving VibeApp's own screens.
- **Pairing codes can't be guessed from many addresses.** After 20 wrong codes from anywhere in 10 minutes, pairing pauses for everyone and the code changes.
- **Remote access "This computer" mode only answers to localhost**, so a website can't reach it by pointing its own name at this computer (DNS rebinding).
- Updated dependencies with known security problems (zod and others); `npm audit` finds none in what the app ships.
- The node-pty patch holds only its one real change, no build files.

## 0.3.0 (2026-11-09)

Cline (on the ClinePass plan) joins Claude and Codex:
- **Background jobs on Cline.** Saving memory, the tidy-up, the project brief, file summaries and chat summaries no longer use Claude's plan. Haiku steps in if Cline can't do one.
- **Claude can hand straightforward work to Cline** (`run_cline_subtask`). Codex reviews what Cline changed.
- **Cline takes a request when Claude and Codex are both out.**
- **Safety:** every Cline tool call goes through VibeApp's check. Cline works only inside the project, destructive commands are swapped for a "blocked" message, and the account connectors (Gmail, Drive) are switched off and refused.
- **Settings → Cline (ClinePass):** on/off for each use, the models, and Test Cline.
- **The usage report counts Cline separately.** New evaluations: `npm run eval -- helpers` and `VIBEAPP_EVAL_BUILDER=cline`.

## 0.2.0 (2026-11-09)

The first numbered step. Everything built up to here, including:
- Codex-led really hands off the work: Codex builds and tests, Claude plans and judges the report.
- Claude deploys with the saved Deploy (run_deploy), and Claude Code can too through the connector.
- Usage evaluations: every request recorded, Settings → Detailed report, `npm run usage`, `npm run eval`.
- Memory lives in the open project (🧠 Memory next to History).
- GitHub backup and sync, Schedules, Remote access, Deploy.

## 0.1.0

Everything before version numbers were stepped.
