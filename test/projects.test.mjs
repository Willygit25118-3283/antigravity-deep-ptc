import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, makeTempDir, UI_URI } from './helpers.mjs';
import { parseDoc } from '../src/server/project-cards.mjs';

const textOf = result => (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
const call = (ctx, name, args) => ctx.client.callTool({ name, arguments: args });

test('project tools expose the project card app', async () => {
  const ctx = await connect();
  try {
    const { tools } = await ctx.client.listTools();
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    assert.ok(byName.project_cards, 'project_cards tool is listed');
    assert.equal(byName.project_cards._meta?.ui?.resourceUri, UI_URI);
    assert.deepEqual(byName.project_decision._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get_project._meta?.ui?.visibility, ['app']);
    const actions = byName.project_cards.inputSchema?.properties?.action?.enum ?? [];
    for (const action of ['read', 'propose', 'write', 'setup']) assert.ok(actions.includes(action), action + ' is an action');
    assert.ok(!actions.includes('approve'), 'approval is only done on the card');
    assert.ok(byName.project_cards.inputSchema?.properties?.workspace, 'workspace is declared');
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('project cards: read, setup, write records and append', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  try {
    const empty = await call(ctx, 'project_cards', { action: 'read', workspace: ws });
    assert.ok(!empty.isError, textOf(empty));
    assert.equal(empty.structuredContent.exists, false);
    assert.equal(empty.structuredContent.cards.length, 0);
    assert.match(textOf(empty), /No setting cards yet|no cards yet/i);
    assert.match(textOf(empty), /setup/i);

    const setup = await call(ctx, 'project_cards', { action: 'setup', workspace: ws, status: 'guiding', summary: 'Decide the stack' });
    assert.ok(!setup.isError, textOf(setup));
    assert.equal(setup.structuredContent.setup.status, 'guiding');
    assert.equal(setup.structuredContent.project.mode, 'setup');
    const missingSummary = await call(ctx, 'project_cards', { action: 'setup', workspace: ws, status: 'guiding' });
    assert.equal(missingSummary.isError, true);

    const features = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'features', title: 'Implemented features', items: [
      { text: 'Cards post and answer' }, { text: 'Task cards confirm' },
    ] });
    assert.ok(!features.isError, textOf(features));
    assert.equal(features.structuredContent.card.id, 'features');
    assert.equal(features.structuredContent.card.rev, 1);
    assert.deepEqual(features.structuredContent.card.items.map(item => item.id), ['F1', 'F2']);
    assert.equal(features.structuredContent.changes, '+F1 +F2');
    const file = path.join(ws, 'PROJECT-CARDS.md');
    assert.ok(fs.existsSync(file), 'PROJECT-CARDS.md was created');
    let parsed = parseDoc(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.doc.next.F, 3);
    assert.equal(parsed.doc.cards.find(card => card.kind === 'features').items[0].text, 'Cards post and answer');

    const requirements = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'requirements', mode: 'append', items: [
      { text: 'Keep the port faithful to DSH' },
      { text: 'Old requirement', status: 'superseded', by: 'Q1' },
    ] });
    assert.ok(!requirements.isError, textOf(requirements));
    assert.deepEqual(requirements.structuredContent.card.items.map(item => item.id), ['Q1', 'Q2']);
    assert.equal(requirements.structuredContent.card.items[1].status, 'superseded');
    assert.match(fs.readFileSync(file, 'utf8'), /\[superseded by Q1\] Old requirement/);

    const tasks = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'tasks', mode: 'append', items: [
      { text: 'Add dark mode — shipped (2026-12-15)', status: 'done' },
    ] });
    assert.ok(!tasks.isError, textOf(tasks));
    assert.equal(tasks.structuredContent.card.id, 'tasks');
    assert.equal(tasks.structuredContent.card.items[0].id, 'T1');
    assert.match(fs.readFileSync(file, 'utf8'), /\[done\] Add dark mode/);

    const appended = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'features', mode: 'append', items: [{ text: 'Project cards propose and approve' }] });
    assert.ok(!appended.isError, textOf(appended));
    assert.equal(appended.structuredContent.card.rev, 2);
    assert.equal(appended.structuredContent.changes, '+F3');
    const same = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'features', title: 'Implemented features', items: appended.structuredContent.card.items });
    assert.ok(!same.isError, textOf(same));
    assert.equal(same.structuredContent.changes, 'none');
    assert.equal(same.structuredContent.card.rev, 2);

    const featureCard = await call(ctx, 'project_cards', { action: 'read', workspace: ws, card: 'features' });
    assert.ok(!featureCard.isError, textOf(featureCard));
    assert.equal(featureCard.structuredContent.card.id, 'features');
    assert.match(textOf(featureCard), /F3/);
    assert.equal(featureCard.structuredContent.project.single, true);

    const deferred = await call(ctx, 'project_cards', { action: 'setup', workspace: ws, status: 'deferred', summary: 'Later' });
    assert.ok(!deferred.isError, textOf(deferred));
    assert.equal(deferred.structuredContent.setup.status, 'deferred');
    parsed = parseDoc(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(parsed.doc.cards.map(card => card.kind), ['features', 'requirements', 'tasks']);

    const badWorkspace = await call(ctx, 'project_cards', { action: 'read', workspace: path.join(ws, 'missing') });
    assert.equal(badWorkspace.isError, true);
    assert.match(textOf(badWorkspace), /workspace/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('project cards: propose a new setting card and approve it on the card', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  try {
    const proposed = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Stack', category: 'stack', reason: 'Record the stack', items: [
      { text: 'Use Node.js 20 or newer' }, { text: 'Keep the plugin dependency-free' },
    ] });
    assert.ok(!proposed.isError, textOf(proposed));
    const proposal = proposed.structuredContent.project;
    assert.equal(proposal.kind, 'project');
    assert.equal(proposal.mode, 'proposal');
    assert.equal(proposal.proposalMode, 'new');
    assert.equal(proposal.phase, 'pending');
    assert.equal(proposal.waiting, true);
    assert.equal(proposal.id, 'project-proposal-1');
    assert.equal(proposal.rows.length, 2);
    assert.ok(proposal.rows.every(row => row.op === 'add'));
    assert.match(textOf(proposed), /project-proposal-1/);
    assert.match(textOf(proposed), /END YOUR TURN/);
    assert.equal(fs.existsSync(path.join(ws, 'PROJECT-CARDS.md')), false, 'nothing is written before approval');

    const wrongVersion = await call(ctx, 'project_decision', { id: proposal.id, version: 2, decision: 'approve' });
    assert.equal(wrongVersion.isError, true);
    assert.match(textOf(wrongVersion), /replaced/);

    const approved = await call(ctx, 'project_decision', { id: proposal.id, version: 1, decision: 'approve' });
    assert.ok(!approved.isError, textOf(approved));
    assert.equal(approved.structuredContent.project.phase, 'approved');
    assert.equal(approved.structuredContent.project.result.cardId, 'stack');
    assert.equal(approved.structuredContent.project.result.rev, 1);
    assert.deepEqual(approved.structuredContent.project.result.changes.split(' '), ['+R1', '+R2']);
    const message = approved.structuredContent.message;
    assert.equal(message, '✓ Approved: «Stack» (stack rev 1)');
    assert.ok(!message.includes('[Deep PTC result]'));
    const receipt = approved.structuredContent.receipt;
    assert.equal(receipt.kind, 'project-proposal');
    assert.equal(receipt.event, 'approved');
    assert.equal(receipt.card, 'stack');
    assert.equal(receipt.cardRev, 1);
    assert.equal(receipt.answers.decision, 'approve');

    const file = path.join(ws, 'PROJECT-CARDS.md');
    const parsed = parseDoc(fs.readFileSync(file, 'utf8'));
    const card = parsed.doc.cards.find(row => row.id === 'stack');
    assert.ok(card, 'setting card stack exists');
    assert.equal(card.kind, 'setting');
    assert.equal(card.category, 'stack');
    assert.deepEqual(card.items.map(item => item.id), ['R1', 'R2']);
    assert.equal(card.items[0].text, 'Use Node.js 20 or newer');

    const read = await call(ctx, 'project_cards', { action: 'read', workspace: ws, card: 'stack' });
    assert.ok(!read.isError, textOf(read));
    assert.equal(read.structuredContent.card.rev, 1);
    assert.match(textOf(read), /R1/);
    assert.match(textOf(read), /Node\.js 20/);

    const again = await call(ctx, 'project_decision', { id: proposal.id, version: 1, decision: 'approve' });
    assert.equal(again.isError, true);
    assert.match(textOf(again), /no longer waiting/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('project cards: change, revise, supersede, reject and stale conflicts', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  const file = path.join(ws, 'PROJECT-CARDS.md');
  try {
    const first = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Stack', category: 'stack', items: [{ text: 'Rule one' }, { text: 'Rule two' }] });
    assert.ok(!first.isError, textOf(first));
    const approved = await call(ctx, 'project_decision', { id: 'project-proposal-1', version: 1, decision: 'approve' });
    assert.ok(!approved.isError, textOf(approved));

    const change = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: 'stack', reason: 'Tighten the rules', items: [
      { id: 'R1', text: 'Rule one, tightened' }, { text: 'Rule three' },
    ], remove: ['R2'] });
    assert.ok(!change.isError, textOf(change));
    const proposal = change.structuredContent.project;
    assert.equal(proposal.proposalMode, 'change');
    assert.equal(proposal.cardId, 'stack');
    const ops = proposal.rows.map(row => row.op);
    assert.deepEqual(ops, ['edit', 'remove', 'add']);
    assert.equal(proposal.rows[0].before, 'Rule one');
    assert.equal(proposal.rows[0].after, 'Rule one, tightened');

    const noNote = await call(ctx, 'project_decision', { id: proposal.id, version: 1, decision: 'revise' });
    assert.equal(noNote.isError, true);
    assert.match(textOf(noNote), /Say what should change/);

    const revise = await call(ctx, 'project_decision', { id: proposal.id, version: 1, decision: 'revise', note: 'Keep Rule two' });
    assert.ok(!revise.isError, textOf(revise));
    assert.equal(revise.structuredContent.project.phase, 'returned');
    let receipt = revise.structuredContent.receipt;
    assert.equal(revise.structuredContent.message, '✎ Changes requested: «Stack» (project-proposal-2) — Keep Rule two');
    assert.equal(receipt.kind, 'project-proposal');
    assert.equal(receipt.event, 'revise');
    assert.equal(receipt.answers.note, 'Keep Rule two');
    assert.equal(parseDoc(fs.readFileSync(file, 'utf8')).doc.cards.find(card => card.id === 'stack').rev, 1, 'revise leaves the file unchanged');

    // A new proposal supersedes an older pending one in the same workspace.
    const pendingA = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: 'stack', items: [{ text: 'Rule four' }], remove: ['R2'] });
    assert.ok(!pendingA.isError, textOf(pendingA));
    const idA = pendingA.structuredContent.project.id;
    const pendingB = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Workflow', category: 'workflow', items: [{ text: 'Run the tests before reporting' }] });
    assert.ok(!pendingB.isError, textOf(pendingB));
    const idB = pendingB.structuredContent.project.id;
    assert.notEqual(idA, idB);
    const old = await call(ctx, 'get_project', { id: idA });
    assert.equal(old.structuredContent.project.phase, 'superseded');
    const oldDecision = await call(ctx, 'project_decision', { id: idA, version: 1, decision: 'approve' });
    assert.equal(oldDecision.isError, true);

    const rejected = await call(ctx, 'project_decision', { id: idB, version: 1, decision: 'reject' });
    assert.ok(!rejected.isError, textOf(rejected));
    assert.equal(rejected.structuredContent.project.phase, 'rejected');
    receipt = rejected.structuredContent.receipt;
    assert.equal(rejected.structuredContent.message, '× Rejected: «Workflow» (project-proposal-4)');
    assert.equal(receipt.event, 'rejected');
    assert.equal(parseDoc(fs.readFileSync(file, 'utf8')).doc.cards.some(card => card.id === 'workflow'), false, 'reject leaves the file unchanged');

    // External edit invalidates a pending proposal.
    const stale = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: 'stack', items: [{ text: 'Rule five' }] });
    assert.ok(!stale.isError, textOf(stale));
    const staleId = stale.structuredContent.project.id;
    const external = fs.readFileSync(file, 'utf8').replace('Rule two', 'Rule two edited by hand');
    fs.writeFileSync(file, external, 'utf8');
    const staleDecision = await call(ctx, 'project_decision', { id: staleId, version: 1, decision: 'approve' });
    assert.equal(staleDecision.isError, true);
    assert.match(textOf(staleDecision), /changed/);
    const stillPending = await call(ctx, 'get_project', { id: staleId });
    assert.equal(stillPending.structuredContent.project.phase, 'pending');
    assert.equal(parseDoc(fs.readFileSync(file, 'utf8')).doc.cards.find(card => card.id === 'stack').items.find(item => item.id === 'R2').text, 'Rule two edited by hand');

    const reproposed = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: 'stack', items: [{ text: 'Rule five' }] });
    assert.ok(!reproposed.isError, textOf(reproposed));
    const reproposedId = reproposed.structuredContent.project.id;
    const applied = await call(ctx, 'project_decision', { id: reproposedId, version: 1, decision: 'approve' });
    assert.ok(!applied.isError, textOf(applied));
    const updated = parseDoc(fs.readFileSync(file, 'utf8')).doc.cards.find(card => card.id === 'stack');
    assert.equal(updated.items.find(item => item.id === 'R2').text, 'Rule two edited by hand');
    assert.ok(updated.items.some(item => item.text === 'Rule five'));
    assert.equal(applied.structuredContent.project.result.rev, updated.rev);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('project proposal state persists in the plugin data directory', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  let again;
  try {
    const proposed = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Product rules', category: 'product', items: [{ text: 'Reports stay offline' }] });
    assert.ok(!proposed.isError, textOf(proposed));
    const id = proposed.structuredContent.project.id;
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'projects.json')), 'projects.json exists');
    await ctx.close();
    again = await connect({ dataDir: ctx.dataDir, uiPath: ctx.uiPath });
    const read = await call(again, 'get_project', { id });
    assert.ok(!read.isError, textOf(read));
    assert.equal(read.structuredContent.project.phase, 'pending');
    const approved = await call(again, 'project_decision', { id, version: 1, decision: 'approve' });
    assert.ok(!approved.isError, textOf(approved));
    assert.ok(fs.existsSync(path.join(ws, 'PROJECT-CARDS.md')));
    const readAgain = await call(again, 'project_cards', { action: 'read', workspace: ws });
    assert.equal(readAgain.structuredContent.cards[0].id, 'product-rules');
    assert.equal(readAgain.structuredContent.cards[0].category, 'product');
  } finally {
    if (again) await again.close();
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('project fixes: absolute workspace, blank edit, no-op propose, and reserved slugs', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  try {
    // Reject relative workspace path.
    const rel = await call(ctx, 'project_cards', { action: 'read', workspace: './relative-dir' });
    assert.equal(rel.isError, true);
    assert.match(textOf(rel), /absolute path/);

    // Reject empty new setting card.
    const emptyNew = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Empty', category: 'other', items: [] });
    assert.equal(emptyNew.isError, true);

    // Setting card titled "Features" must not steal the reserved record id "features".
    const reserved = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Features', category: 'product', items: [{ text: 'Keep it local' }] });
    assert.ok(!reserved.isError, textOf(reserved));
    const approved = await call(ctx, 'project_decision', { id: reserved.structuredContent.project.id, version: 1, decision: 'approve' });
    assert.ok(!approved.isError, textOf(approved));
    assert.notEqual(approved.structuredContent.project.result.cardId, 'features');
    const cardId = approved.structuredContent.project.result.cardId;

    // Blank edit text must error instead of silently deleting R1.
    const blankEdit = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: cardId, items: [{ id: 'R1', text: '   ' }] });
    assert.equal(blankEdit.isError, true);
    assert.match(textOf(blankEdit), /text is required/);

    // No-op proposal must be rejected.
    const noop = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, card: cardId, items: [{ id: 'R1', text: 'Keep it local' }] });
    assert.equal(noop.isError, true);
    assert.match(textOf(noop), /Nothing to change/);

    // Record card "features" still gets id "features".
    const feat = await call(ctx, 'project_cards', { action: 'write', workspace: ws, card: 'features', items: [{ text: 'Feature A' }] });
    assert.ok(!feat.isError, textOf(feat));
    assert.equal(feat.structuredContent.card.id, 'features');
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});
