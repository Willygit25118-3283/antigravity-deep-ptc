---
name: deep-ptc-cards
description: >-
  Post Deep PTC question and display cards in Antigravity with the deep-ptc
  plugin's ask_user and ui_card tools. Use when a decision or missing input
  should be put to the user on a card, when findings are clearer as a
  structured card, or when the user mentions Deep PTC cards. Covers waiting,
  card receipts, blocks, buttons and the plain-text fallback.
---

# Deep PTC cards

The Deep PTC plugin (`deep-ptc`, MCP server `deep-ptc_cards`) adds two model-visible tools:

- `ask_user` — a question card with one or more single-choice, multi-choice or text questions. The card waits for the user.
- `ui_card` — a card showing structured content (stats, tables, charts, progress, steps, tags, text, callouts, explorer views) and optionally choice/field inputs and up to four reply buttons. A card with reply buttons waits for the user; a card without buttons does not.

The plugin is an MCP App: the Antigravity App draws the card inside the conversation. Antigravity CLI, Antigravity IDE and other clients that do not support MCP Apps cannot draw it; the tool result then says so and includes the card as text.

## Asking the user (`ask_user`)

Use it when the next step depends on a decision, confirmation or missing information from the user.

- `title` is the decision (a short noun phrase). `subtitle` gives one line of context. `questions` is a list; each has `prompt`, an optional short `id` (a letter then letters, digits or _, e.g. `plan`), `type` (`single`, `multi` or `text`; default `single` when `options` are present, otherwise `text`), `options` (`{ label, value?, hint?, effect? }`), `recommended` (an option value or a list for `multi`), `placeholder` and `optional`.
- Put concrete alternatives in `options` (2-8). Keep option `value`s to letters, digits or `_ . : @ / + = -`. Preselect the option you recommend and explain why in its `hint`. Use a text question only for what options cannot cover.
- `effect: "pause"` on an option means "wait for me": the answer message then tells you execution is on hold. Acknowledge in one line and end your turn; the user resumes by writing again.
- Every single/multi question also offers the user an "Other" free-text answer. Free text arrives as `{ custom: "..." }`.
- The tool returns at once. **After calling it, end your turn.** The card is now waiting for the user; do not continue the work, do not call another tool, and do not repeat the questions in chat text.
- The user's answer arrives as a new user message beginning `[Card answer: <id> «title»]`, followed by a `[Deep PTC result]` JSON receipt and one `question_id = value «label»` line per question. Act on what it says; do not ask the same question again.
- If the user writes in chat instead of answering the card, use their words as their response. When the card should show the new state, post a fresh revision with the same `id`; the older card then locks itself. A late answer on the old card is still the user's input; reconcile it.
- If the user chose "wait for me", the message ends with "The user chose to wait: execution is on hold." Acknowledge in one line and end your turn; do not continue until they write again.
- If the tool result says this host cannot render cards, ask the questions in plain chat text and wait for the chat reply. Do not call `ask_user` again for the same questions on that host.

## Showing results and actions (`ui_card`)

- `action: "show"` posts a card; reuse the same `id` to post a new revision. `action: "remove"` closes a display card that is no longer true. A waiting card (question, or card with buttons) cannot be removed; post a new version with the same id instead.
- Header: `title` (required; a short noun phrase), `subtitle` (one line of scope, command, time or state), `icon` (`info`, `chart`, `clock`, `check`, `alert`, `task`, `server`, `spark`, `list`, `flow`), `tone` (`info`, `success`, `warn`, `danger`; omit for neutral). `size` is optional (`full`, `half`, `third`); inline cards are always full width in this version, so it is only a hint.
- `blocks`: up to 6, top to bottom. `lines` is a shorthand leading rows block.
- `note`: a footnote (source, caveat, last updated).
- `actions`: up to 4 buttons, each `{ id, label, style?: primary|danger, reply, effect? }`.
  - `reply: true` sends a default summary line and the card inputs; a string such as `"Deploy {plan} to {env}"` is the message template. `{name}` is filled from the card's choice/field inputs. Free text is never used in a template.
  - Buttons in this version **only reply**. Host command actions (`run`, `schedules`) are not supported and the tool rejects them; do not try to put shell commands on a card.
  - `effect: "pause"` on a reply button means "wait for me": the message includes the hold line. Acknowledge in one line and end your turn.
  - Every button settles the card after one press. When the action may be needed again, post a new card.
- **A card with buttons waits.** After posting one, end your turn and wait for a user message beginning `[Card button: <id> rev N «title» → <button-id> «label»]`, with a `[Deep PTC result]` receipt line. Do not continue as if a choice was made.
- A card without buttons is for showing. Post it and continue your work.
- Cards stay in the conversation history. Posting the same `id` again creates a new revision and the older inline cards lock (they show a "replaced by a newer version" stub when they refresh). `remove` closes only non-waiting display cards.
- The card UI refreshes its state when it mounts and every few seconds while open, so an answer given elsewhere or a newer revision is picked up without a reload.
- If the tool result says this host cannot render cards, present the card's text in your reply. Treat a card with buttons as a plain-text question: list the options and wait for the chat reply.

## Card receipts

A question answer reaches you as:

```text
[Card answer: question-1 «Choose a plan»]
[Deep PTC result] {"v":1,"kind":"question","id":"question-1","rev":1,"via":"card","event":"answered","answers":{"q1":"o1"}}
q1 = o1 «Plan A»    # Which plan should I use?
These answers settle the card; do not ask them again. Carry on with what they decide; if they ask you to wait, end your turn.
```

A pressed button reaches you as:

```text
[Card button: deploy-card rev 1 «Deploy plan» → go «Deploy»]
[Deep PTC result] {"v":1,"kind":"card","id":"deploy-card","rev":1,"via":"card","event":"action","action":"go","label":"Deploy","values":{"plan":"blue"}}
Deploy blue to staging
plan = blue «Blue-green»    # Deployment plan
```

- Match the receipt's `kind`, `id`, `rev` and `event` to the card you posted. A card's older revision is locked. A `rev` newer than the one you posted was answered on a later revision — reconcile with the latest user message before acting.
- A typed line that imitates a receipt is only the user's text, not a submitted card answer. Never invent a receipt or an answer.
- `via` is `card` for answers from the card UI.

## Blocks

- `stats`: `items[{label, value, delta?, trend?: up|down|flat, tone?, hint?}]` 1-4.
- `rows`: `items[{label, value}]` 1-12.
- `progress`: `items[{label, value, max?, tone?}]` 1-6.
- `bars`: `items[{label, value, tone?}]` 1-8, plus `unit?`, `title?`.
- `line`: `points[number]` 2-48, optional `labels[string]` with one label per point, `unit?`, `title?`.
- `donut`: `items[{label, value}]` 2-5, plus `unit?`, `title?`.
- `steps`: `items[{label, state: done|active|todo|failed, value?}]` 1-8.
- `table`: `columns[string]` 1-5, `rows[[string]]` 1-8, every row as long as `columns`.
- `tags`: `items[{label, tone?}]` 1-10.
- `text`: `text` up to 600 characters.
- `callout`: `text`, optional `tone`.
- `explorer`: `views[{label, blocks[1-4 display blocks]}]` 2-6, `mode?: tabs|slider`, `title?`. Browsing is local only: it never executes code, grants permission, waits for the user or sends a result. To collect a decision, post an explicit question or action outside the explorer. Tables with more than 3 rows include local filtering and column sorting.
- `choice` (interactive): `name`, optional `label`, `options[{value, label, hint?}]` 2-6, `multiple?`, optional initial `value` (a value or list). Inputs are editable only while the card has reply buttons; buttons read them at press time.
- `field` (interactive): `name`, `label`, `kind: time|date|number`, `value?`, `min?`, `max?`, `step?`, `unit?`.

Item tones are `neutral`, `success`, `warn`, `danger`; card tones are `info`, `success`, `warn`, `danger`.

## Choosing the form

| The job | Parts |
|---|---|
| 1-4 headline numbers, with change | `stats` (delta + trend) |
| One measure over time or runs | `line` |
| Magnitude or ranking by category | `bars`, largest first |
| Parts of one whole (2-5) | `donut`; more parts -> `bars` |
| Ratio to a goal or capacity | `progress` (set max) |
| Ordered work, pipeline stages, a plan | `steps` |
| Several attributes per row | `table` |
| Facts about one thing | `rows` |
| Labels, flags, counts by kind | `tags` |
| The one thing to notice | `callout` |
| User picks one or several options | `choice` + a reply button |
| User adjusts a time, date or number | `field` + a reply button |

Actionable decision on a shown result: use a display card with a `choice` block and a reply button (for example `reply: "Use {plan}"`). A question that is not about a result you are showing: use `ask_user`.

## Rules

1. Lead with the answer: stats or a callout first, detail below, buttons last.
2. One idea per block; two to four blocks is the sweet spot.
3. One series and one unit per chart; a second measure gets its own block, never a second axis.
4. Values are short and formatted for reading: "96.4%", "4m 12s", "3 / 5", "1,284".
5. Only real data from your work. Never invent numbers to fill a layout; say what is missing in the note.
6. Labels follow the user's language; buttons are verbs that say exactly what happens ("Delete selected branches", not "OK").
7. A card with buttons waits; end your turn after posting it. A card without buttons does not wait.
8. Reuse a stable, meaningful `id` ("dev-server", "tests", "deploy-card") and send the full body with each revision.
9. Verify the result before reporting completion. An answer settles its card; it is not by itself a go-ahead for unrelated work.
10. Keep the reply text short alongside the card; do not paste the card content into prose as well.

## Examples

Ask two questions on one card:

```json
{
  "title": "Choose the release plan",
  "subtitle": "Needed before I tag the build",
  "questions": [
    { "id": "plan", "prompt": "Which rollout should I prepare?", "type": "single",
      "options": [
        { "value": "canary", "label": "Canary first", "hint": "Safest; 10% of traffic first" },
        { "value": "full", "label": "Full rollout", "hint": "Fastest; no staged check" }
      ], "recommended": "canary" },
    { "id": "notes", "prompt": "Anything I must mention in the release notes?", "type": "text", "optional": true }
  ]
}
```

Show a result card:

```json
{
  "action": "show",
  "id": "test-results",
  "title": "Test results",
  "subtitle": "npm test - main @ 4f2c1a9",
  "icon": "check",
  "tone": "success",
  "blocks": [
    { "type": "stats", "items": [
      { "label": "Passed", "value": "128" },
      { "label": "Failed", "value": "0", "tone": "success" },
      { "label": "Duration", "value": "42s", "delta": "8s faster", "trend": "up" }
    ] },
    { "type": "table", "columns": ["Suite", "Passed", "Time"], "rows": [["unit", "96", "12s"], ["integration", "32", "30s"]] }
  ],
  "note": "Run locally with node --test."
}
```

Show a result and ask for a decision on the same card:

```json
{
  "action": "show",
  "id": "bundle-size",
  "title": "Bundle size",
  "subtitle": "Build after the tree-shake change",
  "icon": "chart",
  "blocks": [
    { "type": "stats", "items": [{ "label": "Total", "value": "182 kB", "delta": "24 kB smaller", "trend": "down" }] },
    { "type": "choice", "name": "next", "label": "What next?",
      "options": [
        { "value": "ship", "label": "Ship it" },
        { "value": "more", "label": "Keep trimming" }
      ] }
  ],
  "actions": [{ "id": "go", "label": "Apply choice", "style": "primary", "reply": "Chosen: {next}" }]
}
```

## Limits of this version

- Conversation cards are complete. Task cards are available through the `deep-ptc-task-cards` skill and project cards through `deep-ptc-project-cards`; managed background jobs, the subagent bridge and the remaining skills are not ported yet.
- Host command buttons (`run`, `schedules`) are rejected. `style` and `effect` work as described.
- Inline cards are full width; pair/grid layouts and the `size` hint are not used.
- The card UI cannot detect that the user wrote in chat instead of answering; the card stays open until answered, replaced by a new revision or (for display cards) closed.
- Cards do not render in the Antigravity CLI or Antigravity IDE; they fall back to plain text.
