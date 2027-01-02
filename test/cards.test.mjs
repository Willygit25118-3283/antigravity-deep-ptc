import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readQuestionInput, readAnswers, pauseChoices } from '../src/server/questions.mjs';
import { readCardInput, cardWaits } from '../src/server/cards.mjs';
import { readValues, fillPlaceholders } from '../src/server/blocks.mjs';
import { answerText, replyText, withReceipt, HELD_LINE } from '../src/server/messages.mjs';

test('question input normalises types, defaults and recommendations', () => {
  const parsed = readQuestionInput({
    title: 'Pick',
    questions: [
      { prompt: 'Which?', options: [{ label: 'Alpha' }, { label: 'Beta', value: 'b' }], recommended: 'o1' },
      { prompt: 'Why?', placeholder: 'say why' },
      { prompt: 'How many?', options: [{ label: 'One' }, { label: 'Two' }], type: 'multi', recommended: ['o1', 'o2'] },
    ],
  });
  assert.ok(!parsed.issues, JSON.stringify(parsed.issues));
  assert.equal(parsed.card.kind, 'question');
  assert.equal(parsed.card.questions[0].type, 'single');
  assert.deepEqual(parsed.card.questions[0].options, [{ value: 'o1', label: 'Alpha' }, { value: 'b', label: 'Beta' }]);
  assert.equal(parsed.card.questions[0].recommended, 'o1');
  assert.equal(parsed.card.questions[1].type, 'text');
  assert.equal(parsed.card.questions[1].placeholder, 'say why');
  assert.deepEqual(parsed.card.questions[2].recommended, ['o1', 'o2']);
  const bad = readQuestionInput({ title: '', questions: [{ prompt: 'P', options: [{ label: 'Only' }] }] });
  assert.ok(bad.issues.some(issue => issue.includes('title: required')));
  assert.ok(bad.issues.some(issue => issue.includes('use 2-8 options')));
  const badRecommended = readQuestionInput({ title: 'T', questions: [{ prompt: 'P', options: [{ label: 'A' }, { label: 'B' }], recommended: ['o1', 'o2'] }] });
  assert.ok(badRecommended.issues.some(issue => issue.includes('a single choice has one recommendation')));
});

test('answers validate required, options, custom text and multi values', () => {
  const card = readQuestionInput({ title: 'T', questions: [
    { id: 'pick', prompt: 'Pick', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { id: 'many', prompt: 'Many', type: 'multi', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
    { id: 'free', prompt: 'Free', type: 'text' },
    { id: 'opt', prompt: 'Opt', type: 'text', optional: true },
  ] }).card;
  assert.deepEqual(readAnswers(card, { pick: 'a', many: ['x', 'x', 'y'], free: ' hi ', opt: '' }).answers, { pick: 'a', many: ['x', 'y'], free: 'hi' });
  assert.match(readAnswers(card, {}).error, /needs an answer/);
  assert.match(readAnswers(card, { pick: 'maybe', many: [], free: 'x' }).error, /not one of the options/);
  assert.deepEqual(readAnswers(card, { pick: { custom: ' C ' }, many: ['x'], free: 'x' }).answers.pick, { custom: 'C' });
  assert.deepEqual(readAnswers(card, { pick: ['a'], many: ['x'], free: 'x' }).answers.pick, 'a');
  assert.match(readAnswers(card, { pick: ['a', 'b'], many: ['x'], free: 'x' }).error, /choose one/);
  assert.ok(readAnswers(card, { pick: 'b', many: ['y'], free: 'x', opt: 'ok' }).answers);
});

test('card bodies enforce the DSH limits and action rules', () => {
  assert.ok(readCardInput({ title: 'Build', subtitle: 'main' }).card);
  assert.ok(readCardInput({ title: 'Build' }).issues.includes('a card needs a subtitle, blocks or a note'));
  const tooMany = readCardInput({ title: 'T', blocks: Array.from({ length: 7 }, () => ({ type: 'text', text: 'x' })) });
  assert.ok(tooMany.issues.some(issue => issue.includes('at most 6 blocks')));
  const explorer = readCardInput({ title: 'T', blocks: [{ type: 'explorer', mode: 'tabs', views: [
    { label: 'A', blocks: [{ type: 'stats', items: [{ label: 'x', value: 1 }] }] },
    { label: 'B', blocks: [{ type: 'text', text: 'b' }] },
  ] }] });
  assert.equal(explorer.card.blocks[0].views.length, 2);
  const nestedInteractive = readCardInput({ title: 'T', blocks: [{ type: 'explorer', views: [
    { label: 'A', blocks: [{ type: 'choice', name: 'x', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] },
    { label: 'B', blocks: [{ type: 'text', text: 'b' }] },
  ] }] });
  assert.ok(nestedInteractive.issues.some(issue => issue.includes('expected a plain display block')));
  const badPlaceholder = readCardInput({ title: 'T', blocks: [{ type: 'text', text: 'x' }], actions: [{ id: 'go', label: 'Go', reply: 'Use {plan}' }] });
  assert.ok(badPlaceholder.issues.some(issue => issue.includes('{plan} is not a choice or field name')));
  const good = readCardInput({ title: 'T', blocks: [{ type: 'choice', name: 'plan', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }], actions: [{ id: 'go', label: 'Go', reply: 'Use {plan}' }] });
  assert.equal(good.card.actions[0].reply, 'Use {plan}');
  const withRun = readCardInput({ title: 'T', blocks: [{ type: 'text', text: 'x' }], actions: [{ id: 'go', label: 'Go', reply: true, run: { command: 'echo hi' } }] });
  assert.ok(withRun.issues.some(issue => issue.includes('run/schedules host actions are not supported')));
  const badTable = readCardInput({ title: 'T', blocks: [{ type: 'table', columns: ['a', 'b'], rows: [['1']] }] });
  assert.ok(badTable.issues.some(issue => issue.includes('each row needs 2 cells')));
  const badDonut = readCardInput({ title: 'T', blocks: [{ type: 'donut', items: [{ label: 'a', value: 0 }, { label: 'b', value: 0 }] }] });
  assert.ok(badDonut.issues.some(issue => issue.includes('at least one value must be above zero')));
  assert.ok(cardWaits({ kind: 'question', body: {} }));
  assert.ok(cardWaits({ kind: 'card', body: { actions: [{ id: 'go', label: 'Go', reply: true }] } }));
  assert.equal(cardWaits({ kind: 'card', body: { blocks: [{ type: 'text', text: 'x' }] } }), false);
});

test('interactive values normalise, validate and fill reply templates', () => {
  const card = readCardInput({ title: 'T', blocks: [
    { type: 'choice', name: 'plan', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { type: 'choice', name: 'deps', multiple: true, options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
    { type: 'field', name: 'count', label: 'Count', kind: 'number', value: 2, min: 1, max: 5 },
    { type: 'field', name: 'at', label: 'At', kind: 'time' },
  ], actions: [{ id: 'go', label: 'Go', reply: 'Deploy {plan} {deps} x{count}' }] }).card;
  assert.deepEqual(readValues(card, { plan: 'a', deps: ['x', 'y'], count: 3, at: '09:30' }).values, { plan: 'a', deps: 'x y', count: '3', at: '09:30' });
  assert.equal(readValues(card, { count: 1 }).values.count, '1');
  assert.match(readValues(card, { count: 6 }).error, /invalid value/);
  assert.match(readValues(card, { at: '25:00' }).error, /invalid value/);
  assert.equal(readValues(card, { plan: 'custom-text' }).values.plan, 'custom-text');
  assert.equal(readValues(card, { plan: ['a', 'b'] }).error.includes('not one of the options'), true);
  assert.deepEqual(fillPlaceholders('Deploy {plan} x{count}', { plan: 'a' }).missing, ['count']);
  assert.equal(fillPlaceholders('Deploy {plan} x{count}', { plan: 'a', count: '3' }).text, 'Deploy a x3');
});

test('answer and reply messages are clean single-line summaries', () => {
  const question = { id: 'q-1', rev: 1, title: 'Pick', questions: [
    { id: 'pick', prompt: 'Which?', type: 'single', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] },
    { id: 'free', prompt: 'Why?', type: 'text' },
  ] };
  const text = answerText(question, { pick: 'a', free: { custom: 'because' } });
  assert.equal(text, '✓ Answered: «Pick» → Alpha · «because»');
  assert.ok(!text.includes('\n'));
  assert.equal(answerText(question, { pick: 'a', free: 'x' }, { held: true }), '✓ Answered: «Pick» → Alpha · x (waiting for user)');
  assert.equal(answerText(question, {}), '✓ Answered: «Pick» (skipped)');
  const receipt = { kind: 'question', id: 'q-1', rev: 1, via: 'card', event: 'answered' };
  const lines = withReceipt('Head', receipt).split('\n');
  assert.equal(lines[0], 'Head');
  assert.equal(lines[1], '[Deep PTC result] ' + JSON.stringify({ v: 1, ...receipt }));
  const action = { id: 'go', label: 'Deploy', reply: 'Deploy {plan} x{count}' };
  const card = { id: 'c-1', rev: 3, title: 'Deploy card', blocks: [
    { type: 'choice', name: 'plan', label: 'Plan', options: [{ value: 'a', label: 'Alpha' }] },
    { type: 'field', name: 'count', label: 'Count', kind: 'number' },
  ] };
  const reply = replyText(card, action, { plan: 'a', count: '3' }, { held: true });
  assert.equal(reply, '✓ Deploy a x3 (waiting for user)');
  const defaultReply = replyText(card, { id: 'go', label: 'Deploy', reply: true }, { plan: 'a', count: '3' });
  assert.equal(defaultReply, '✓ «Deploy card» → Deploy (Plan: Alpha · Count: 3)');
  assert.ok(HELD_LINE.includes('on hold'));
});

test('pause effects are read only from chosen options', () => {
  const card = readQuestionInput({ title: 'T', questions: [{ id: 'q', prompt: 'P', options: [
    { value: 'wait', label: 'Wait for me', effect: 'pause' }, { value: 'go', label: 'Go' },
  ] }] }).card;
  assert.equal(pauseChoices(card, { q: 'wait' }).length, 1);
  assert.equal(pauseChoices(card, { q: 'go' }).length, 0);
  assert.equal(pauseChoices(card, { q: { custom: 'wait' } }).length, 0);
  const multi = readQuestionInput({ title: 'T', questions: [{ id: 'm', prompt: 'P', type: 'multi', options: [
    { value: 'wait', label: 'Wait', effect: 'pause' }, { value: 'go', label: 'Go' },
  ] }] }).card;
  assert.equal(pauseChoices(multi, { m: { values: ['wait'], custom: 'note' } }).length, 1);
});

test('question preserves group and multi answers keep options alongside Other', () => {
  const parsed = readQuestionInput({
    title: 'Scope',
    questions: [
      { id: 'g', prompt: 'Goal?', type: 'text', group: 'goal' },
      { id: 'm', prompt: 'Checks?', type: 'multi', group: 'requirement', options: [{ value: 'u', label: 'Unit' }, { value: 'e', label: 'E2E' }] },
    ],
  });
  assert.ok(!parsed.issues, JSON.stringify(parsed.issues));
  assert.equal(parsed.card.questions[0].group, 'goal');
  assert.equal(parsed.card.questions[1].group, 'requirement');
  const bad = readQuestionInput({ title: 'Scope', questions: [{ id: 'x', prompt: 'P', type: 'text', group: 'invalid' }] });
  assert.ok(bad.issues.some(issue => issue.includes('group: use goal, detail or requirement')));
  const answered = readAnswers(parsed.card, { g: 'Ship it', m: { values: ['u', 'u'], custom: 'Smoke tests' } });
  assert.deepEqual(answered.answers, { g: 'Ship it', m: { values: ['u'], custom: 'Smoke tests' } });
  const msg = answerText({ ...parsed.card, id: 'q-1', rev: 1 }, answered.answers);
  assert.equal(msg, '✓ Answered: «Scope» → Ship it · Unit, «Smoke tests»');
  assert.deepEqual(readValues({ blocks: [{ type: 'choice', name: 'deps', multiple: true, value: ['a'], options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] }, { deps: [] }).values, {});
});
