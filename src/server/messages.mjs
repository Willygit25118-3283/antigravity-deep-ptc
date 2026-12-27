// Model-facing messages for card answers and button replies, adapted from DSH Deep PTC (MIT).
// The card iframe sends these as a user message to Antigravity's conversation via app.sendMessage().

export const HELD_LINE = 'The user chose to wait: execution is on hold. Do not change files, run commands, delegate or close the task. Acknowledge in one line and end your turn; only the user resumes it.';
export const SETTLED_LINE = 'These answers settle the card; do not ask them again. Carry on with what they decide; if they ask you to wait, end your turn.';

export const quote = value => `«${String(value ?? '').replace(/\s+/gu, ' ').trim()}»`;

function choice(options, value) {
  const label = options?.find(option => option.value === value)?.label;
  return label === undefined || label === value ? value : `${value} ${quote(label)}`;
}

function picked(options, value) {
  const list = Array.isArray(value) ? value : [value];
  const values = list.join(', ');
  const labels = list.map(item => options?.find(option => option.value === item)?.label ?? item).map(quote).join(', ');
  return Array.isArray(value) ? `[${values}] ${labels}` : choice(options, value);
}

export function receiptLine(receipt) {
  return '[Deep PTC result] ' + JSON.stringify({ v: 1, ...receipt });
}

// Put the receipt line right after the [Card answer]/[Card button] headline, as DSH does.
export function withReceipt(text, receipt) {
  const [first, ...rest] = text.split('\n');
  return [first, receiptLine(receipt), ...rest].join('\n');
}

export function answerText(card, answers, { held = false } = {}) {
  const lines = [`[Card answer: ${card.id} ${quote(card.title)}]`];
  for (const question of card.questions ?? []) {
    const answer = answers?.[question.id];
    const shown = answer === undefined || answer === '' || (Array.isArray(answer) && answer.length === 0) ? '(skipped)'
      : answer?.custom
        ? (Array.isArray(answer.values) && answer.values.length > 0 ? `${picked(question.options, answer.values)} + ${quote(answer.custom)}` : quote(answer.custom))
        : question.type === 'text' ? quote(answer) : picked(question.options, answer);
    lines.push(`${question.id} = ${shown}    # ${question.prompt}`);
  }
  lines.push(held ? HELD_LINE : SETTLED_LINE);
  return lines.join('\n');
}

export function fillReply(template, values) {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]{0,23})\}/gu, (whole, name) => {
    const value = values[name];
    return value === undefined || value === '' ? whole : String(value);
  });
}

export function replyText(card, action, values = {}, { held = false } = {}) {
  const head = `[Card button: ${card.id} rev ${card.rev} ${quote(card.title)} → ${action.id} ${quote(action.label ?? action.id)}]`;
  const lines = [head];
  if (typeof action.reply === 'string') lines.push(fillReply(action.reply, values));
  for (const block of card.blocks ?? []) {
    if ((block?.type !== 'choice' && block?.type !== 'field') || values[block.name] === undefined || values[block.name] === '') continue;
    const value = values[block.name];
    const label = block.label ? `    # ${block.label}` : '';
    lines.push(`${block.name} = ${block.type === 'choice' ? picked(block.options, value) : quote(value)}${label}`);
  }
  if (held) lines.push(HELD_LINE);
  return lines.join('\n');
}
