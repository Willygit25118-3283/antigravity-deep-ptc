import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, UI_URI } from './helpers.mjs';

const textOf = result => (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
const call = (ctx, name, args) => ctx.client.callTool({ name, arguments: args });

test('task tools expose the task card app', async () => {
  const ctx = await connect();
  try {
    const { tools } = await ctx.client.listTools();
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    assert.ok(byName.task, 'task tool is listed');
    assert.equal(byName.task._meta?.ui?.resourceUri, UI_URI);
    assert.deepEqual(byName.task_decision._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get_task._meta?.ui?.visibility, ['app']);
    const actions = byName.task.inputSchema?.properties?.action?.enum ?? [];
    for (const action of ['ask', 'file', 'propose', 'keep', 'adjust', 'progress', 'read', 'complete', 'pause', 'resume']) assert.ok(actions.includes(action), action + ' is an action');
    assert.ok(!actions.includes('confirm'), 'confirm is only done by the user card');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task card: file, propose, confirm, progress and complete', async () => {
  const ctx = await connect();
  try {
    const filed = await call(ctx, 'task', { action: 'file', title: 'Add dark mode', items: [
      { section: 'goal', text: 'Add a dark theme toggle', quote: 'please add dark mode' },
      { section: 'acceptance', text: 'The toggle switches themes and the tests pass' },
      { section: 'constraint', text: 'Do not change saved preferences' },
      { section: 'context', text: 'The user runs Windows' },
    ] });
    assert.ok(!filed.isError, textOf(filed));
    const draft = filed.structuredContent.task;
    assert.equal(draft.id, 'task-1');
    assert.equal(draft.phase, 'draft');
    assert.equal(draft.version, 0);
    assert.deepEqual(draft.items.map(item => item.id), ['G1', 'A1', 'C1', 'K1']);
    assert.match(textOf(filed), /call task action=propose/);
    const id = draft.id;
    const propose = await call(ctx, 'task', { action: 'propose', id });
    assert.ok(!propose.isError, textOf(propose));
    const pending = propose.structuredContent.task;
    assert.equal(pending.phase, 'pending');
    assert.equal(pending.version, 1);
    assert.equal(pending.mode, 'new');
    assert.equal(pending.waiting, true);
    assert.match(textOf(propose), /task-confirm-1/);
    assert.match(textOf(propose), /END YOUR TURN/);

    const early = await call(ctx, 'task', { action: 'progress', id, done: [{ id: 'G1', evidence: 'not yet' }] });
    assert.equal(early.isError, true);
    assert.match(textOf(early), /Confirm the latest task card/);
    const confirmed = await call(ctx, 'task_decision', { id, version: 1, decision: 'confirm' });
    assert.ok(!confirmed.isError, textOf(confirmed));
    assert.equal(confirmed.structuredContent.task.phase, 'confirmed');
    assert.equal(confirmed.structuredContent.task.version, 1);
    const message = confirmed.structuredContent.message;
    assert.equal(message, '✓ Confirmed: «Add dark mode» (task-1 v1)');
    assert.ok(!message.includes('[Deep PTC result]'));
    const receipt = confirmed.structuredContent.receipt;
    assert.equal(receipt.kind, 'task-confirm');
    assert.equal(receipt.event, 'confirmed');
    assert.equal(receipt.taskId, 'task-1');
    assert.equal(receipt.taskVersion, 1);
    assert.deepEqual(receipt.answers, { decision: 'confirm' });

    const progress = await call(ctx, 'task', { action: 'progress', id, done: [{ id: 'G1', evidence: 'Toggle implemented and covered by a test' }] });
    assert.ok(!progress.isError, textOf(progress));
    assert.equal(progress.structuredContent.task.items.find(item => item.id === 'G1').done, true);
    assert.match(textOf(progress), /Still open: A1/);
    const checklist = await call(ctx, 'task', { action: 'complete', id });
    assert.ok(!checklist.isError, textOf(checklist));
    assert.match(textOf(checklist), /G1: Add a dark theme toggle/);
    assert.match(textOf(checklist), /A1: The toggle switches themes/);
    const failed = await call(ctx, 'task', { action: 'complete', id, verdicts: [{ id: 'G1', pass: true, evidence: 'ok' }, { id: 'A1', pass: false, evidence: 'not yet' }] });
    assert.equal(failed.isError, true);
    assert.match(textOf(failed), /A1 did not pass/);
    const missing = await call(ctx, 'task', { action: 'complete', id, verdicts: [{ id: 'G1', pass: true, evidence: 'ok' }] });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /missing A1/);
    const noEvidence = await call(ctx, 'task', { action: 'complete', id, verdicts: [{ id: 'G1', pass: true, evidence: 'ok' }, { id: 'A1', pass: true, evidence: '' }] });
    assert.equal(noEvidence.isError, true);
    assert.match(textOf(noEvidence), /Give evidence for A1/);
    const done = await call(ctx, 'task', { action: 'complete', id, verdicts: [{ id: 'G1', pass: true, evidence: 'Reviewed toggle in the UI' }, { id: 'A1', pass: true, evidence: 'node --test passed' }], summary: 'Dark mode added' });
    assert.ok(!done.isError, textOf(done));
    assert.equal(done.structuredContent.task.phase, 'done');
    assert.equal(done.structuredContent.task.completion.summary, 'Dark mode added');
    assert.equal(done.structuredContent.task.completion.verdicts.length, 2);
    assert.match(textOf(done), /completed and closed/);
    const read = await call(ctx, 'task', { action: 'read', id });
    assert.equal(read.structuredContent.task.phase, 'done');
    const afterDone = await call(ctx, 'task', { action: 'progress', id, done: [{ id: 'G1', evidence: 'again' }] });
    assert.equal(afterDone.isError, true);
    const fresh = await call(ctx, 'task', { action: 'file', items: [{ section: 'goal', text: 'A new task' }, { section: 'acceptance', text: 'It works' }] });
    assert.ok(!fresh.isError, textOf(fresh));
    assert.equal(fresh.structuredContent.task.id, 'task-2');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task card: keep, adjust, reject, apply, pause, resume and drop', async () => {
  const ctx = await connect();
  try {
    const filed = await call(ctx, 'task', { action: 'file', title: 'Sort the list', items: [
      { section: 'goal', text: 'Sort items alphabetically' },
      { section: 'acceptance', text: 'Items are sorted on every page' },
    ] });
    assert.ok(!filed.isError, textOf(filed));
    const id = filed.structuredContent.task.id;
    const propose = await call(ctx, 'task', { action: 'propose', id });
    assert.ok(!propose.isError, textOf(propose));
    const first = await call(ctx, 'task_decision', { id, version: 1, decision: 'confirm' });
    assert.ok(!first.isError, textOf(first));
    const keep = await call(ctx, 'task', { action: 'keep', id });
    assert.ok(!keep.isError, textOf(keep));
    assert.equal(keep.structuredContent.task.phase, 'pending');
    assert.equal(keep.structuredContent.task.version, 2);
    assert.equal(keep.structuredContent.task.mode, 'keep');
    assert.match(textOf(keep), /task-confirm-2/);
    const revised = await call(ctx, 'task_decision', { id, version: 2, decision: 'revise', note: 'Change the acceptance wording' });
    assert.ok(!revised.isError, textOf(revised));
    assert.equal(revised.structuredContent.task.phase, 'confirmed');
    assert.equal(revised.structuredContent.task.version, 1);
    let receipt = revised.structuredContent.receipt;
    assert.equal(revised.structuredContent.message, '✎ Changes requested: «Sort the list» (task-1) — Change the acceptance wording');
    assert.equal(receipt.kind, 'task-confirm');
    assert.equal(receipt.event, 'revise');
    assert.equal(receipt.taskVersion, 1);
    assert.equal(receipt.answers.note, 'Change the acceptance wording');

    const adjust = await call(ctx, 'task', { action: 'adjust', id, rows: [
      { op: 'edit', id: 'G1', text: 'Sort items alphabetically by title' },
      { op: 'add', section: 'constraint', text: 'Do not change item ids' },
    ] });
    assert.ok(!adjust.isError, textOf(adjust));
    const pending = adjust.structuredContent.task;
    assert.equal(pending.phase, 'pending');
    assert.equal(pending.version, 2);
    assert.equal(pending.mode, 'adjust');
    assert.equal(pending.changes.length, 2);
    assert.equal(pending.items.find(item => item.id === 'G1').text, 'Sort items alphabetically by title');
    assert.equal(pending.items.find(item => item.id === 'C1').text, 'Do not change item ids');
    assert.match(textOf(adjust), /task-adjust-2/);
    const rejected = await call(ctx, 'task_decision', { id, version: 2, decision: 'reject' });
    assert.ok(!rejected.isError, textOf(rejected));
    assert.equal(rejected.structuredContent.task.phase, 'confirmed');
    assert.equal(rejected.structuredContent.task.version, 1);
    assert.equal(rejected.structuredContent.task.items.find(item => item.id === 'G1').text, 'Sort items alphabetically');
    receipt = rejected.structuredContent.receipt;
    assert.equal(rejected.structuredContent.message, '× Rejected changes: «Sort the list» (task-1 v1)');
    assert.equal(receipt.kind, 'task-adjust');
    assert.equal(receipt.event, 'rejected');
    const adjust2 = await call(ctx, 'task', { action: 'adjust', id, rows: [{ op: 'edit', id: 'G1', text: 'Sort items alphabetically by title' }] });
    assert.ok(!adjust2.isError, textOf(adjust2));
    const applied = await call(ctx, 'task_decision', { id, version: 2, decision: 'confirm' });
    assert.ok(!applied.isError, textOf(applied));
    assert.equal(applied.structuredContent.task.phase, 'confirmed');
    assert.equal(applied.structuredContent.task.version, 2);
    assert.equal(applied.structuredContent.task.items.find(item => item.id === 'G1').text, 'Sort items alphabetically by title');
    receipt = applied.structuredContent.receipt;
    assert.equal(applied.structuredContent.message, '✓ Applied changes: «Sort the list» (task-1 v2)');
    assert.equal(receipt.kind, 'task-adjust');
    assert.equal(receipt.event, 'confirmed');
    assert.equal(receipt.taskVersion, 2);
    const pause = await call(ctx, 'task', { action: 'pause', id, reason: 'The user is testing in the app' });
    assert.ok(!pause.isError, textOf(pause));
    assert.equal(pause.structuredContent.task.phase, 'paused');
    const blocked = await call(ctx, 'task', { action: 'progress', id, done: [{ id: 'G1', evidence: 'checked' }] });
    assert.equal(blocked.isError, true);
    const resume = await call(ctx, 'task', { action: 'resume', id });
    assert.ok(!resume.isError, textOf(resume));
    assert.equal(resume.structuredContent.task.phase, 'confirmed');
    const drop = await call(ctx, 'task', { action: 'adjust', id, rows: [{ op: 'drop', because: 'The user asked to cancel' }] });
    assert.ok(!drop.isError, textOf(drop));
    assert.equal(drop.structuredContent.task.drop, true);
    assert.equal(drop.structuredContent.task.version, 3);
    const dropped = await call(ctx, 'task_decision', { id, version: 3, decision: 'confirm' });
    assert.ok(!dropped.isError, textOf(dropped));
    assert.equal(dropped.structuredContent.task.phase, 'dropped');
    assert.equal(dropped.structuredContent.task.version, 3);
    receipt = dropped.structuredContent.receipt;
    assert.equal(dropped.structuredContent.message, '× Dropped: «Sort the list» (task-1 v3)');
    assert.equal(receipt.event, 'confirmed');
    assert.equal(receipt.dropped, true);
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task card: revise a new proposal and cancel it, then start a fresh task', async () => {
  const ctx = await connect();
  try {
    const filed = await call(ctx, 'task', { action: 'file', items: [
      { section: 'goal', text: 'Export the report' },
      { section: 'acceptance', text: 'The report downloads as CSV' },
    ] });
    assert.ok(!filed.isError, textOf(filed));
    const id = filed.structuredContent.task.id;
    const propose = await call(ctx, 'task', { action: 'propose', id, title: 'Export the report' });
    assert.ok(!propose.isError, textOf(propose));
    const revise = await call(ctx, 'task_decision', { id, version: 1, decision: 'revise', note: 'Add a constraint first' });
    assert.ok(!revise.isError, textOf(revise));
    assert.equal(revise.structuredContent.task.phase, 'draft');
    assert.equal(revise.structuredContent.task.version, 0);
    let receipt = revise.structuredContent.receipt;
    assert.equal(receipt.event, 'revise');
    assert.equal(receipt.taskVersion, 0);
    assert.equal(revise.structuredContent.message, '✎ Changes requested: «Export the report» (task-1) — Add a constraint first');
    const filedMore = await call(ctx, 'task', { action: 'file', id, items: [{ section: 'constraint', text: 'Keep the API stable' }] });
    assert.ok(!filedMore.isError, textOf(filedMore));
    assert.equal(filedMore.structuredContent.task.items.find(item => item.id === 'C1').text, 'Keep the API stable');
    const proposeAgain = await call(ctx, 'task', { action: 'propose', id });
    assert.ok(!proposeAgain.isError, textOf(proposeAgain));
    assert.equal(proposeAgain.structuredContent.task.phase, 'pending');
    const cancelled = await call(ctx, 'task_decision', { id, version: 1, decision: 'cancel' });
    assert.ok(!cancelled.isError, textOf(cancelled));
    assert.equal(cancelled.structuredContent.task.phase, 'dropped');
    receipt = cancelled.structuredContent.receipt;
    assert.equal(cancelled.structuredContent.message, '× Cancelled: «Export the report» (task-1)');
    assert.equal(receipt.event, 'cancelled');
    const fresh = await call(ctx, 'task', { action: 'file', items: [{ section: 'goal', text: 'Build the next thing' }, { section: 'acceptance', text: 'It works' }] });
    assert.ok(!fresh.isError, textOf(fresh));
    assert.equal(fresh.structuredContent.task.id, 'task-2');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task action=ask posts a question card without creating a task', async () => {
  const ctx = await connect();
  try {
    const asked = await call(ctx, 'task', { action: 'ask', title: 'Scope questions', subtitle: 'Before filing', questions: [{ id: 'scope', prompt: 'What is in scope?', type: 'text', group: 'goal' }] });
    assert.ok(!asked.isError, textOf(asked));
    assert.equal(asked.structuredContent.card.kind, 'question');
    assert.equal(asked.structuredContent.card.id, 'question-1');
    const noTask = await call(ctx, 'task', { action: 'propose' });
    assert.equal(noTask.isError, true);
    assert.match(textOf(noTask), /no active task card/);
    const answer = await call(ctx, 'submit_answer', { id: 'question-1', rev: 1, answers: { scope: 'Dark mode only' } });
    assert.ok(!answer.isError, textOf(answer));
    assert.equal(answer.structuredContent.message, '✓ Answered: «Scope questions» → Dark mode only');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task state persists in the plugin data directory', async () => {
  const ctx = await connect();
  let again;
  try {
    const filed = await call(ctx, 'task', { action: 'file', title: 'Persist me', items: [{ section: 'goal', text: 'Survive a restart' }, { section: 'acceptance', text: 'State is still there' }] });
    const id = filed.structuredContent.task.id;
    const proposed = await call(ctx, 'task', { action: 'propose', id });
    assert.ok(!proposed.isError, textOf(proposed));
    const confirmed = await call(ctx, 'task_decision', { id, version: 1, decision: 'confirm' });
    assert.ok(!confirmed.isError, textOf(confirmed));
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'tasks.json')), 'tasks.json exists');
    await ctx.close();
    again = await connect({ dataDir: ctx.dataDir, uiPath: ctx.uiPath });
    const read = await call(again, 'task', { action: 'read', id });
    assert.ok(!read.isError, textOf(read));
    assert.equal(read.structuredContent.task.phase, 'confirmed');
    assert.equal(read.structuredContent.task.version, 1);
    assert.equal(read.structuredContent.task.items.find(item => item.id === 'G1').text, 'Survive a restart');
  } finally {
    if (again) await again.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

test('task fixes: new=true, list, paused adjust/keep/error, proposal title, and non-UI fallback', async () => {
  const ctx = await connect({ ui: false });
  try {
    const first = await call(ctx, 'task', { action: 'file', title: 'First task', items: [
      { section: 'goal', text: 'Do first thing' }, { section: 'acceptance', text: 'First done' },
    ] });
    assert.ok(!first.isError, textOf(first));
    const id1 = first.structuredContent.task.id;

    // file with new: true starts a fresh task even though task-1 is still an active draft.
    const second = await call(ctx, 'task', { action: 'file', new: true, title: 'Second task', items: [
      { section: 'goal', text: 'Do second thing' }, { section: 'acceptance', text: 'Second done' },
    ] });
    assert.ok(!second.isError, textOf(second));
    const id2 = second.structuredContent.task.id;
    assert.notEqual(id1, id2);

    const listed = await call(ctx, 'task', { action: 'list' });
    assert.ok(!listed.isError, textOf(listed));
    assert.equal(listed.structuredContent.tasks.length, 2);

    // Non-UI host receives plain-text fallback for propose.
    const proposed = await call(ctx, 'task', { action: 'propose', id: id2 });
    assert.ok(!proposed.isError, textOf(proposed));
    assert.match(textOf(proposed), /cannot render the task card/);
    assert.match(textOf(proposed), /Do second thing/);

    const confirmed = await call(ctx, 'task_decision', { id: id2, version: 1, decision: 'confirm' });
    assert.ok(!confirmed.isError, textOf(confirmed));

    const paused = await call(ctx, 'task', { action: 'pause', id: id2, reason: 'Waiting on user' });
    assert.equal(paused.structuredContent.task.phase, 'paused');

    // Progress and complete give a clear paused error instead of "Confirm the latest task card".
    const blockedProg = await call(ctx, 'task', { action: 'progress', id: id2, done: [{ id: 'G1', evidence: 'ok' }] });
    assert.match(textOf(blockedProg), /is paused/);
    const blockedDone = await call(ctx, 'task', { action: 'complete', id: id2, verdicts: [{ id: 'G1', pass: true, evidence: 'ok' }, { id: 'A1', pass: true, evidence: 'ok' }] });
    assert.match(textOf(blockedDone), /is paused/);

    // Adjust is allowed while paused, uses proposal title in fallback/waiting text, and keeps paused phase.
    const adjusted = await call(ctx, 'task', { action: 'adjust', id: id2, title: 'Renamed while paused', rows: [
      { op: 'edit', id: 'G1', text: 'Do updated second thing' },
    ] });
    assert.ok(!adjusted.isError, textOf(adjusted));
    assert.match(textOf(adjusted), /Renamed while paused/);
    const rejected = await call(ctx, 'task_decision', { id: id2, version: 2, decision: 'reject' });
    assert.equal(rejected.structuredContent.task.phase, 'paused');

    const adjustedAgain = await call(ctx, 'task', { action: 'adjust', id: id2, title: 'Renamed while paused', rows: [
      { op: 'edit', id: 'G1', text: 'Do updated second thing' },
    ] });
    assert.ok(!adjustedAgain.isError, textOf(adjustedAgain));
    const applied = await call(ctx, 'task_decision', { id: id2, version: 2, decision: 'confirm' });
    assert.equal(applied.structuredContent.task.phase, 'paused');
    assert.equal(applied.structuredContent.task.pauseReason, 'Waiting on user');
    assert.equal(applied.structuredContent.task.title, 'Renamed while paused');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});
