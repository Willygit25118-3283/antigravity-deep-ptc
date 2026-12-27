import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, UI_URI } from './helpers.mjs';

const textOf = result => (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
function receiptOf(message) {
  const line = message.split('\n').find(item => item.startsWith('[Deep PTC result] '));
  assert.ok(line, 'message has a [Deep PTC result] line');
  return JSON.parse(line.slice('[Deep PTC result] '.length));
}

test('tools and resources expose the card app', async () => {
  const ctx = await connect();
  try {
    const { tools } = await ctx.client.listTools();
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    for (const name of ['ask_user', 'ui_card', 'get_card', 'submit_answer', 'card_action']) {
      assert.ok(byName[name], name + ' is listed');
    }
    assert.equal(byName.ask_user._meta?.ui?.resourceUri, UI_URI);
    assert.equal(byName.ui_card._meta?.ui?.resourceUri, UI_URI);
    assert.deepEqual(byName.get_card._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.submit_answer._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.card_action._meta?.ui?.visibility, ['app']);
    const { resources } = await ctx.client.listResources();
    const resource = resources.find(item => item.uri === UI_URI);
    assert.ok(resource, 'card resource is listed');
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    const read = await ctx.client.readResource({ uri: UI_URI });
    assert.equal(read.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.match(read.contents[0].text, /stub card/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('ask_user posts a waiting card and the answer returns as a DSH-shaped message', async () => {
  const ctx = await connect();
  try {
    const posted = await ctx.client.callTool({ name: 'ask_user', arguments: {
      title: 'Choose a plan',
      subtitle: 'Needed before the build',
      questions: [
        { id: 'plan', prompt: 'Which plan?', type: 'single', options: [
          { value: 'canary', label: 'Canary first', hint: 'Safest' },
          { value: 'full', label: 'Full rollout' },
        ], recommended: 'canary' },
        { id: 'notes', prompt: 'Anything to mention?', type: 'text', optional: true },
      ],
    } });
    assert.ok(!posted.isError, textOf(posted));
    const snapshot = posted.structuredContent.card;
    assert.equal(snapshot.id, 'question-1');
    assert.equal(snapshot.kind, 'question');
    assert.equal(snapshot.phase, 'open');
    assert.equal(snapshot.waiting, true);
    assert.equal(snapshot.rev, 1);
    assert.match(textOf(posted), /END YOUR TURN/);
    assert.doesNotMatch(textOf(posted), /cannot render/);

    const answer = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'question-1', rev: 1, answers: { plan: 'canary' } } });
    assert.ok(!answer.isError, textOf(answer));
    const payload = answer.structuredContent;
    assert.equal(payload.ok, true);
    assert.equal(payload.card.phase, 'answered');
    assert.deepEqual(payload.card.answers, { plan: 'canary' });
    const lines = payload.message.split('\n');
    assert.equal(lines[0], '[Card answer: question-1 «Choose a plan»]');
    assert.ok(lines[1].startsWith('[Deep PTC result] '));
    const receipt = receiptOf(payload.message);
    assert.deepEqual(receipt, { v: 1, kind: 'question', id: 'question-1', rev: 1, via: 'card', event: 'answered', answers: { plan: 'canary' } });
    assert.match(payload.message, /plan = canary «Canary first»    # Which plan\?/);
    assert.match(payload.message, /notes = \(skipped\)/);
    assert.match(payload.message, /These answers settle the card/);

    const again = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'question-1', rev: 1, answers: { plan: 'full' } } });
    assert.ok(!again.isError);
    assert.equal(again.structuredContent.duplicate, true);
    assert.equal(again.structuredContent.message, undefined);
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('question validation, custom answers and revisions', async () => {
  const ctx = await connect();
  try {
    const missingTitle = await ctx.client.callTool({ name: 'ask_user', arguments: { questions: [{ prompt: 'Pick', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] } });
    assert.equal(missingTitle.isError, true);
    const missingQuestions = await ctx.client.callTool({ name: 'ask_user', arguments: { title: 'Nothing to ask' } });
    assert.equal(missingQuestions.isError, true);
    const oneOption = await ctx.client.callTool({ name: 'ask_user', arguments: { title: 'Bad options', questions: [{ prompt: 'Pick', type: 'single', options: [{ value: 'a', label: 'A' }] }] } });
    assert.equal(oneOption.isError, true);
    assert.match(textOf(oneOption), /use 2-8 options/);

    const first = await ctx.client.callTool({ name: 'ask_user', arguments: { id: 'ask-2', title: 'Confirm', questions: [{ prompt: 'Proceed?', type: 'single', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }] } });
    assert.ok(!first.isError, textOf(first));
    const missing = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'ask-2', rev: 1, answers: {} } });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /needs an answer/);
    const wrong = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'ask-2', rev: 1, answers: { q1: 'maybe' } } });
    assert.equal(wrong.isError, true);
    assert.match(textOf(wrong), /not one of the options/);

    const details = await ctx.client.callTool({ name: 'ask_user', arguments: { id: 'ask-3', title: 'Details', questions: [
      { id: 'choice', prompt: 'Pick one', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      { id: 'many', prompt: 'Pick many', type: 'multi', options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
      { id: 'free', prompt: 'Say more', type: 'text' },
    ] } });
    assert.ok(!details.isError, textOf(details));
    const answered = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'ask-3', rev: 1, answers: { choice: { custom: 'my own answer' }, many: ['x', 'y'], free: 'hello' } } });
    assert.ok(!answered.isError, textOf(answered));
    assert.deepEqual(answered.structuredContent.card.answers, { choice: { custom: 'my own answer' }, many: ['x', 'y'], free: 'hello' });
    assert.match(answered.structuredContent.message, /choice = «my own answer»/);
    assert.match(answered.structuredContent.message, /many = \[x, y\] «X», «Y»/);

    const secondRev = await ctx.client.callTool({ name: 'ask_user', arguments: { id: 'ask-2', title: 'Confirm again', questions: [{ prompt: 'Proceed now?', type: 'single', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }] } });
    assert.ok(!secondRev.isError, textOf(secondRev));
    assert.equal(secondRev.structuredContent.card.rev, 2);
    const stale = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'ask-2', rev: 1, answers: { q1: 'yes' } } });
    assert.equal(stale.isError, true);
    assert.match(textOf(stale), /newer revision/);
    const fresh = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'ask-2', rev: 2, answers: { q1: 'yes' } } });
    assert.ok(!fresh.isError, textOf(fresh));
    assert.equal(fresh.structuredContent.card.phase, 'answered');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('ui_card validates blocks, reply buttons and remove rules', async () => {
  const ctx = await connect();
  try {
    const shown = await ctx.client.callTool({ name: 'ui_card', arguments: {
      action: 'show', id: 'build', title: 'Build', subtitle: 'main', icon: 'check', tone: 'success',
      blocks: [
        { type: 'stats', items: [{ label: 'Tests', value: '128' }, { label: 'Duration', value: '42s', delta: '8s faster', trend: 'up' }] },
        { type: 'bars', title: 'Coverage', unit: '%', items: [{ label: 'core', value: 92, tone: 'success' }, { label: 'ui', value: 81 }] },
        { type: 'line', title: 'Duration', unit: 's', points: [48, 45, 42], labels: ['a', 'b', 'c'] },
        { type: 'steps', items: [{ label: 'Lint', state: 'done' }, { label: 'Test', state: 'active' }] },
        { type: 'table', columns: ['Suite', 'Passed'], rows: [['unit', '96'], ['integration', '32']] },
        { type: 'tags', items: [{ label: 'main' }, { label: 'clean', tone: 'success' }] },
      ],
      note: 'Run locally.',
    } });
    assert.ok(!shown.isError, textOf(shown));
    const snapshot = shown.structuredContent.card;
    assert.equal(snapshot.kind, 'card');
    assert.equal(snapshot.phase, 'open');
    assert.equal(snapshot.waiting, false);
    assert.equal(snapshot.card.blocks.length, 6);
    assert.match(textOf(shown), /Continue your work/);

    const noTitle = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', blocks: [{ type: 'text', text: 'x' }] } });
    assert.equal(noTitle.isError, true);
    const tooMany = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', title: 'Too many', blocks: Array.from({ length: 7 }, (_, i) => ({ type: 'text', text: 'x' + i })) } });
    assert.equal(tooMany.isError, true);
    assert.match(textOf(tooMany), /at most 6 blocks/);
    const badBlock = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', title: 'Bad block', blocks: [{ type: 'nope' }] } });
    assert.equal(badBlock.isError, true);
    assert.match(textOf(badBlock), /blocks\/0\/type/);
    const badRun = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', title: 'Run action', blocks: [{ type: 'text', text: 'x' }], actions: [{ id: 'go', label: 'Go', reply: true, run: { command: 'echo hi' } }] } });
    assert.equal(badRun.isError, true);
    const noReply = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', title: 'No reply', blocks: [{ type: 'text', text: 'x' }], actions: [{ id: 'go', label: 'Go' }] } });
    assert.equal(noReply.isError, true);
    assert.match(textOf(noReply), /reply is required/);

    const actionCard = await ctx.client.callTool({ name: 'ui_card', arguments: {
      action: 'show', id: 'deploy', title: 'Deploy',
      blocks: [
        { type: 'choice', name: 'plan', label: 'Plan', options: [{ value: 'blue', label: 'Blue-green' }, { value: 'canary', label: 'Canary' }] },
        { type: 'field', name: 'count', label: 'Instances', kind: 'number', value: 2, min: 1, max: 10, step: 1 },
      ],
      actions: [
        { id: 'go', label: 'Deploy', style: 'primary', reply: 'Deploy {plan} x{count}' },
        { id: 'cancel', label: 'Cancel', reply: true },
      ],
    } });
    assert.ok(!actionCard.isError, textOf(actionCard));
    const actionSnap = actionCard.structuredContent.card;
    assert.equal(actionSnap.waiting, true);
    assert.match(textOf(actionCard), /END YOUR TURN/);
    const missing = await ctx.client.callTool({ name: 'card_action', arguments: { id: 'deploy', rev: actionSnap.rev, actionId: 'go', values: {} } });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /Fill in: \{plan\}/);
    const pressed = await ctx.client.callTool({ name: 'card_action', arguments: { id: 'deploy', rev: actionSnap.rev, actionId: 'go', values: { plan: 'blue', count: 3 } } });
    assert.ok(!pressed.isError, textOf(pressed));
    const payload = pressed.structuredContent;
    assert.equal(payload.card.phase, 'answered');
    assert.equal(payload.card.result.action, 'go');
    assert.match(payload.message, /^\[Card button: deploy rev 1 «Deploy» → go «Deploy»\]/);
    const receipt = receiptOf(payload.message);
    assert.equal(receipt.kind, 'card');
    assert.equal(receipt.event, 'action');
    assert.equal(receipt.action, 'go');
    assert.deepEqual(receipt.values, { plan: 'blue', count: '3' });
    assert.match(payload.message, /Deploy blue x3/);
    assert.match(payload.message, /count = «3»/);
    const duplicate = await ctx.client.callTool({ name: 'card_action', arguments: { id: 'deploy', rev: actionSnap.rev, actionId: 'cancel', values: {} } });
    assert.ok(!duplicate.isError);
    assert.equal(duplicate.structuredContent.duplicate, true);
    assert.equal(duplicate.structuredContent.message, undefined);

    const removed = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'remove', id: 'build' } });
    assert.ok(!removed.isError, textOf(removed));
    assert.equal(removed.structuredContent.card.phase, 'dismissed');
    const removeWaiting = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'remove', id: 'deploy' } });
    assert.equal(removeWaiting.isError, true);
    assert.match(textOf(removeWaiting), /waits for the user/);
    const removeQuestion = await ctx.client.callTool({ name: 'ask_user', arguments: { id: 'ask-9', title: 'Close me?', questions: [{ prompt: 'Why?', type: 'text' }] } });
    assert.ok(!removeQuestion.isError, textOf(removeQuestion));
    const removeQ = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'remove', id: 'ask-9' } });
    assert.equal(removeQ.isError, true);
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('non-UI hosts receive plain-text fallbacks', async () => {
  const ctx = await connect({ ui: false });
  try {
    const question = await ctx.client.callTool({ name: 'ask_user', arguments: { title: 'Choose', questions: [{ prompt: 'Which?', type: 'single', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], recommended: 'a' }] } });
    assert.ok(!question.isError, textOf(question));
    assert.match(textOf(question), /cannot render interactive cards/);
    assert.match(textOf(question), /Which\?/);
    assert.match(textOf(question), /Alpha/);
    assert.match(textOf(question), /recommended/);
    const card = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', title: 'Status', blocks: [{ type: 'rows', items: [{ label: 'Build', value: 'green' }] }], actions: [{ id: 'go', label: 'Continue', reply: true }] } });
    assert.ok(!card.isError, textOf(card));
    assert.match(textOf(card), /cannot render cards/);
    assert.match(textOf(card), /- Build: green/);
    assert.match(textOf(card), /Button: Continue/);
    assert.match(textOf(card), /stop and wait/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('card state persists in the plugin data directory', async () => {
  const ctx = await connect();
  try {
    const posted = await ctx.client.callTool({ name: 'ask_user', arguments: { id: 'persist', title: 'Persist?', questions: [{ prompt: 'Keep me', type: 'text' }] } });
    assert.ok(!posted.isError, textOf(posted));
    const answer = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: 'persist', rev: 1, answers: { q1: 'kept' } } });
    assert.ok(!answer.isError, textOf(answer));
    await ctx.close();
    const again = await connect({ dataDir: ctx.dataDir, uiPath: ctx.uiPath });
    try {
      const got = await again.client.callTool({ name: 'get_card', arguments: { id: 'persist' } });
      assert.ok(!got.isError, textOf(got));
      assert.equal(got.structuredContent.card.phase, 'answered');
      assert.deepEqual(got.structuredContent.card.answers, { q1: 'kept' });
    } finally {
      await again.close();
    }
  } finally {
    await ctx.cleanup();
  }
});
