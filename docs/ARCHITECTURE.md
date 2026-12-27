# Deep PTC for Antigravity — architecture and feasibility

Date: 2026-12-14. Scope source: the confirmed task card (v1) for porting `dsh-deep-ptc-mode`
(DeepSeek Harness) into Google Antigravity. Current status: **v0.3.0 — conversation, task and project cards implemented**. Cards are verified by local automated tests and a live Antigravity App question-card run; task and project cards are covered by local automated tests, with their live App runs deferred while the Antigravity quota is exhausted. The remaining phases below are staged.

## 1. Scope and result

- Confirmed target: a **full Deep PTC-equivalent** inside Google Antigravity, built as far as
  Antigravity's extension points allow.
- First working version: **question and display cards** (`ask_user`, `ui_card`). Version 0.2.0 adds **task cards** (`task` tool with ask/file/propose/keep/adjust/progress/read/complete/pause/resume actions, task views in the card UI and the `deep-ptc-task-cards` skill). Version 0.3.0 adds **project cards** (`project_cards` tool, `project_decision`/`get_project` app-only helpers, project views in the card UI, the `deep-ptc-project-cards` skill and the `PROJECT-CARDS.md` workspace file).
- Target surfaces chosen by the user: **Agent Manager and Editor**. The installed product here is the
  Antigravity App 2.40.0, the successor of the Agent Manager; no separate Antigravity IDE/Editor app was
  found in the local install. MCP Apps (the only public way to draw custom interactive UI in an
  Antigravity conversation) are an **Antigravity App** feature (v2.34.0+); the CLI, Antigravity IDE and
  other MCP clients run the same tools without the iframe and receive plain text. That is a documented
  surface limitation, not an implementation gap in the plugin.
- Reference used: the installed DSH Deep PTC 2.9.1 under the DSH desktop profile plus the official
  Antigravity docs and the App's built-in `mcp-app-development` skill.
- Result: a local Antigravity plugin `deep-ptc` with an MCP server, an MCP App card UI, a skill, an
  always-on rule, durable card state and plain-text fallbacks. Facts and evidence: see
  [VERIFICATION.md](VERIFICATION.md).

## 2. What Antigravity exposes (findings)

Installed and relevant: Antigravity App 2.40.0 (standalone desktop app), Antigravity CLI `agy` 1.5.18,
Node.js 26.13.0, Chrome and Edge. No separate Antigravity IDE/Editor install was found.

| Antigravity facility | What it gives a port | Source |
|---|---|---|
| Plugins (`plugin.json`, `skills/`, `rules/`, `agents/`, `hooks.json`, `mcp_config.json`, sidecars) | One installable bundle, locally discovered from `.agents/plugins/` or `~/.gemini/config/plugins/`, validated with `agy plugin validate` and installed with `agy plugin install` | antigravity.google/docs/plugins, /docs/build-plugins |
| **MCP Apps** (`ui://` HTML + tool `_meta.ui.resourceUri`, `@modelcontextprotocol/ext-apps`) | Interactive HTML rendered inline in chat, in a side panel, full page, or as a custom file viewer; host CSS variables; `app.callServerTool`, `app.sendMessage`, `app.updateModelContext`; default-deny CSP that allows inline scripts/styles; 800 px inline auto-resize | /docs/mcp-apps and the built-in `mcp-app-development` skill |
| MCP servers (`mcp_config.json`, `agy mcp`, `.agents/mcp_config.json`) | stdio and Streamable HTTP tools; plugin servers are namespaced `<plugin>_<server>`; tool visibility `[app]` hides helpers from the model while the UI can call them | /docs/mcp, built-in skill |
| Skills (`SKILL.md`, `/name`, automatic loading) and rules (`rules/*.md`, `AGENTS.md`, triggers) | Port Deep PTC guidance and always-on workflow rules | /docs/skills, /docs/rules |
| Custom agents and subagents (`agents/<name>.md`, `mainAgent`, `subagent`, tool allowlists) | Native subagent delegation, background work, custom primary agents | /docs/subagents, /docs/build-plugins |
| Hooks (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`, ...) | Could gate or react to tool calls/lifecycle | /docs/hooks |
| Sidecars (background processes with `sidecar.json`, plugin sidecars) | Host-managed background helpers and schedules | /docs/sidecars |
| Native agent features: `/plan` + Implementation Plan artifact with **Proceed**, `/goal`, `/grill-me`, `/learn`, `/swarm`, `/teamwork`, `/run-workflow`, Automations | Functional counterparts for parts of Deep PTC, but not programmable through the plugin API | /docs/overview, /docs/features, command docs |
| `agentapi` (language-server CLI: `new-conversation`, `send-message`, `get-conversation-metadata`) | Programmatic conversation creation/delivery into the running App (used for verification) | /docs/sidecars; `~/.gemini/antigravity/bin/agentapi.bat` |

There is no public API for a plugin to render custom UI in the final assistant message or to replace the
host's native question dialog; MCP Apps are the supported path. There is also no plugin hook for changing
the model's tool catalog directly, so a Deep PTC-style 'mode' is approximated with rules, skills, a custom
agent and MCP tools.

## 3. Capability map: Deep PTC to Antigravity

Status legend: **Done** = implemented (v0.1.0 cards; v0.2.0 task cards); **Staged** = feasible through documented extension
points, not built yet; **Partial** = only part of the behavior maps; **Not portable** = host-specific.

| Deep PTC capability | Antigravity extension point | Feasibility / approach | Status |
|---|---|---|---|
| Question cards (`ask_user`: single/multi/text, options, hints, recommended, optional, Other, pause option, unlimited questions) | MCP tool + inline MCP App UI; app-only `submit_answer`; rule/skill | Fully reproduced validation and message format from DSH. Waiting is cooperative (see section 5). | **Done** |
| Display/action cards (`ui_card`: header, tone, icon, up to 6 blocks, note, up to 4 buttons, templates, placeholders, remove, revisions) | MCP tool + inline MCP App UI; app-only `get_card`, `card_action` | All block types and validators ported; header/tone/icon/note/buttons work. Inline cards are full width, so `size` is only stored. No host run actions. | **Done** |
| Waiting semantics + receipts (conversation waits, answer/reply arrives as a user message with `[Deep PTC result]`, old revisions lock) | Tool returns at once; rule + tool description tell the agent to end its turn; iframe `app.sendMessage` delivers the receipt; polling `get_card` locks old inline cards | Works in the App. Not host-enforced: the agent must obey the rule, and the UI cannot lock a card when the user types in chat. | **Done (limited)** |
| Task cards (goals/constraints/acceptance/context, ask/file/propose/keep/adjust, progress with evidence, complete verdicts, pause/resume, drop/cancel) | MCP tools (`task`) + app-only `task_decision`/`get_task` + task views in the card UI + plugin state (`tasks.json`) + rules/skills | Ported in v0.2.0 with cooperative approval: the user clicks the card to confirm; there is no host gate or automatic continuation, task state is not injected each turn (`task action=read`), and task ids are plugin-server-wide. The card UI handles confirm/revise/cancel, apply/reject of adjustments and the drop proposal. | **Done (v0.2.0, cooperative)** |
| Project cards (`PROJECT-CARDS.md`, settings R, feature F, requirement Q, setup questions, proposals, preservation checks) | Workspace files + MCP tools (`project_cards`) + app-only `project_decision`/`get_project` + rules/skills + cards UI | Ported in v0.3.0 with cooperative approval: settings are changed only through a proposal approval card whose click writes the file; records and completed-task archives are written by the agent; setup state and pending proposals live in `projects.json`. Antigravity does not inject the cards, so the agent reads them with `project_cards action=read workspace=<project folder>`. There is no host project-card view, alternative-version/polish flow or linked-workspace support. | **Done (v0.3.0, cooperative)** |
| Managed background jobs (`job_output`, kill, wait, reachability) | Plugin MCP server job manager (child processes, state in plugin data) and/or Antigravity **sidecars**; native background subagents for agent work | Feasible; no public host job API, so the port owns process management; security-sensitive (permissions). | Staged |
| Subagents and delegation (named continuable workers, task assignment, messaging) | Native plugin `agents/*.md`, `invoke_subagent`, `/swarm`, `/teamwork`; MCP tools for Deep PTC-style task assignment | Partial: native subagents are real but differ in naming, continuation, and parent-question semantics. | Staged (map + bridge) |
| Skills + tool discovery (`deep_ptc_tools`, 20 bundled skills) | Native Skills + slash commands; MCP automatic tool discovery; plugin skills | `deep_ptc_tools` is no longer needed; port skill content. `deep-ptc-cards`, `deep-ptc-task-cards` and `deep-ptc-project-cards` are ported; the remaining Deep PTC skills are staged. | In progress |
| Card-driven host commands (`run`, `schedules`) | Would need a privileged host bridge; Antigravity has permission prompts for terminal/actions | Intentionally rejected in v0.1: an MCP server executing card clicks directly would bypass Antigravity's approvals. Future design: button sends a message asking the agent to run through its approved tools, or a sidecar with explicit consent. | Not ported (design decision) |
| `effect: pause` on options/buttons | Message line + agent obedience; real hold needs task cards | Card options send the wait-for-me line; task-level holds use the task tool's pause/resume (cooperative, v0.2.0). | Partial |
| Deep sleep / unattended runs with briefing cards | `/goal`, Automations, sidecars + task cards | No native one-to-one; needs the task-card and schedule pieces. | Staged |
| Deep Group (peer CLIs, shared board, Git handoff) | Not native; MCP server + sidecar; Antigravity is already reachable from DSH Deep Group | Feasible but large and separate from the cards work. | Deferred |
| Virtual DSH testing | DSH-specific runtime | Cannot be reproduced in Antigravity; test with Antigravity App/CLI and browser tests. | Not portable |
| Session panel, notifications, alert sounds, pair/grid card layouts | MCP Apps `aux_pane` / `global` / `file` entrypoints can host a board/panel; no sound API; no final-answer embedding API | A side-panel **cards board** is feasible; native session-panel integration, sounds and pair grids are not provided by the host. | Partial / deferred |
| Deep PTC agent preset, tool overrides, `deep_ptc_*` bindings, `virtual_dsh` | Plugin rules/skills/custom agent + MCP tools | The preset machinery is DSH-internal; behavior is approximated, not replicated. | Partial |


## 4. Card and task architecture (v0.2.0)

```text
Antigravity App (inline MCP App iframe, sandboxed)
        | postMessage / JSON-RPC (MCP Apps, @modelcontextprotocol/ext-apps)
        v
plugin/ui/card.html  -- app-only tools -->  MCP server 'deep-ptc_cards' (stdio)
        ^                                   |- ask_user, ui_card (model-visible)
        | ui/message (user answer)          |- get_card, submit_answer, card_action (app-only)
        v                                   '- ${PLUGIN_DATA}/cards.json
Antigravity conversation <-- user message with [Card answer]/[Card button] + [Deep PTC result]
```

- **Plugin**: `plugin/plugin.json` (name `deep-ptc`), `mcp_config.json` (`cards` server, `node`,
  `${PLUGIN_ROOT}/server/index.mjs --data-dir ${PLUGIN_DATA}`), `rules/AGENTS.md`,
  `skills/deep-ptc-cards/SKILL.md`, `assets/logo.svg`, `README.md`.
- **Server**: source in `src/server/`; bundled to one ESM file with esbuild. It uses
  `@modelcontextprotocol/server` (`McpServer`, `fromJsonSchema`) and
  `@modelcontextprotocol/ext-apps/server` (`registerAppTool`, `registerAppResource`).
  - Tool inputs are declared as JSON Schema (the DSH block vocabulary) and additionally validated by the
    ported DSH readers; the SDK's schema validation rejects wrong types and unknown fields first.
  - `uiAvailable()` reads the client's advertised `capabilities.extensions['io.modelcontextprotocol/ui']`
    (or `com.google.antigravity/ui`) to choose between interactive and plain-text tool results.
  - `plugin/ui/card.html` is read fresh on every resource read; editing it only needs reopening the view.
- **Card state** (`src/server/store.mjs`): one JSON file in the plugin data directory (when the host supplies
  a writable `--data-dir`; persistence is covered by the integration test, but no live-App `cards.json` was
  located during verification — see VERIFICATION.md); cards keyed by id,
  revisions increment on repost, phases `open`/`answered`/`dismissed`, answers/result kept. State survives
  server restarts; the tool result stored in the conversation also carries the card snapshot so a view can
  still render if the server state is gone.
- **Question cards** (`questions.mjs`): DSH rules ported: question ids, types, 2-8 options, value grammar,
  recommended preselection, optional questions, custom answers `{custom}`, pause options, answer validation.
- **Card bodies** (`cards.mjs`, `blocks.mjs`): DSH card limits (title 120, subtitle 160, note 400, 6 blocks,
  4 buttons, block-specific item limits and value grammar), reply templates with `{name}` placeholders and
  shell-inert option values. Anything unsupported (`run`, `schedules`) is rejected with a clear error.
- **Messages** (`messages.mjs`): DSH's `[Card answer: <id> «title»]` /
  `[Card button: <id> rev N «title» -> <id> «label»]` headlines, one `question_id = value «label»` line per
  question, the DSH settled/wait-for-me closing lines, and a `[Deep PTC result]` JSON line containing
  `{ v: 1, kind, id, rev, via: card, event, answers | action/label/values }`.
- **UI** (`src/ui/`): one self-contained HTML document; `@modelcontextprotocol/ext-apps` `App` class;
  host theme via `applyDocumentTheme`, `applyHostStyleVariables`, `applyHostFonts` with light/dark fallbacks;
  all model text rendered with `textContent`; static icon markup only; responsive layout; no network access.
- **UI data flow**: the initial view gets the tool result via the host; on mount and every 4 s while open and
  visible it calls `get_card`. A newer revision shows a 'replaced by a newer version' stub, a dismissed
  display card shows 'closed', an answer made elsewhere renders as answered. Submitting calls
  `submit_answer`/`card_action`, re-renders from the returned snapshot, then calls `app.sendMessage` with
  the returned message. If `sendMessage` fails, the answer stays saved and a **Retry sending** button appears.
- **Interaction rules**: waiting cards cannot be closed by the model or the UI; buttons settle after one
  press; the agent is told (tool result + rule) to end its turn after posting a waiting card.
- **Plain-text fallback**: on non-UI clients both tools return the card as readable text (question list with
  options/hints/recommended, card title/blocks/buttons) plus an instruction for the agent to ask or present
  it in chat instead. This is how Antigravity CLI/IDE and other hosts behave.

### Task cards (v0.2.0)

- **Actions:** the model-visible `task` tool carries `ask`, `file`, `propose`, `keep`, `adjust`, `progress`, `read`, `complete`, `pause` and `resume`. Draft items are goals (G), constraints (C), acceptance checks (A) and context (K); a task needs at least one goal and one acceptance check. `file` creates a new task (`task-1`, ...) when none is active; later calls pass `id` (default: the most recently updated active task).
- **State and phases:** `tasks.json` in the plugin data directory. Phases are `draft` → `pending` (a card waits for the user) → `confirmed` → `paused` → `done`, or `dropped`. Proposals (new task, keep, adjust) carry a proposal version; confirming commits it and bumps `task.version`, while revise/reject/cancel return the task to its previous state. The card UI polls `get_task` while a proposal is pending.
- **User decisions:** the task card renders the current items, done marks and evidence with buttons. Confirmation cards offer Confirm task / Request changes / Cancel task; adjustment cards offer Apply changes / Request changes / Reject change; a give-up proposal offers Confirm giving up / Keep the task. The buttons call the app-only `task_decision`, which validates the task id/version, records the decision and returns the message to send to the conversation: `[Card answer: task-confirm-N «title»]` or `[Card answer: task-adjust-N «title»]`, plus a `[Deep PTC result]` receipt with `kind`, `event`, `answers`, `taskId` and `taskVersion`. Chat input cannot confirm a task; the model has no confirm action.
- **Progress and completion:** `progress` marks goals/acceptance checks done with required evidence. `complete` without verdicts returns the checklist; with verdicts it requires one verdict per goal and acceptance item, all `pass: true`, each with evidence, and only then closes the task as done. `adjust` posts old/new rows (add/edit/remove, or a single `drop`) for confirmation; `keep` re-posts an unchanged confirmed task after the user wrote; `pause`/`resume` are cooperative holds.
- **Differences from DSH:** no host gate and no automatic continuation; task state is not injected into each model request (the agent calls `task action=read`); there is no chat-triggered `was-confirmed` status in the server (the rule/skill tell the agent to call keep/adjust after the user writes); task ids are shared across conversations in the plugin server. Subagent assignment/report and deep-sleep cards are deferred. Archiving a completed or dropped task is done by the agent with `project_cards action=write card=tasks mode=append` after the task closes.

### Project cards (v0.3.0)

- **File:** `PROJECT-CARDS.md` at the workspace root, in DSH's format (header `next=…`; setting cards with `kind=setting` and a category; record cards `features`, `requirements`, `tasks`; items R/F/Q/T). Parsing and serialising preserve Markdown outside the managed card lines.
- **Tool:** the model-visible `project_cards` tool (resource `ui://deep-ptc/card.html`) carries `read`, `propose`, `write` and `setup`. `read` returns the cards, setup state, pending proposals and the file version; its card shows settings and record summaries (or one full card with `card=<id>`). `write` updates only the model-owned records (`features`, `requirements`, `tasks`; replace or append), with statuses for requirements and tasks. `setup` records `guiding`/`deferred` plus a summary in the plugin state.
- **Setting proposals:** `propose` merges only the changed items (reworded items keep their id, new items have none, `remove` deletes ids), previews the resulting card and posts an approval card with keep/add/edit/remove rows. The proposal is stored in `projects.json` with its base file hash and base card revision; nothing is written to `PROJECT-CARDS.md` yet. A newer proposal in the workspace supersedes older pending ones.
- **Approval:** buttons on the approval card call the app-only `project_decision`, which accepts `approve`/`revise`/`reject`; approval verifies the file version and card revision, applies the proposal with `writeCard` and returns `[Card answer: project-proposal-N «title»]` plus a `kind: "project-proposal"` receipt with `card`, `cardRev`, `changes` and `answers`. Revise requires a note and returns the proposal to the agent; reject and revise leave the file unchanged. The card UI polls `get_project` while the proposal is pending. Chat input is never treated as approval.
- **Differences from DSH:** no host project-card view, no per-request snapshot or runtime part (the agent reads explicitly and passes the workspace root); no `clarify`/alternative `versions`/`suggest` polish flow; no cross-workspace linked cards; no sidecar history beyond the proposal list and the card `rev`/`updated` fields. On hosts without MCP Apps the proposal is not applied. Task archival is a `write` of the `tasks` card by the agent, not an automatic hook.

## 5. Important semantic differences from DSH

| Area | DSH Deep PTC | Antigravity port v0.3.0 |
|---|---|---|
| What holds the agent | The host gate holds the next step after a waiting card; posting never blocks | The tool returns at once and the rule + tool result tell the agent to end its turn. Cooperative, not enforced by a host gate. |
| Delivery of answers | The host injects the card receipt as protected user input | The iframe sends `app.sendMessage` text; the receipt line is text in a user message. Match kind/id/rev/event; a typed imitation has no special authority. |
| Chat interruption | Typing in chat locks outstanding cards as unanswered | Cannot detect; an unanswered card stays open. The agent uses the chat words and can post a new revision, which locks the old card via polling. |
| Card updates | Same id updates the card in place | Reuse of an id creates a new revision shown as a new inline card; older inline cards show a superseded stub when they refresh. |
| Remove | Collapses a card to a one-line stub in place | Only non-waiting display cards can be closed; an inline view shows 'closed' on its next refresh. |
| Host commands on buttons | `run.command`/`schedules` execute through the Harness shell with permissions | Rejected. Buttons reply only. |
| Card grid | Cards pair in rows with `size` | Inline App cards are full width; pair layout is not implemented. |
| Conversation scoping | Ledger per session | Server state is keyed by card id only. Default ids (`question-1`, `card-1`, ...) are unique per server instance; custom ids are the model's responsibility across concurrent conversations. |
| Pause | Host-level hold tied to task state | Message-level wait-for-me line only. |
| Project cards in the prompt | Injected as a runtime part each request; user edits arrive as notices | Not injected; the agent calls `project_cards action=read` and passes the workspace root. Setting changes need an approval-card click, so they work only where MCP Apps render. |

## 6. Security and privacy

- No network access, external scripts, fonts or images: the card UI is one inline HTML/CSS/JS document.
- The sandboxed iframe gets the default MCP App CSP; the renderer uses `textContent` and static-only icons.
- Only `get_card`, `submit_answer`, `card_action`, `task_decision`, `get_task`, `project_decision` and
  `get_project` are app-callable; they are hidden from the model via `_meta.ui.visibility: ['app']`. The
  model-visible tools (`ask_user`, `ui_card`, `task`, `project_cards`) re-validate everything server-side;
  card ids, option values and templates follow DSH grammar so receipt lines cannot be forged by card content.
  Setting-card proposals are applied only by the app-only decision after a version check; the model cannot
  approve its own proposal.
- Card buttons cannot execute commands or schedules, so a card press cannot bypass Antigravity's tool
  permissions. `run`/`schedules` are rejected rather than ignored.
- Plugin data holds only card contents and answers needed for the UI; no credentials.

## 7. Roadmap

1. **Cards (done, v0.1.0)**: polish after App verification; optionally an `aux_pane` 'Deep PTC board' view;
   evaluate hooks or conversation metadata for locking cards on chat interruption; investigate whether MCP
   tool-call `_meta` exposes the conversation id for server-side scoping.
2. **Task cards (done, v0.2.0)**: ask/file/propose/keep/adjust/progress/read/complete/pause/resume with the
   task card UI, server-side card decisions, rules and the `deep-ptc-task-cards` skill. Still to do: subagent
   assignment/report, deep-sleep confirmation cards, and any host-side gate or continuation if Antigravity adds
   one. Archiving is done by the agent with `project_cards action=write card=tasks mode=append`. Live App
   verification of task cards is deferred while quota is out.
3. **Project cards (done, v0.3.0)**: `PROJECT-CARDS.md` in the workspace, setup state, proposal/approval flow
   with server-side application on the card click, F/Q/T records, rules and the `deep-ptc-project-cards` skill.
   Still to do: alternative-version/clarify proposals, polish suggestions, linked-workspace cards, an optional
   `aux_pane` board, and live App verification (deferred with the task-card run while quota is out).
4. **Managed background jobs**: a job manager in the plugin (spawn with explicit permission, list/output/
   wait/kill, status cards) and/or plugin sidecars; keep it opt-in and visible.
5. **Subagents/delegation**: custom agents under `agents/`, mapping of Deep PTC task assignment/messaging to
   native subagents/swarms where possible; document anything that remains DSH-only.
6. **Remaining skills + native counterparts**: port the bundled Deep PTC skills; map deep sleep to
   `/goal` + Automations; assess Deep Group as a separate MCP/sidecar project; port any remaining card
   features (searchable explorer tables, pair layout via a board view, sound notifications if the host allows).

## 8. Verification approach

1. `agy plugin validate plugin --strict`: manifest, discovery, MCP config.
2. Unit and in-process MCP tests (`test/cards.test.mjs`, `test/server.test.mjs`, `test/tasks.test.mjs`, `test/projects.test.mjs`):
   tools/resources metadata and visibility; card validation, question answers, receipts, revisions, display
   blocks, actions and fallbacks; card and task persistence; task drafts, proposals/confirmations through the
   task card, progress, completion verdicts, keep/adjust/pause/resume/drop, task questions; project read/setup,
   record writes, setting proposals with approval/revise/reject/supersede/stale conflicts and persistence.
3. Browser UI tests (`test/ui.test.mjs`): real Chrome via Playwright, official `AppBridge` host, built
   `card.html` in an isolated-origin iframe; question flow, display blocks, action/reply, polling/lock,
   custom answers, task card proposal/confirm/revise/adjust, project proposal approve/revise and polling, and
   no console errors.
4. Real Antigravity App on this machine: install the plugin; create a conversation through `agentapi` (the
   official programmatic delivery path); have the agent call the card tools; click the card in the App; and
   confirm the receipt message and the agent's next turn. This was done for a single-choice question card:
   the receipt `[Card answer: question-1 ...]` and the agent's acknowledgment were observed in the live
   conversation. Display-card and multi/text live variants were covered by the official-AppBridge browser
   tests rather than repeated live; see [VERIFICATION.md](VERIFICATION.md) for exact coverage, open items
   (live display-card run, the live plugin-data path and a stale card view after remount) and the test
   conversations left in the App.

   Live verification required the host environment variable `ELECTRON_RUN_AS_NODE` to be unset before
   launching Antigravity with a debugging port, and Antigravity's one-time MCP tool permission prompt had to
   be allowed. See the verification log for those environment details.

   Task cards (v0.2.0) and project cards (v0.3.0) were verified by the local automated tests only. The
   Antigravity quota was exhausted after the first card verification, so neither was exercised in the live App;
   those checks remain open (see [VERIFICATION.md](VERIFICATION.md)).

## 9. Sources

- Antigravity docs: [overview](https://antigravity.google/docs/overview), [plugins](https://antigravity.google/docs/plugins),
  [build plugins](https://antigravity.google/docs/build-plugins), [MCP](https://antigravity.google/docs/mcp),
  [MCP Apps](https://antigravity.google/docs/mcp-apps), [customization discovery](https://antigravity.google/docs/customization-discovery),
  [skills](https://antigravity.google/docs/skills), [rules](https://antigravity.google/docs/rules),
  [subagents](https://antigravity.google/docs/subagents), [hooks](https://antigravity.google/docs/hooks),
  [sidecars](https://antigravity.google/docs/sidecars), [projects](https://antigravity.google/docs/projects),
  [features](https://antigravity.google/docs/features).
- Built-in App skill `~/.gemini/antigravity/builtin/skills/mcp-app-development/SKILL.md`.
- MCP Apps spec and `@modelcontextprotocol/ext-apps` SDK (2.0.4).
- DSH Deep PTC `dsh-deep-ptc-mode` 2.9.1 source (cards, interaction, task modules), MIT.
