# Tests

```
npm test                    # unit tests: fast, offline, no plan usage
npm run smoke               # smoke tests against the real Claude Code and Codex CLIs
npm run smoke -- takeover   # only smoke files whose name contains "takeover"
npm run e2e                 # the real app, end to end (builds it, opens it, clicks through it)
npm run e2e:remote          # Remote access: the API, a real browser, the MCP server, HTTPS mode
npm run e2e:mobile          # every screen on a phone-sized browser: fits the width, controls big enough to tap
npm run eval -- teamwork    # teamwork evaluation: real tasks, measuring who did what and what it cost
npm run eval -- helpers     # background-job evaluation: saving memory on Haiku, the local model and the API model, scored
npm run eval -- search      # memory search evaluation: 120 questions with known answers (offline, no plan usage)
npm run usage               # a running VibeApp's usage report (add --api <file> for another computer, --json for raw rows)
```
Add `-- --packaged` to either e2e command to test the installed-style build in release/win-unpacked (run `npm run package` first).

- **unit/** checks VibeApp's own logic: question detection, routing and the balance slider, the diff digest, memory rules (the number check, de-duplication, conventions), memory search by meaning (with a stand-in for the language model; the real one is switched off in unit tests), memory that knows when it may be old (facts linked to files, changes counted, the tidy-up check and retiring unused facts, with a stand-in for the background model), the Chat tab history, extensions and keys.
- **smoke/** drives the real CLIs the way the app does: a Claude session, compaction (and Stop during it), helper agents, Claude handing work to Codex, takeovers, Ask mode, the Chat tab's Claude/Codex switch, procedures and the project brief, extensions for both agents, and the usage meters. Both CLIs must be installed and logged in. A full run takes about 10-15 minutes and uses a little of both plans (Claude runs on Haiku).

- **e2e/** opens the built app with its own data folder and a fresh test project (your real projects, memory and settings are never touched) and drives the screens through the Chrome DevTools protocol: opening a project, Claude editing a file and Codex reviewing it, Undo, Ask mode, a plain question answered the cheap way, compaction, Stop, the Chat tab with both agents, Settings, Extensions and Memory. Screenshots of every step go to test-results/e2e/. About 3 minutes.

- **eval/** is the teamwork evaluation: three small tasks on a fixed test game (a feature, a bug fix, and an approved plan ending in the saved Deploy), built for real the way the app does it (routing note, slider, plan note, run_deploy). Each request is measured like the app's usage report measures real ones (Claude's steps by kind, Claude and Codex tokens, hand-offs, minutes) and the result is checked (the new code works, the tests pass, the Deploy put it live). Results are saved to test-results/eval/ and printed next to the previous run of the same setup, so a change to the instructions or routing shows up as a percentage. Codex-led on Sonnet by default; `VIBEAPP_EVAL_BALANCE=claude` for Claude-led, `VIBEAPP_EVAL_MODEL=haiku` to spend less, `VIBEAPP_EVAL_ONLY=bugfix` for one task, `VIBEAPP_EVAL_BUILDER=api` to have the API model build instead of Codex. About 10-20 minutes; uses real plan usage. The background-job evaluation (`helpers`) runs eight cases: six for saving memory (a project rule, a one-off instruction, a rule for every project said plainly and less plainly, a key that must not be saved, an outdated fact), one for linking a saved fact to the right changed file, and one for the tidy-up's check of facts whose files changed (retire what the files now contradict, keep what they don't) on Haiku, the local model and the API model (`api:<model>`) in `VIBEAPP_EVAL_HELPERS`, and prints how many each got right, the time and the tokens. The memory search evaluation (`search`) loads a made-up project's facts and code map (`searchCases.ts`) and asks 120 questions whose answers are known, half worded as a person would and half as an agent would; it prints how often the right fact or file is in the first five, and what the pre-fetch attaches (also to messages that should get nothing). It scores the app's own search (by meaning, with the language model in `resources/models/`) next to the keyword search it replaced, shows what other bars for the pre-fetch would attach, and fails if the app's search drops below what it scored when it was built. It needs no network and takes seconds.

The API model's steps in the app test (a hand-off, its Allow/Deny prompt, API leads, the Chat tab) need a real AI service: `VIBEAPP_API_KEY` (and `VIBEAPP_API_PROVIDER`, default openrouter, and `VIBEAPP_API_MODEL`). They spend a little; without the key they're skipped. The API model's Settings step and its unit tests use a stand-in service on this computer and cost nothing.

Run the smoke tests after updating Claude Code, Codex or the Agent SDK: VibeApp depends on some of their less-documented behaviour (the usage call, `/compact`, Codex's CLI flags), and these tests are how a change there shows up.

Tests run under plain Node: `scripts/test.mjs` bundles each file with esbuild, swaps Electron for `support/electron-stub.cjs` (app data goes to a temp folder) and runs it with Node's test runner. Smoke tests need the app built once (`npm run build`); the runner does that if needed.
