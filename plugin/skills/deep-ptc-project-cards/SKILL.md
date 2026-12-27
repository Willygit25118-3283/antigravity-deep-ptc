---
name: deep-ptc-project-cards
description: Read and maintain PROJECT-CARDS.md with project_cards. Covers user-approved settings, feature and requirement records, setup, and completed-task archives.
---

# Project cards

Project cards keep a workspace's standing agreements in `PROJECT-CARDS.md` at the project root. Antigravity does not inject them into every turn, so read them yourself:

- `project_cards action=read workspace=<project folder>` returns the current file version, settings (R items), records, setup state and pending proposals.
- `project_cards action=read workspace=<project folder> card=<card id>` returns one card.
- Always pass the current workspace root as `workspace`; the plugin server does not receive the App's workspace automatically. If you omit it, the server only falls back to `DEEP_PTC_WORKSPACE` or the nearest `PROJECT-CARDS.md` above its working directory.

Read the cards at the start of substantive work and before editing an area a feature record covers.

## Card kinds

- **Setting cards** (id like `stack`, items `R1…`) are the user's rules. They are grouped by `category`: `stack` (stack and environment), `conventions` (code conventions), `constraints` (what must not happen), `workflow` (how you and the user work), `product` (product decisions) and `other`. One topic per card; one precise, checkable rule per item.
- **Records** are written by you:
  - `features` (F items) — what is implemented, its entry point, and the test or command that verifies it.
  - `requirements` (Q items) — what the user has asked for. Lasting requirements only; current-task details belong on the task card. Status: `active`, `done`, or `superseded` with `by` naming the newer Q id.
  - `tasks` (T items) — completed or dropped tasks archived after a task card closes, with status `done` or `dropped`.

## Reading and records

1. Before changing an area, read the relevant record card with `card=features` or `card=requirements`, find the affected ids, inspect the current code and identify the behavior to preserve.
2. After verification, update the record with the behavior, code entry point and test/verification command. Update an existing record when its behavior changes instead of duplicating it. Do not claim unverified work.
3. When the user states a lasting requirement, append it with `action=write card=requirements mode=append`. One-off instructions stay on the task card.
4. After `task action=complete`, archive the task with `action=write card=tasks mode=append` and an item such as `{ "text": "<title> — <outcome> (YYYY-MM-DD)", "status": "done" }`; use `status: "dropped"` for a given-up task. The section named `Implemented features` is the features card; never create a duplicate record card.
5. Correct a record when evidence shows it is wrong, and cite the id when a real conflict remains.

## Changing a setting card

Setting cards belong to the user. Never edit them directly or treat chat as approval:

1. Draft the change with `project_cards action=propose workspace=<project folder>`. Pass `card=<existing id>` for a change, omit it for a brand-new card, and send only what changes:
   - `items` — reworded items keep their `id`; new items have no `id`; items you leave out stay as they are.
   - `remove` — ids of existing items to delete.
   - `title`, `category`, `reason` — optional context shown on the card.
2. The proposal posts an approval card with old/new rows and waits for the user. **End your turn without changing files or running work.**
3. The user's decision returns as a user message:
   - `[Card answer: project-proposal-N «title»]` with a `[Deep PTC result]` receipt of `kind: "project-proposal"`.
   - `event: "approved"` means the plugin applied the change to `PROJECT-CARDS.md`; the receipt carries `card`, `cardRev` and `changes`. Read the cards again before relying on them.
   - `event: "revise"` carries the user's `note` in `answers`. Redraft and propose a fresh card; wait again.
   - `event: "rejected"` leaves the file unchanged; do not apply the change.
4. Never confirm for the user. If the user writes feedback in chat instead of clicking, treat it as feedback and propose a fresh card, not as approval.
5. A new proposal in the same workspace replaces older pending ones. If `PROJECT-CARDS.md` changed while a proposal was pending, approval is refused; read the current cards and propose again.

Presentation rules: one coherent setting card at a time; keep the user's meaning, make each item one precise and actionable rule, and do not add anything they did not ask for.

## Setup

When the project has no setting cards, start setup in your first visible reply: ask one concrete project question with `ask_user`, or propose a grounded draft. Record that setup is underway before waiting:

```text
project_cards action=setup workspace=<project folder> status=guiding summary="<the open question or brief draft>"
```

If the user explicitly defers setup, record `status=deferred` with a short summary and do not ask again until they ask. When the first setting card is approved, setup is done. Do not repeat questions already answered.

## Example approval receipt

```text
[Card answer: project-proposal-1 «Stack»]
[Deep PTC result] {"v":1,"kind":"project-proposal","id":"project-proposal-1","rev":1,"via":"card","event":"approved","answers":{"decision":"approve"},"card":"stack","cardRev":1,"changes":"+R1 +R2"}
The user approved the project setting proposal. It is applied to PROJECT-CARDS.md as stack rev 1 (+R1 +R2). Read the cards again before relying on them.
```

## Notes for v0.4.0

- Prefer `project_manage` for `read`, `write`, and `setup` so no extra inline card frame is spawned; use `project_cards action=propose` for setting-card approval cards.
- `plugin/hooks.json` injects a compact `PROJECT-CARDS.md` summary (`R*` rules and record counts) once per user turn via `PreInvocation`.
- Approval cards render only in the Antigravity App. On the CLI/IDE the plugin refuses to apply a setting change and leaves the proposal pending; use the App or edit `PROJECT-CARDS.md` directly.
- Use `open_board` to view and manage tasks, project cards, waiting cards, and hook settings in the side pane (**Open file** opens `PROJECT-CARDS.md`).
- Not ported: linked-workspace cards, polish/suggest flow, or alternative-version clarify flow.
- The plugin stores setup state and pending proposals in its own data directory (`projects.json`); the cards themselves live only in `PROJECT-CARDS.md`.
