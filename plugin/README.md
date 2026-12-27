# Deep PTC for Google Antigravity

Interactive **question cards**, **structured display cards**, **approval-gated task cards**, **workspace project cards**, **lifecycle hooks**, and a **side-pane board** for Google Antigravity — ported from [`dsh-deep-ptc-mode`](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode) (MIT).

## What's Included

```text
deep-ptc/
├── plugin.json                              # Plugin manifest (v0.4.0)
├── mcp_config.json                          # Registers MCP server `cards` (deep-ptc_cards)
├── hooks.json                               # PreToolUse hard gate & PreInvocation injection
├── README.md                                # This file
├── assets/logo.svg                          # Plugin icon
├── rules/AGENTS.md                          # Always-on workflow rules
├── server/index.mjs                         # Bundled MCP server
├── hooks/handler.mjs                        # Bundled hook handler
├── ui/
│   ├── card.html                            # Inline MCP App card UI (scrollable: false)
│   └── board.html                           # Side-pane / global Deep PTC Board UI
└── skills/
    ├── deep-ptc-cards/SKILL.md              # Block reference & layout rules
    ├── deep-ptc-task-cards/SKILL.md         # Task lifecycle & approval workflow
    └── deep-ptc-project-cards/SKILL.md      # PROJECT-CARDS.md settings, records & setup
```

## Components

- **MCP server `cards`** (namespaced `deep-ptc_cards`):
  - **Model tools:** `ask_user`, `ui_card`, `task`, `task_manage`, `project_cards`, `project_manage`, `open_board`.
    - `task_manage` and `project_manage` handle non-UI bookkeeping without spawning inline card iframes.
  - **App-only tools:** `get_card`, `submit_answer`, `card_action`, `task_decision`, `get_task`, `project_decision`, `get_project`, `board_state`, `board_set_config`, `board_delete_task`.
- **Lifecycle hooks (`hooks.json`):**
  - `PreToolUse` blocks mutating tools while a task is `draft`, `pending`, or `paused` (or a card/proposal is waiting) in the same `conversationId`, with an optional `strictGate` mode in the board's **Settings** tab.
  - `PreInvocation` injects active task state, waiting cards, and a compact `PROJECT-CARDS.md` summary once per turn (`invocationNum === 0`).
- **MCP App UIs:**
  - `ui://deep-ptc/card.html` — inline conversation cards (`scrollable: false`).
  - `ui://deep-ptc/board.html` — **Deep PTC Board** (`aux_pane` with `hideFloatingComposer: true`, plus `global` sidebar entry).
- **Skills:** `/deep-ptc-cards`, `/deep-ptc-task-cards`, `/deep-ptc-project-cards`.

## Surfaces & Compatibility

- **Antigravity App (2.34+, 2.42.0+ recommended):** Renders inline cards and the **Deep PTC Board**, and shows a hook-command review dialog when enabling the plugin.
- **Antigravity CLI / IDE:** Do not mount MCP App iframes; `ask_user`, `ui_card`, `task`, and `project_cards` automatically return plain-text fallbacks.
- Historical cards opened without a live `serverTools`/`message` bridge are rendered read-only.

## Install

### Global

```bash
agy plugin validate plugin --strict
agy plugin install plugin
agy plugin list
```

Or copy this folder to:
- **Windows:** `%USERPROFILE%\.gemini\config\plugins\deep-ptc\`
- **macOS / Linux:** `~/.gemini/config/plugins/deep-ptc/`

### Workspace only

Copy this folder to `<workspace>/.agents/plugins/deep-ptc/`.

> After updating an existing install, reload the plugin or restart its MCP server from **Customizations → Installed → Deep PTC → MCP → Restart**.

## Usage

- *"Use the Deep PTC `ask_user` card to ask me which release plan to use."*
- *"Create a task card for my next request and wait for me to confirm it."*
- *"Open the Deep PTC Board."* (or open **Deep PTC Board** from the side-pane `+` menu / **Deep PTC** sidebar)
- *"Read my project cards and propose a setting change for me to approve."*

### Key features in v0.4.0

- **Questions (`ask_user` / `task action=ask`):** Single, multi (preserving checked options alongside **Other**), and text; hints; recommendations; `optional`; `group` badges (`goal`/`detail`/`requirement`).
- **Display & action cards (`ui_card`):** `stats`, `rows`, `progress`, `bars`, `line` (min/max labels + hover tip), `donut` (rounded totals + `%`), `steps`, `table` (filter + sort), `tags`, `text`, `callout`, `explorer` (arrow-key tabs, `1 / N` slider), `choice` (clearable multi-choice + single-choice **Other**), `field`, and up to 4 reply buttons.
- **Task cards (`task` / `task_manage`):** `ask`, `file` (`new: true`), `propose`, `keep`, `adjust` (selective row ticks, `<del>`/`<ins>` diffs, works while `paused`), `progress`, `complete`, `pause`, `resume`, `read`, `list`, per-item revision notes + resubmit guard, `requiresHostShutdown` guard, and auto-archiving to `PROJECT-CARDS.md`.
- **Project cards (`project_cards` / `project_manage`):** Absolute `workspace` path, stale-file conflict protection, blank-edit/no-op/empty-new rejection, reserved slug protection (`features`, `requirements`, `tasks`).
- **Board (`open_board`):** Tasks, Project (with **Open file**), Cards, and Settings (`strictGate`, `injectTaskState`, `injectProjectCards`).

## Storage

No external accounts, tokens, or network access are required. Data is stored under `${PLUGIN_DATA}` (falling back to `~/.gemini/antigravity/plugin_data/deep-ptc`):

- `cards.json`, `tasks.json`, `projects.json`
- `hook-context.json` (`conversationId` → workspace mappings)
- `hook-config.json` (board hook toggles)

## License

MIT — adapted from `dsh-deep-ptc-mode` by lishize20040802-rgb.
