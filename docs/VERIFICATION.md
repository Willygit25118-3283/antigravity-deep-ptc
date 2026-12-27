# Verification

Updated 2026-12-15. Status: version 0.3.0 delivers conversation cards, task cards and project cards, all covered by
local automated tests (33/33). The live Antigravity App run covered the question-card flow (v0.1.0); task-card and
project-card live runs are deferred while the user's Antigravity quota is exhausted (task constraint C4).

## Environment

- Windows, user `<user>`, workspace `<workspace>/antigravity-deep-ptc`.
- Antigravity App 2.40.0 at `%LOCALAPPDATA%/Programs/antigravity/Antigravity.exe` (successor of the Agent Manager). No separate Antigravity IDE/Editor app was installed. Antigravity CLI `agy` 1.5.18.
- Node.js 26.13.0, npm 11.20.0, Chrome 158.0.8127.108, Edge available. Antigravity's embedded Chromium reported version 152.0.7977.167.
- References: installed DSH Deep PTC 2.9.1 (`~/.dsh/profiles/desktop/node_modules/dsh-deep-ptc-mode`); official Antigravity docs; built-in `mcp-app-development` skill.

## Results (v0.3.0, 2026-12-15)

| Check | Result | Evidence |
|---|---|---|
| Build | **PASS** | `node scripts/build.mjs` -> `built server (973209 bytes) and card UI (627274 chars); synced .agents/plugins/deep-ptc`. |
| Plugin validation | **PASS** | `agy plugin validate ./plugin --strict` -> `Validating deep-ptc (plugin\\plugin.json)`, `skills 3 · agents 0 · rules 1 · hooks 0 · mcpServers 1 · sidecars 0`, `✔ Validation passed`. |
| Unit tests | **PASS 6/6** | `test/cards.test.mjs`: question normalisation; answer validation; card limits and action rules; interactive values and templates; receipt formats; pause effects. |
| Card MCP tests | **PASS 6/6** | `test/server.test.mjs` via in-process `Client` + `InMemoryTransport`: tools/resources metadata and app-only visibility; `ask_user` waiting + receipt; validation/custom answers/revisions; `ui_card` blocks/actions/remove; plain-text fallback; persistence across server restarts. |
| Task MCP tests | **PASS 6/6** | `test/tasks.test.mjs`: tool metadata; file/propose/confirm/progress/complete; keep/adjust/revise/reject/apply/pause/resume/drop; cancel and fresh tasks; task questions; `tasks.json` persistence. |
| Project MCP tests | **PASS 5/5** | `test/projects.test.mjs`: tool metadata; read/setup/write records (features, requirements with statuses, tasks) and append/no-op writes; propose + approve a new setting card (file untouched before approval; receipt `kind: project-proposal`, `event: approved`); change proposal rows + revise note + supersede + reject + stale-file conflict + re-propose; `projects.json` persistence across restarts. |
| Browser UI tests | **PASS 10/10** | `test/ui.test.mjs` in real Chrome 158 through the official MCP Apps `AppBridge` with an isolated-origin iframe; exit 0. Includes project proposal rendering, Approve producing the `[Card answer: project-proposal-1 «Stack»]` message and writing `PROJECT-CARDS.md`, plus Request changes with a note and polling an outside approval. |
| Unified run | **PASS 33/33** | `DP_CHROME_CDP=http://127.0.0.1:9228 node scripts/test.mjs` (with `TMP`/`TEMP` set to the workspace `test/tmp`) -> 33 tests pass, exit 0. |
| Plugin install | **PASS via fallback** | `scripts/install-local.ps1` copied `plugin/` to `%USERPROFILE%/.gemini/config/plugins/deep-ptc`; `agy plugin list` shows `deep-ptc (enabled, 0.3.0)` with `Components: 3 skills, 1 rule, 1 MCP server`; `config.json` already has `"deep-ptc": { "enabled": true }`. `agy plugin install ./plugin` itself failed here at the staging rename with `Access is denied`. |
| Live Antigravity App | **Question-card flow PASS (v0.1.0 run)**; task, display-card and project live runs deferred | See the live section below. Task cards (v0.2.0) and project cards (v0.3.0) are covered by local MCP and browser UI tests only. |

### Browser test notes

- Chrome cannot start inside the ordinary workspace sandbox here because Chromium's Mojo named pipes are blocked, and Playwright's artifact `mkdtemp` can fail with `EPERM` when the default temp path is sandboxed. The working invocation starts headless Chrome via `scripts/start-test-chrome.ps1` in an approved full-access step (or the held `scripts/start-verification-env.ps1` job), points the tests at it with `DP_CHROME_CDP=http://127.0.0.1:9228`, and sets `TMP`/`TEMP` to the writable workspace `test/tmp` before running Node. The test browser is stopped at the end of the same step.
- `test/ui.test.mjs` opens a local HTTP page, loads `plugin/ui/card.html` into an iframe without same-origin permission, relays the official `AppBridge` over Playwright, and closes its test pages. In external-browser mode it leaves the externally managed browser running and exits after the test lines.
- `test/projects.test.mjs` and the new UI tests use temporary workspace folders under `test/tmp` and pass the `workspace` argument explicitly, matching how the rule tells the agent to call `project_cards`.

## Live Antigravity verification

1. **Installed the plugin** with the manual fallback (`scripts/install-local.ps1`) because `agy plugin install` could not rename its staging directory on this machine. `agy plugin list` confirmed `deep-ptc` with the skill, rule and MCP server; it now shows the updated `0.3.0` files (3 skills, 1 rule, 1 MCP server). The installed MCP server must be restarted from **Customizations > Installed > Deep PTC > MCP** to pick up the new build if it was already running.
2. **Launched Antigravity with CDP.** The agent shell exports `ELECTRON_RUN_AS_NODE=1`; with it set, `Antigravity.exe --remote-debugging-port=9333` ran as Node and failed with `bad option: --remote-debugging-port=9333`. Unsetting it in the holder script let Electron start normally; `http://127.0.0.1:9333` reported Chrome 152.0.7977.167 and the main App page was reachable with Playwright.
3. **Created a test conversation** through the official `agentapi new-conversation`: id `ee006f27-7cae-45f1-bd97-54aad842838a`, title `Deep PTC cards verification`. The agent was asked to call the plugin's `ask_user` tool with one single-choice question.
4. **Antigravity tool permission.** The App showed its prompt `Allow using this MCP tool? deep-ptc_cards/ask_user`. After it was allowed, the call reached the plugin. The model's first arguments put `recommended` inside an option object; the plugin's JSON Schema rejected them with `Input validation error: Invalid arguments for tool ask_user: data/questions/0/options/0 must NOT have additional properties`. After transient model API errors (503 no capacity and network resets), the agent retried with valid arguments and the tool result was recorded: `[Deep PTC] Question card question-1 (rev 1) is now shown inline to the user. The conversation waits for them...`.
5. **Live card inspection** (read-only CDP + Playwright, user consented): the inline iframe was present and its DOM showed title `Pick a color`, subtitle `Deep PTC live verification`, chip `Waiting for you`, radio options Red (preselected) and Blue, and the button `Send answer`.
6. **Answer flow.** The user answered on the card: Red. The card sent the receipt into the conversation as a user message:

   ```text
   [Card answer: question-1 «Pick a color»]
   [Deep PTC result] {"v":1,"kind":"question","id":"question-1","rev":1,"via":"card","event":"answered","answers":{"color":"red"}}
   color = red «Red»    # Which color?
   ```

   The agent then replied: `Received your card answer for question-1 («Pick a color»): red («Red»).` Transcript steps 13 (USER_INPUT containing the receipt) and 14 (model acknowledgment) confirm that the answer reached the agent with the card id and answer value. The conversation returned to Idle.
7. **Display-card live check was not completed.** A display-card test conversation loaded the `ui_card` definition, but the follow-up sent with `agentapi send-message` arrived as a SYSTEM_MESSAGE and did not start a model turn; no live `ui_card` call was made. Display-card rendering, non-blocking behavior, reply-button receipts, revisions and polling are covered by the browser UI tests with the official AppBridge. The live run covered a single-choice question; multi-choice and text inputs are covered by the browser tests.
8. **Task and project cards were not exercised live.** After the live question-card run the user reported that their free Antigravity quota was exhausted (task constraint C4). Task cards (v0.2.0) and project cards (v0.3.0) were therefore verified with local MCP and browser tests only. The updated plugin files are installed, but no live App conversation has yet called `task` or `project_cards`, clicked their approval/decision cards, or confirmed that the agent supplies the `workspace` argument for `PROJECT-CARDS.md`.

### Live observations and open items

- **Card refresh after remount:** after reopening the conversation, the answered card's iframe still showed its initial open view (Waiting for you + Send answer) while the receipt and the agent's acknowledgment were correct. Polling an external answer passes in the browser harness. Follow-up: check whether Antigravity remounts historical MCP App views without a live app-only tool bridge, and consider gating the Send answer/buttons on `app.getHostCapabilities().serverTools`.
- **Card data file:** no `cards.json` was found under `~/.gemini/antigravity/plugin_data/deep-ptc` or elsewhere searched after the live v0.1.0 card calls. Version 0.2.0 added a fallback data directory (`~/.gemini/antigravity/plugin_data/deep-ptc`) when `${PLUGIN_DATA}` is unexpanded; persistence passes in the integration tests with a writable `--data-dir`, but the host's expansion and the live App persistence path for `cards.json`, `tasks.json` and `projects.json` remain unconfirmed.
- **MCP permission prompt:** Antigravity asks for permission the first time an agent uses a plugin's MCP tool in a conversation (observed).
- **Model/API instability:** transient `503 No capacity available for model gemini-4-hydrogen-tiered-high` and DNS/TLS errors occurred; these are unrelated to the plugin.
- **Prompt delivery quirk:** `agentapi new-conversation` truncated prompts containing newlines or embedded double quotes; the working live prompt was single-line and quote-free. This is a verification tooling detail, not a plugin issue.
- **First-call schema mismatch:** the model put `recommended` at the option level instead of the question level; the strict DSH schema rejected it and the agent recovered on retry. Accepting that shorthand is a possible future robustness improvement.
- **Project cards live open items:** use `project_cards action=read workspace=<project folder>` in the App, approve a setting proposal by clicking its card and confirm `PROJECT-CARDS.md` is written, test revise/reject and the stale-file refusal, and confirm the agent uses the workspace argument from Antigravity's current-project context.
- **Task cards live open items:** post a task proposal, confirm/revise/adjust by card, record progress, complete with verdicts, and archive the task with `project_cards action=write card=tasks mode=append`.

### Quota note and cleanup

- After the live verification, the user reported that their free Antigravity quota was exhausted. Further live Antigravity agent verification is paused by task constraint C4; the local automated tests do not use Antigravity quota and remain available (33/33 passed).
- The temporary debug Antigravity instance (CDP 9333) and headless test Chrome (9228) were closed at the end of verification. Reopen Antigravity normally to use the installed plugin; the test conversations listed below remain in the App.

### Test conversations left in the App

- `ee006f27-7cae-45f1-bd97-54aad842838a` — Deep PTC cards verification (question card, answered).
- `f94f8b9c-f736-42f1-8372-b0ef47bafa1e` — Deep PTC cards verification 2 (pro tier; did not post a card).
- `c2395c9f-043e-49c6-a0b2-51062c971253` — Deep PTC display card verification (posted an `ask_user` card asking for missing arguments; waiting).
- `bc3b8ed4-7fc5-4eb8-98c3-85bbf4315566` — Deep PTC display card verification 2 (read the `ui_card` skill/schema; no tool call).

These are clearly titled test artifacts and can be deleted.

## Surface limits confirmed

- MCP Apps (`ui://` iframe cards) render only in the Antigravity App (v2.34.0+). The CLI, Antigravity IDE and other MCP clients get the plain-text fallbacks implemented here (verified by the `non-UI hosts receive plain-text fallbacks` test). Project setting proposals are not applied on non-UI hosts; the plugin returns plain text and leaves the proposal pending.
- The installed App is the successor of the Agent Manager surface. No separate Editor/IDE product was installed on this machine; MCP Apps are an App-only feature per the docs, so the Editor surface is covered by documentation and the plain-text fallback rather than an interactive-card run.

## Key commands

```powershell
node scripts/build.mjs
agy plugin validate ./plugin --strict
node test/cards.test.mjs; node test/server.test.mjs; node test/tasks.test.mjs; node test/projects.test.mjs
node scripts/test.mjs                 # includes the browser tests; needs Chrome via DP_CHROME_CDP
powershell -ExecutionPolicy Bypass -File scripts/install-local.ps1
powershell -ExecutionPolicy Bypass -File scripts/start-test-chrome.ps1
$env:TMP = "$PWD\test\tmp"; $env:TEMP = $env:TMP
$env:DP_CHROME_CDP = 'http://127.0.0.1:9228'; node test/ui.test.mjs
```

Note: `npm` writes its cache outside the workspace by default; set `npm_config_cache` inside the workspace if the global cache is blocked. The browser tests need the workspace temp directory as shown because the sandbox blocks Chromium's pipes and the default Playwright temp path.
