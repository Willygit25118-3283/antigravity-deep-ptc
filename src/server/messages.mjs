// Model-facing messages for card answers and button replies, adapted from DSH Deep PTC (MIT).
// The card iframe sends these as a user message to Antigravity's conversation via app.sendMessage().

export const HELD_LINE = 'The user chose to wait: execution is on hold. Do not change files, run commands, delegate or close the task. Acknowledge in one line and end your turn; only the user resumes it.';
export const SETTLED_LINE = 'These answers settle the card; do not ask them again. Carry on with what they decide; if they ask you to wait, end your turn.';

const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
export const quote = value => `«${clean(value)}»`;

function optionLabel(options, value) {
  return clean(options?.find(option => option.value === value)?.label ?? value);
}

function answerSummary(question, answer) {
  if (answer === undefined || answer === '' || (Array.isArray(answer) && answer.length === 0)) return '';
  if (answer?.custom) {
    const custom = quote(answer.custom);
    if (Array.isArray(answer.values) && answer.values.length > 0) {
      return [...answer.values.map(item => optionLabel(question.options, item)), custom].join(', ');
    }
    return custom;
  }
  if (Array.isArray(answer)) return answer.map(item => optionLabel(question.options, item)).join(', ');
  if (question.type === 'text') return clean(answer);
  return optionLabel(question.options, answer);
}

export function receiptLine(receipt) {
  return '[Deep PTC result] ' + JSON.stringify({ v: 1, ...receipt });
}

// Legacy helper retained for compatibility with external callers.
export function withReceipt(text, receipt) {
  const [first, ...rest] = text.split('\n');
  return [first, receiptLine(receipt), ...rest].join('\n');
}

export function answerText(card, answers, { held = false } = {}) {
  const parts = [];
  for (const question of card.questions ?? []) {
    const shown = answerSummary(question, answers?.[question.id]);
    if (shown) parts.push(shown);
  }
  const body = parts.length > 0 ? ` → ${parts.join(' · ')}` : ' (skipped)';
  return `✓ Answered: ${quote(card.title)}${body}${held ? ' (waiting for user)' : ''}`;
}

export function fillReply(template, values) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]{0,23})\}/gu, (whole, name) => {
    const value = values[name];
    return value === undefined || value === '' ? whole : String(value);
  });
}

export function replyText(card, action, values = {}, { held = false } = {}) {
  const suffix = held ? ' (waiting for user)' : '';
  if (typeof action.reply === 'string') {
    return `✓ ${clean(fillReply(action.reply, values))}${suffix}`;
  }
  const pairs = [];
  for (const block of card.blocks ?? []) {
    if ((block?.type !== 'choice' && block?.type !== 'field') || values[block.name] === undefined || values[block.name] === '') continue;
    const value = values[block.name];
    const shown = block.type === 'choice'
      ? (Array.isArray(value) ? value : [value]).map(item => optionLabel(block.options, item)).join(', ')
      : clean(value);
    pairs.push(block.label ? `${clean(block.label)}: ${shown}` : shown);
  }
  const detail = pairs.length > 0 ? ` (${pairs.join(' · ')})` : '';
  return `✓ ${quote(card.title)} → ${clean(action.label ?? action.id)}${detail}${suffix}`;
}
