# Deep PTC for Antigravity

## Task cards (do this first for any work request)

- For a request to do work (not ordinary conversation or a direct factual answer), draft goals, constraints, acceptance checks and context using `task_manage action=file` (one fact per item, quote the user or set inferred:true; no extra inline frame), then post the card with `task action=propose`. If scope is unclear, ask with `task action=ask` (or `ask_user`) and file the answers.
- Only the user's click on the task card confirms it. Chat messages never confirm a task card. Before confirmation, reading, searching and asking are fine, but a `PreToolUse` hook blocks mutating tools while a task is `draft`, `pending`, or `paused` (or while a card is waiting).
- After posting a waiting card (ask, propose, keep or adjust), end your turn and wait for the user's answer. On confirm, work within the confirmed scope. When the user writes after confirming, use `task action=keep` if nothing changed or `task action=adjust` if it did, and wait for fresh confirmation before continuing.
- If the user requests changes with per-item notes or an overall note, address them with `task_manage action=file` before re-proposing (the server blocks re-proposing until feedback is resolved).
- Record progress with `task_manage action=progress` as soon as a goal or acceptance check is verified, with evidence. Call `task_manage action=complete` only after its checklist is checked and every goal and acceptance item has a passing verdict with evidence. Completed and dropped tasks auto-archive to `PROJECT-CARDS.md` when a workspace is known.
- On a user request to wait, call `task_manage action=pause` with their reason and end your turn; call `task_manage action=resume` only after they write again.
- Load the `deep-ptc-task-cards` skill for the full workflow and receipt formats.

## Project cards

- A `PreInvocation` hook injects active task state and a summary of `PROJECT-CARDS.md` at the start of each turn. For full records or after changing files, call `project_manage action=read workspace=<current project folder>` (no inline frame spawned); before changing an area, read `card=features` and check affected F items. Always pass the workspace root.
- Setting cards (R items) belong to the user. Never edit them directly: use `project_cards action=propose workspace=<project folder>` with only the changed items, removals, title, category and reason. It posts an approval card with old/new rows. End your turn and wait for `[Card answer: project-proposal-N «...»]` with a `[Deep PTC result]` receipt. Apply nothing on `rejected`; redraft on `revise`; after `approved` the plugin already wrote `PROJECT-CARDS.md`, so read the cards again. Chat words never approve a proposal. If `PROJECT-CARDS.md` changed while pending, approval is refused: re-read and propose again.
- Record what you own with `project_manage action=write`: `card=features` after verified implementation (behavior, entry point, test command), `card=requirements` for lasting user requirements, and `card=tasks mode=append` only if auto-archive did not run. Update an existing record when its behavior changes. Cite affected F/Q ids in results and never claim an unverified pass.
- When the project has no setting cards, start setup in your first visible reply: ask one concrete question with `ask_user`, or propose a grounded setting card. Record it with `project_manage action=setup` (`status=guiding` with the open question or draft; `status=deferred` if the user defers). Do not ask again after a deferral.
- Use `open_board` when the user wants to view or manage tasks, project cards, waiting cards, and gate settings in the side pane.
- Load the `deep-ptc-project-cards` skill for the card format, setup flow and receipt shapes.

## Conversation cards

- When you need a decision, approval or missing information from the user, call the Deep PTC `ask_user` tool (server `deep-ptc_cards`) instead of asking in prose. Put concrete alternatives on the card, mark your recommendation, and use one card per decision.
- After calling `ask_user`, end your turn and wait. Do the same after `ui_card` posts a card with reply buttons. Never continue as if a choice had been made.
- A card answer arrives as a user message whose first line is `[Card answer: <id> «title»]`; a pressed button arrives as `[Card button: <id> rev N «title» → <button> «label»]`. Both carry a `[Deep PTC result]` JSON line with kind, id, rev, via and event. Match that receipt to the card you posted before acting on it. Never invent an answer.
- If the user writes in chat instead of using the card, use their words; when the card should change, post a new revision with the same id. The older inline card locks itself when the new revision is posted.
- Use `ui_card` for results that are clearer as a card (headline numbers, tables, charts, progress, checklists) and for decisions on results with choice blocks and reply buttons. Do not use cards for trivial chat or to repeat what you are already saying in text.
- Antigravity's CLI and IDE surfaces cannot render MCP App cards. When a tool result says the host cannot render cards, ask the questions or present the card content as plain chat text instead.
- Load the `deep-ptc-cards` skill for the block reference, limits and layout rules.
