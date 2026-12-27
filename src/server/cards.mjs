// Card bodies: what one ui_card shows and which buttons it offers, ported from DSH Deep PTC (MIT).
// One reader normalises both what the model sends and what the store replays.

import { ICONS, PLACEHOLDER, TONES, cardInputs, objects, readBlocks, text } from './blocks.mjs';

export const CARD_SIZES = ['full', 'half', 'third'];
export const MAX_ID = 64;
const MAX_TITLE = 120;
const MAX_SUBTITLE = 160;
const MAX_NOTE = 400;
export const MAX_ACTIONS = 4;
const ACTION_ID = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/u;
const ACTION_STYLES = ['primary', 'danger'];
const MAX_REPLY = 600;

function readAction(value, index, path, issues) {
  if (!objects(value)) {
    issues.push(path + ': expected an object');
    return undefined;
  }
  const action = { id: text(value.id, 24) || 'action-' + (index + 1) };
  if (!ACTION_ID.test(action.id)) issues.push(path + '.id: use a letter then letters, digits, _ or -');
  const label = text(value.label, 24);
  if (label !== '') action.label = label;
  else issues.push(path + '.label: required');
  if (ACTION_STYLES.includes(value.style)) action.style = value.style;
  else if (value.style !== undefined && value.style !== 'default') issues.push(path + '.style: use primary, danger or default');
  // Host command actions are intentionally not ported in v0.1: they would bypass Antigravity permissions.
  if (value.run !== undefined || value.command !== undefined || value.schedules !== undefined) {
    issues.push(path + ': run/schedules host actions are not supported in this version; use a reply button');
  }
  if (value.reply === true) action.reply = true;
  else if (typeof value.reply === 'string' && value.reply.trim() !== '') action.reply = text(value.reply, MAX_REPLY);
  else if (value.reply !== undefined && value.reply !== false) issues.push(path + '.reply: use true or a message template');
  if (action.reply === undefined) issues.push(path + ': reply is required (every button sends the user\'s choice back)');
  if (value.effect === 'pause') {
    if (action.reply === undefined) issues.push(path + '.effect: "pause" is for a reply button');
    else action.effect = 'pause';
  } else if (value.effect !== undefined) issues.push(path + '.effect: use "pause" or leave it out');
  return action;
}

function readActions(value, issues) {
  const actions = [];
  if (value.actions !== undefined) {
    if (!Array.isArray(value.actions)) issues.push('actions: expected a list');
    else value.actions.forEach((entry, index) => {
      const action = readAction(entry, index, 'actions.' + index, issues);
      if (action !== undefined) actions.push(action);
    });
  }
  if (actions.length > MAX_ACTIONS) issues.push('actions: use at most ' + MAX_ACTIONS + ' buttons');
  if (new Set(actions.map(action => action.id)).size !== actions.length) issues.push('actions: ids must be unique');
  return actions;
}

// Every {name} in a reply template must be one of the card's inputs.
function checkPlaceholders(card, issues) {
  const names = cardInputs(card);
  for (const action of card.actions ?? []) {
    if (typeof action.reply !== 'string') continue;
    for (const [, name] of action.reply.matchAll(/\{([A-Za-z][A-Za-z0-9_]{0,23})\}/gu)) {
      if (!names.has(name)) issues.push('actions.' + action.id + ': {' + name + '} is not a choice or field name');
    }
  }
}

// Normalise one card body (tool input or stored card), or list what must be fixed.
export function readCardInput(value) {
  if (!objects(value)) return { issues: ['expected an object'] };
  const issues = [];
  const card = { title: text(value.title, MAX_TITLE) };
  if (card.title === '') issues.push('title: required');
  const subtitle = text(value.subtitle, MAX_SUBTITLE);
  if (subtitle !== '') card.subtitle = subtitle;
  if (value.icon !== undefined) {
    if (ICONS.includes(value.icon)) card.icon = value.icon;
    else issues.push('icon: use one of ' + ICONS.join(', '));
  }
  if (CARD_SIZES.includes(value.size)) card.size = value.size;
  else if (value.size !== undefined) issues.push('size: use full, half or third');
  if (TONES.includes(value.tone)) { if (value.tone !== 'info') card.tone = value.tone; }
  else if (value.tone !== undefined) issues.push('tone: use ' + TONES.join(', '));
  const blocks = readBlocks(value, issues);
  if (blocks.length > 0) card.blocks = blocks;
  const note = text(value.note, MAX_NOTE);
  if (note !== '') card.note = note;
  const actions = readActions(value, issues);
  if (actions.length > 0) card.actions = actions;
  checkPlaceholders(card, issues);
  if (issues.length > 0) return { issues };
  if (card.subtitle === undefined && card.blocks === undefined && card.note === undefined) {
    return { issues: ['a card needs a subtitle, blocks or a note'] };
  }
  return { card };
}

// A question card and a card with buttons wait for the user; a plain display card does not.
export function cardWaits(card) {
  return card.kind === 'question' || (Array.isArray(card.body?.actions) && card.body.actions.length > 0);
}
