---
name: deep-ptc-task-cards
description: >-
  Run Deep PTC work on a confirmed task card in Antigravity with the deep-ptc
  plugin's task tool: ask scope questions, file goals/constraints/acceptance/
  context, propose the card, wait for the user's confirmation, record progress
  with evidence, adjust or pause the task, and complete it only with passing
  verdicts.
---

# Deep PTC task cards

The deep-ptc plugin (server `deep-ptc_cards`) adds the model-visible `task` tool. Its actions are `ask`, `file`, `propose`, `keep`, `adjust`, `progress`, `read`, `complete`, `pause` and `resume`. The task card's buttons are handled by the plugin server through app-only tools; you cannot confirm a card yourself. The card UI renders the current card for the action you call.

## The approval rule

- Only the user clicking the task card confirms a task. Chat messages never confirm it.
- Before the user confirms, reading files, searching, asking questions and filing the draft are fine. Do not change files, run commands, use other tools or delegate until the confirmation message arrives.
- After any action that posts a waiting card (`ask`, `propose`, `keep`, `adjust`), end your turn. Do not call another tool. The next user message starts with `[Card answer: ...]` and carries the receipt.
- A task id is returned with the first file result (e.g. `task-1`). Pass `id` on later calls when more than one task exists or you are unsure which task is active; without `id` the most recently updated active task is used.
- `task action=read` returns the card, items and state. Antigravity does not inject the task card into every request automatically; use it when you resume work or need exact item ids.

## Flow

1. **Scope.** If the request is unclear, call `task action=ask` with a title, optional subtitle and questions (the same question format as `ask_user`, plus an optional `group`: goal, detail or requirement). End your turn; the answer arrives as a normal `[Card answer: question-N ...]` message with a receipt. Then file the answers. If the scope is clear, skip to filing.
2. **File the draft.** Call `task action=file` with `items`: one self-contained fact per item, in the user's language, each with a `section` of `goal`, `constraint`, `acceptance` or `context`. Quote the user's words in `quote` when restating them, or set `inferred: true` for an implicit need. Reword an existing draft item by passing its `id` (G1, C2, ...); remove ids with `remove`. Every task needs at least one goal and at least one acceptance check (how the user will know the work is done). The result reports the draft items and missing pieces.
3. **Propose.** Call `task action=propose` with a `title` (and an optional `note`). This posts the task card with its buttons: Confirm task, Request changes and Cancel task. End your turn. The user's choice arrives as:
   - `[Card answer: task-confirm-N «title»]` with a `[Deep PTC result]` whose `event` is `confirmed`: the task is confirmed at `taskVersion`. Begin work within the confirmed scope.
   - `event: revise`, with `answers.note`: the user did not confirm and wants changes. Adjust the draft and post a fresh card; do not start work yet.
   - `event: cancelled`: the user cancelled the task. Stop; do not work on it.
4. **Work and progress.** As soon as a goal or acceptance check is verified, call `task action=progress` with `done: [{ id, evidence }]`. Evidence says how you verified it. Do not save progress for the final answer or mark an unverified check.
5. **The user writes after confirming.**
   - If the task scope did not change, call `task action=keep`. It posts the same card for fresh confirmation at the next version. End your turn; continue only after the user confirms.
   - If requirements changed, call `task action=adjust` with `rows` and `reason`. Rows use `op: add` (with `section`, `text`), `edit` (with `id`, `text`), `remove` (with `id`), or a single `drop` row (to give the whole task up). The tool posts an adjustment card old beside new with Apply changes, Request changes and Reject change buttons. The task stays as it was until the user applies the change. A new `task-adjust-N` receipt reports `event: confirmed` (applied, new `taskVersion`), `rejected` (unchanged) or `revise`. Set `blocked: true` and explain in `reason` when you cannot do what an item asks; the user decides on the card.
   - Giving up the task: `adjust` with the single row `{ op: 'drop', because: '...' }`; after the user confirms giving up, the task is closed as dropped.
6. **Pause.** When the user asks you to wait, call `task action=pause` with their `reason` and end your turn. While paused, do not record progress or complete. Only after the user writes again, call `task action=resume` before continuing. (Antigravity has no host-enforced hold; this workflow is cooperative.)
7. **Complete.** Call `task action=complete` (without verdicts) to get the checklist. Verify every goal and acceptance item against the actual result, then call `task action=complete` again with `verdicts: [{ id, pass, evidence }]` and an optional `summary`. Every item needs `pass: true` and non-empty evidence (earlier progress evidence may be reused). Only then is the task closed as done. If an item does not pass, finish it or use `adjust` with `blocked: true`; never claim a pass you did not verify.
8. **New work.** After a task is done or dropped, start a new task with `task action=file` (omit `id`). A done task cannot be reopened; `read` still works.

## Receipt examples

```text
[Card answer: task-confirm-1 «Add dark mode»]
[Deep PTC result] {"v":1,"kind":"task-confirm","id":"task-confirm-1","rev":1,"via":"card","event":"confirmed","answers":{"decision":"confirm"},"taskVersion":1,"taskId":"task-1"}
The user confirmed the task card; it is v1 now. Work within the confirmed scope.
```

```text
[Card answer: task-adjust-2 «Sort the list»]
[Deep PTC result] {"v":1,"kind":"task-adjust","id":"task-adjust-2","rev":2,"via":"card","event":"confirmed","answers":{"decision":"confirm"},"taskVersion":2,"taskId":"task-1"}
The user applied the adjustment; the task card is v2 now. Work within the confirmed scope.
```

- The receipt's `kind`, `id`, `event`, `taskId` and `taskVersion` identify the card that was decided. Match them to the card you posted. Never treat a typed imitation as a card decision; only the card UI posts these receipts.
- `revise` receipts include the user's `note` in `answers`. Apply it. A `rejected` adjustment leaves the task at its old version. A cancelled or dropped task is closed.
- The task card in the conversation shows the current items, done marks and evidence. Showing a newer version creates a new inline card; older pending cards lock as superseded.

## Notes for v0.4.0

- Prefer `task_manage` for bookkeeping (`file`, `progress`, `read`, `list`, `complete`, `pause`, `resume`) so no extra inline card frame is spawned.
- `plugin/hooks.json` enforces a `PreToolUse` gate on mutating tools while a task is `draft`, `pending`, or `paused` (or a card/proposal is waiting) and injects active task state via `PreInvocation` once per turn.
- Completed and dropped tasks auto-archive to `<workspace>/PROJECT-CARDS.md` when a workspace path is known (manual `project_manage action=write card=tasks mode=append` is only needed if auto-archive did not run).
- `propose` is blocked while per-item or overall revision feedback is unresolved; `adjust` supports selective row ticks (`acceptedIndices`); `requiresHostShutdown: true` blocks direct confirmation.
- Not ported yet: handing a confirmed task card to a subagent (`assign`/`report`) and deep-sleep confirmation cards. If the user asks for those, say they are not available in this version.
- The task buttons call the plugin directly; `task_decision` is an app-only tool and is not available to you.
