// Deep PTC cards for Google Antigravity: MCP server entry point.
// Tools: ask_user, ui_card (model-visible) and get_card, submit_answer, card_action (app-only).
// Card bodies/validation are ported from DSH Deep PTC (dsh-deep-ptc-mode 2.9.1, MIT).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { CardStore } from './store.mjs';
import { TaskStore } from './tasks.mjs';
import { registerTaskTools } from './task-tools.mjs';
import { ProjectStore } from './project-store.mjs';
import { registerProjectTools } from './project-tools.mjs';
import { registerBoardTools } from './board-tools.mjs';
import { readHookContext } from './hook-state.mjs';
import { readQuestionInput, readAnswers, pauseChoices } from './questions.mjs';
import { readCardInput, CARD_SIZES } from './cards.mjs';
import { ICONS, TONES, PLACEHOLDER, blockSchema, readValues } from './blocks.mjs';
import { answerText, replyText } from './messages.mjs';

export const CARD_URI = 'ui://deep-ptc/card.html';
export const VERSION = '0.4.0';
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// Build one card server instance. Tests call this directly and connect an in-memory transport;
// plugin/server/index.mjs (the bundled stdio entry) is the production caller.
export function createCardServer({ dataDir, uiPath, boardUiPath } = {}) {
  const resolvedBoardUiPath = boardUiPath ?? (uiPath ? path.join(path.dirname(uiPath), 'board.html') : undefined);
  const store = new CardStore({ dataDir });
  const tasks = new TaskStore({ dataDir });
  const projects = new ProjectStore({ dataDir });
  const server = new McpServer({ name: 'deep-ptc-cards', version: VERSION });

  // Everything below closes over this store, this server and the UI path.
  // (Kept at the same indentation as the source to avoid reflowing template literals.)
function uiAvailable() {
  try {
    const capabilities = server.server.getClientCapabilities?.();
    const extensions = capabilities?.extensions;
    return Boolean(extensions && (extensions['io.modelcontextprotocol/ui'] || extensions['com.google.antigravity/ui']));
  } catch {
    return false;
  }
}

function ok(text, structuredContent) {
  return { content: [{ type: 'text', text }], ...(structuredContent !== undefined ? { structuredContent } : {}) };
}

function fail(message) {
  return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { ok: false, error: message } };
}

// Card ids travel inside [Card answer: <id> ...] headlines, so keep them short and line-safe.
function parseCardId(value, { required = false } = {}) {
  if (value === undefined) return required ? { error: 'id: required' } : {};
  if (typeof value !== 'string') return { error: 'id: use a string' };
  const id = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(id)) return { error: 'id: use a letter or digit, then letters, digits, _ . or - (up to 64)' };
  return { id };
}

// ---- Plain-text fallbacks for surfaces without MCP Apps (Antigravity CLI / IDE) -------------------
function renderQuestionText(card) {
  const lines = [`${card.title}${card.subtitle ? ' — ' + card.subtitle : ''}`];
  card.questions.forEach((question, index) => {
    const kind = question.type === 'text' ? 'text' : question.type === 'multi' ? 'multiple choice' : 'single choice';
    lines.push(`${index + 1}. ${question.prompt} (${kind}${question.optional ? ', optional' : ''})`);
    for (const option of question.options ?? []) {
      const marks = [];
      if (option.hint) marks.push(option.hint);
      if (option.effect === 'pause') marks.push('choosing this waits for the user');
      if (question.recommended === option.value || (Array.isArray(question.recommended) && question.recommended.includes(option.value))) marks.push('recommended');
      lines.push(`   - ${option.label}${option.value !== option.label ? ` [${option.value}]` : ''}${marks.length ? ' — ' + marks.join('; ') : ''}`);
    }
    if (question.type === 'text' && question.placeholder) lines.push(`   e.g. ${question.placeholder}`);
  });
  return lines.join('\n');
}

function renderBlocksText(blocks, out) {
  for (const block of blocks ?? []) {
    switch (block.type) {
      case 'text': out.push(block.text); break;
      case 'callout': out.push('> ' + block.text); break;
      case 'rows': for (const item of block.items) out.push(`- ${item.label}: ${item.value ?? ''}`); break;
      case 'stats': for (const item of block.items) out.push(`- ${item.label}: ${item.value}${item.delta ? ` (${item.trend ?? ''}${item.trend ? ' ' : ''}${item.delta})` : ''}${item.hint ? ' — ' + item.hint : ''}`); break;
      case 'progress': for (const item of block.items) out.push(`- ${item.label}: ${item.value}/${item.max ?? 100}`); break;
      case 'bars': for (const item of block.items) out.push(`- ${item.label}: ${item.value}${block.unit ?? ''}`); break;
      case 'line': out.push(`- ${block.title ?? 'series'}${block.unit ? ' (' + block.unit + ')' : ''}: ${block.points.join(', ')}${block.labels ? ' [' + block.labels.join(', ') + ']' : ''}`); break;
      case 'donut': for (const item of block.items) out.push(`- ${item.label}: ${item.value}${block.unit ?? ''}`); break;
      case 'steps': for (const item of block.items) out.push(`- [${item.state}] ${item.label}${item.value ? ': ' + item.value : ''}`); break;
      case 'table': out.push('| ' + block.columns.join(' | ') + ' |'); for (const row of block.rows) out.push('| ' + row.join(' | ') + ' |'); break;
      case 'tags': out.push('- ' + block.items.map(item => item.label).join(', ')); break;
      case 'choice': out.push(`- ${block.label ?? block.name} (${block.multiple ? 'multiple choice' : 'single choice'}): ${block.options.map(option => option.label + (block.value === option.value || (Array.isArray(block.value) && block.value.includes(option.value)) ? ' [selected]' : '')).join(', ')}`); break;
      case 'field': out.push(`- ${block.label ?? block.name} (${block.kind}${block.unit ? ', ' + block.unit : ''}): ${block.value ?? 'unset'}${block.min !== undefined || block.max !== undefined ? ` [${block.min ?? '-∞'}..${block.max ?? '∞'}]` : ''}`); break;
      case 'explorer': for (const view of block.views) { out.push(`- ${view.label}:`); renderBlocksText(view.blocks, out); } break;
      default: break;
    }
  }
}

function renderCardText(card) {
  const out = [`${card.title}${card.subtitle ? ' — ' + card.subtitle : ''}`];
  renderBlocksText(card.blocks, out);
  if (card.note) out.push(card.note);
  for (const action of card.actions ?? []) out.push(`Button: ${action.label}${action.reply === true ? '' : typeof action.reply === 'string' ? ` (sends: ${action.reply})` : ''}${action.effect === 'pause' ? ' [wait for me]' : ''}`);
  return out.join('\n');
}

// ---- Tool input schemas (JSON Schema, converted to the SDK's Standard Schema) --------------------
const idSchema = { type: 'string', description: 'Optional stable id (letters, digits, _ . -; up to 64). Generated when omitted.' };

const QUESTION_OPTION = {
  type: 'object', additionalProperties: false, required: ['label'], properties: {
    value: { type: 'string', description: 'Stable option value used in answers. Defaults to o1, o2, ...; keep it shell-inert (letters, digits or _ . : @ / + = -).' },
    label: { type: 'string' },
    hint: { type: 'string', description: 'Why or when to pick it.' },
    effect: { type: 'string', enum: ['pause'], description: 'pause: choosing it means "wait for me" — the agent stops until the user writes again.' },
  },
};
const QUESTION_SCHEMA = {
  type: 'array', description: 'One or more questions, with no upper limit.', items: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
    id: { type: 'string', description: 'Short id, e.g. plan.' },
    prompt: { type: 'string', description: 'The question.' },
    type: { type: 'string', enum: ['single', 'multi', 'text'], description: 'single (default with options), multi, or text (default without options).' },
    options: { type: 'array', items: QUESTION_OPTION, description: '2-8 options for a single or multi question.' },
    recommended: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Option value to preselect; a list for multi.' },
    placeholder: { type: 'string', description: 'text questions: example answer.' },
    optional: { type: 'boolean', description: 'The user may leave it blank.' },
  } },
};
const ASK_USER_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'questions'], properties: {
    id: idSchema,
    conversationId: { type: 'string', description: 'Optional conversation id for scoping.' },
    title: { type: 'string', description: 'The decision being asked, e.g. 选择部署方案.' },
    subtitle: { type: 'string', description: 'One line of context: why you ask, what depends on it.' },
    questions: QUESTION_SCHEMA,
  },
};
const UI_CARD_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['show', 'remove'], description: 'show posts a card (a new revision for an existing id); remove closes one by id.' },
    id: idSchema,
    conversationId: { type: 'string', description: 'Optional conversation id for scoping.' },
    title: { type: 'string', description: 'Card title.' },
    subtitle: { type: 'string', description: 'One line under the title.' },
    icon: { type: 'string', enum: ICONS, description: 'Header icon.' },
    size: { type: 'string', enum: CARD_SIZES, description: 'Preferred width hint: full, half or third.' },
    tone: { type: 'string', enum: TONES, description: 'Overall state of the card.' },
    blocks: { type: 'array', items: blockSchema(), description: 'Card body, top to bottom. Up to 6 blocks.' },
    lines: { type: 'array', description: 'Shorthand for a leading rows block.', items: { type: 'object', additionalProperties: false, properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'] } },
    note: { type: 'string', description: 'Footnote, up to 400 characters.' },
    actions: { type: 'array', description: 'Up to 4 reply buttons. Each sends the user\'s choice back as a user message; host command actions (run) are not supported in this version.', items: {
      type: 'object', additionalProperties: false, required: ['label'], properties: {
        id: { type: 'string', description: 'Stable button id.' },
        label: { type: 'string', description: 'Verb label, e.g. 推迟 10 分钟.' },
        style: { type: 'string', enum: ['primary', 'default', 'danger'] },
        reply: { oneOf: [{ type: 'boolean' }, { type: 'string' }], description: 'Send the choice back to you as the user\'s message: true for a default summary, or a template with {name} placeholders.' },
        effect: { type: 'string', enum: ['pause'], description: 'pause: pressing it means "wait for me" — the agent stops until the user writes again.' },
      },
    } },
  },
};
const GET_CARD_SCHEMA = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } };
const SUBMIT_ANSWER_SCHEMA = { type: 'object', additionalProperties: false, required: ['id', 'rev', 'answers'], properties: {
  id: { type: 'string' }, rev: { type: 'integer' }, answers: { type: 'object', additionalProperties: true, description: 'question id -> string | string[] | { custom: string } | { values: string[], custom: string }' },
} };
const CARD_ACTION_SCHEMA = { type: 'object', additionalProperties: false, required: ['id', 'rev', 'actionId'], properties: {
  id: { type: 'string' }, rev: { type: 'integer' }, actionId: { type: 'string' }, values: { type: 'object', additionalProperties: true },
} };

function resolveConversationId(args, extra) {
  if (typeof args?.conversationId === 'string' && args.conversationId.trim()) return args.conversationId.trim();
  const metaId = extra?._meta?.conversationId;
  if (typeof metaId === 'string' && metaId.trim()) return metaId.trim();
  if (dataDir) {
    const ctx = readHookContext(dataDir);
    if (ctx.lastConversationId) return ctx.lastConversationId;
  }
  return undefined;
}

// Shared by ask_user and task action=ask: one interactive question card, same validation and receipts.
function askUserCard(args, label = 'ask_user') {
  const parsedId = parseCardId(args.id);
  if (parsedId.error) return fail(parsedId.error);
  const parsed = readQuestionInput(args);
  if (parsed.issues) return fail(label + ' input error: ' + parsed.issues.join('; '));
  let card;
  try {
    card = store.post('question', parsedId.id, parsed.card, { conversationId: args.conversationId });
  } catch (error) {
    return fail(error.message);
  }
  const snapshot = store.snapshot(card);
  if (!uiAvailable()) {
    return ok(`[Deep PTC] This host cannot render interactive cards. Ask the user these questions in your reply as plain text and wait for their chat answer; do not call ask_user again for the same questions.\n\n${renderQuestionText(parsed.card)}`, { card: snapshot });
  }
  return ok(`[Deep PTC] Question card ${snapshot.id} (rev ${snapshot.rev}) is now shown inline to the user. The conversation waits for them: END YOUR TURN now with no further tool calls and do not continue the work. Do not repeat the questions in chat text. The user's answer will arrive as a new user message beginning \"[Card answer: ${snapshot.id} «...»]\" with a \"[Deep PTC result]\" line. Never assume or invent an answer before it arrives.`, { card: snapshot });
}

// ---- Model-visible tools --------------------------------------------------------------------------
registerAppTool(server, 'ask_user', {
  title: 'Ask the user (Deep PTC question card)',
  description: 'Ask the user: post a question card inline in the Antigravity conversation. Any number of questions; each is a single choice, a multiple choice or a short text answer, with an optional recommended option. The call returns at once: the card waits for the user, and the answer arrives as a new user message beginning "[Card answer: <id> «title»]" with a "[Deep PTC result]" JSON receipt. After calling, end your turn and wait; do not repeat the questions in chat text and never invent an answer. If the tool says this host cannot render cards, ask the questions in plain chat instead.',
  inputSchema: fromJsonSchema(ASK_USER_SCHEMA),
  _meta: { ui: { resourceUri: CARD_URI } },
}, async (args, extra) => askUserCard({ ...args, conversationId: resolveConversationId(args, extra) }, 'ask_user'));

registerAppTool(server, 'ui_card', {
  title: 'Show a Deep PTC card',
  description: 'Post, update or close a card in the conversation: a header, up to 6 blocks (display: stats, rows, progress, bars, line, donut, steps, table, tags, text, callout, explorer for local tabs/slider; interactive: choice, field), a note and up to 4 reply buttons. A card with reply buttons waits for the user: after posting it, end your turn and wait for a message beginning "[Card button: ...]". A card without buttons is for showing: post it and continue your work. Cards stay in the chat history; showing the same id again posts a new revision and locks the older ones. Buttons only reply in this version (no host run/schedule actions). To ask the user a question use ask_user instead. Load the deep-ptc-cards skill for layout rules.',
  inputSchema: fromJsonSchema(UI_CARD_SCHEMA),
  _meta: { ui: { resourceUri: CARD_URI } },
}, async (args, extra) => {
  if (args.action === 'remove') {
    const parsedId = parseCardId(args.id, { required: true });
    if (parsedId.error) return fail(parsedId.error);
    try {
      const card = store.dismiss(parsedId.id);
      return ok(`[Deep PTC] Card ${parsedId.id} closed.`, { card: store.snapshot(card) });
    } catch (error) {
      return fail(error.message);
    }
  }
  if (args.action !== 'show') return fail('action: use show or remove');
  const parsedId = parseCardId(args.id);
  if (parsedId.error) return fail(parsedId.error);
  const parsed = readCardInput(args);
  if (parsed.issues) return fail('ui_card input error: ' + parsed.issues.join('; '));
  let card;
  try {
    card = store.post('card', parsedId.id, parsed.card, { conversationId: resolveConversationId(args, extra) });
  } catch (error) {
    return fail(error.message);
  }
  const snapshot = store.snapshot(card);
  const waits = (parsed.card.actions?.length ?? 0) > 0;
  if (!uiAvailable()) {
    const next = waits ? 'Then stop and wait for the user\'s chat reply; the card cannot deliver a button press on this host.' : 'Then continue your work.';
    return ok(`[Deep PTC] This host cannot render cards. Present this card to the user as plain text in your reply. ${next}\n\n${renderCardText(parsed.card)}`, { card: snapshot });
  }
  if (waits) {
    return ok(`[Deep PTC] Card ${snapshot.id} (rev ${snapshot.rev}) is shown with reply buttons and waits for the user. END YOUR TURN now without continuing the work. The user's next message will begin "[Card button: ${snapshot.id} rev ${snapshot.rev} «...» → ...]" with a "[Deep PTC result]" line. Do not assume a choice before it arrives.`, { card: snapshot });
  }
  return ok(`[Deep PTC] Display card ${snapshot.id} (rev ${snapshot.rev}) is shown to the user. Continue your work.`, { card: snapshot });
});

// ---- App-only tools (hidden from the model; called by the card UI) --------------------------------
const APP_ONLY = { ui: { visibility: ['app'] } };

registerAppTool(server, 'get_card', {
  title: 'Read a Deep PTC card state',
  description: 'Return the current state of one Deep PTC card. App-only helper for the card view.',
  inputSchema: fromJsonSchema(GET_CARD_SCHEMA),
  annotations: READ_ONLY_ANNOTATIONS,
  _meta: APP_ONLY,
}, async (args) => {
  if (typeof args?.id !== 'string') return fail('id: required');
  const card = store.get(args.id);
  if (!card) return fail('Unknown card id');
  const snapshot = store.snapshot(card);
  return ok(JSON.stringify(snapshot), { card: snapshot });
});

registerAppTool(server, 'submit_answer', {
  title: 'Submit a question card answer',
  description: 'Record the user\'s answers to a question card and return the message to send to the conversation. App-only helper for the card view.',
  inputSchema: fromJsonSchema(SUBMIT_ANSWER_SCHEMA),
  _meta: APP_ONLY,
}, async (args) => {
  if (typeof args?.id !== 'string' || !Number.isSafeInteger(args?.rev) || args?.answers === null || typeof args?.answers !== 'object' || Array.isArray(args.answers)) {
    return fail('id, rev and answers are required');
  }
  const card = store.get(args.id);
  if (!card) return fail('Unknown card id');
  if (card.kind !== 'question') return fail('Not a question card');
  if (card.rev !== args.rev) return fail(`This card was replaced by a newer revision (now rev ${card.rev}). Reload it before answering.`);
  if (card.phase !== 'open') {
    return ok('This card is already settled.', { ok: true, duplicate: true, card: store.snapshot(card) });
  }
  const parsedAnswers = readAnswers(card.body, args.answers);
  if (parsedAnswers.error) return fail(parsedAnswers.error);
  const answers = parsedAnswers.answers;
  const settled = store.settleQuestion(args.id, args.rev, answers);
  if (settled.stale) return fail(`This card was replaced by a newer revision (now rev ${settled.card.rev}). Reload it before answering.`);
  if (settled.duplicate) return ok('This card is already settled.', { ok: true, duplicate: true, card: store.snapshot(settled.card) });
  const held = pauseChoices(card.body, answers).length > 0;
  const receipt = { v: 1, kind: 'question', id: card.id, rev: card.rev, via: 'card', event: 'answered', answers };
  const message = answerText({ ...card.body, id: card.id, rev: card.rev }, answers, { held });
  return ok('Answer recorded.', { ok: true, card: store.snapshot(settled.card), message, receipt });
});

registerAppTool(server, 'card_action', {
  title: 'Press a card reply button',
  description: 'Record a reply-button choice on a Deep PTC card and return the message to send to the conversation. App-only helper for the card view.',
  inputSchema: fromJsonSchema(CARD_ACTION_SCHEMA),
  _meta: APP_ONLY,
}, async (args) => {
  if (typeof args?.id !== 'string' || !Number.isSafeInteger(args?.rev) || typeof args?.actionId !== 'string') {
    return fail('id, rev and actionId are required');
  }
  const card = store.get(args.id);
  if (!card) return fail('Unknown card id');
  if (card.kind !== 'card') return fail('Not a display card');
  if (card.rev !== args.rev) return fail(`This card was replaced by a newer revision (now rev ${card.rev}). Reload it before choosing.`);
  if (card.phase !== 'open') {
    return ok('This card is already settled.', { ok: true, duplicate: true, card: store.snapshot(card) });
  }
  const action = (card.body.actions ?? []).find(entry => entry.id === args.actionId);
  if (!action) return fail('Unknown action id for this card');
  const parsedValues = readValues(card.body, args.values ?? {});
  if (parsedValues.error) return fail(parsedValues.error);
  const values = parsedValues.values;
  if (typeof action.reply === 'string') {
    const missing = [];
    for (const [, name] of action.reply.matchAll(PLACEHOLDER)) {
      if (values[name] === undefined || values[name] === '') missing.push(name);
    }
    if (missing.length > 0) return fail('Fill in: ' + [...new Set(missing)].map(name => '{' + name + '}').join(', '));
  }
  const held = action.effect === 'pause';
  const result = { action: action.id, label: action.label, ...(Object.keys(values).length > 0 ? { values } : {}), at: Date.now() };
  const settled = store.settleAction(args.id, args.rev, result);
  if (settled.stale) return fail(`This card was replaced by a newer revision (now rev ${settled.card.rev}). Reload it before choosing.`);
  if (settled.duplicate) return ok('This card is already settled.', { ok: true, duplicate: true, card: store.snapshot(settled.card) });
  const receipt = {
    v: 1, kind: 'card', id: card.id, rev: card.rev, via: 'card', event: 'action',
    action: action.id, label: action.label, ...(Object.keys(values).length > 0 ? { values } : {}),
  };
  const message = replyText({ ...card.body, id: card.id, rev: card.rev }, action, values, { held });
  return ok('Card action recorded.', { ok: true, card: store.snapshot(settled.card), message, receipt });
});

registerTaskTools({
  server, tasks, projects, dataDir, ok, fail, askUserCard, cardUri: CARD_URI, appOnly: APP_ONLY, questionSchema: QUESTION_SCHEMA, uiAvailable, readOnlyAnnotations: READ_ONLY_ANNOTATIONS,
});

registerProjectTools({
  server, projects, ok, fail, cardUri: CARD_URI, appOnly: APP_ONLY, uiAvailable, readOnlyAnnotations: READ_ONLY_ANNOTATIONS,
});

registerBoardTools({
  server, store, tasks, projects, dataDir, boardUiPath: resolvedBoardUiPath, ok, fail, appOnly: APP_ONLY, readOnlyAnnotations: READ_ONLY_ANNOTATIONS,
});

// ---- UI resource ---------------------------------------------------------------------------------
const CARD_RESOURCE_META = {
  ui: { prefersBorder: false },
  'com.google.antigravity/ui': { scrollable: false },
};
registerAppResource(server, 'Deep PTC card UI', CARD_URI, {
  description: 'Interactive question and display cards for Deep PTC.',
  mimeType: RESOURCE_MIME_TYPE,
  _meta: CARD_RESOURCE_META,
}, async () => {
  let html;
  try {
    html = fs.readFileSync(uiPath, 'utf8');
  } catch (error) {
    throw new Error(`Deep PTC card UI is missing at ${uiPath}. Run npm run build first. (${error.message})`);
  }
  return {
    contents: [{
      uri: CARD_URI,
      mimeType: RESOURCE_MIME_TYPE,
      text: html,
      _meta: CARD_RESOURCE_META,
    }],
  };
});

  return { server, store, tasks, projects, uiPath };
}
