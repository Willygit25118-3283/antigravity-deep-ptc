import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, makeTempDir, UI_URI } from './helpers.mjs';
import { runHook, isReadOnlyCommand } from '../src/hooks/handler.mjs';
import { writeHookConfig, recordHookContext, checkPersistence } from '../src/server/hook-state.mjs';
import { parseDoc } from '../src/server/project-cards.mjs';

const textOf = result => (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
const call = (ctx, name, args) => ctx.client.callTool({ name, arguments: args });
function receiptOf(message) {
  const line = message.split('\n').find(item => item.startsWith('[Deep PTC result] '));
  assert.ok(line, 'message has a [Deep PTC result] line');
  return JSON.parse(line.slice('[Deep PTC result] '.length));
}

test('hooks: PreToolUse gates mutating tools per conversation and PreInvocation injects context once per turn', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('hook-ws-');
  try {
    // Seed a PROJECT-CARDS.md file.
    const rule = await call(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Rules', category: 'conventions', items: [{ text: 'Always run npm test' }] });
    assert.ok(!rule.isError, textOf(rule));
    await call(ctx, 'project_decision', { id: rule.structuredContent.project.id, version: 1, decision: 'approve' });

    // No task yet + strictGate=false -> allow.
    const allowNoTask = runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'edit_file', args: {} } }, ctx.dataDir);
    assert.equal(allowNoTask.decision, 'allow');

    // strictGate=true -> deny mutating, allow read-only.
    writeHookConfig(ctx.dataDir, { strictGate: true });
    const denyStrict = runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'run_command', args: {} } }, ctx.dataDir);
    assert.equal(denyStrict.decision, 'deny');
    const allowRead = runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'read_file', args: {} } }, ctx.dataDir);
    assert.equal(allowRead.decision, 'allow');
    writeHookConfig(ctx.dataDir, { strictGate: false });

    // Draft task in conv-a blocks edit_file in conv-a, NOT in conv-b.
    const filed = await call(ctx, 'task_manage', { action: 'file', conversationId: 'conv-a', workspace: ws, title: 'Hook test', items: [
      { section: 'goal', text: 'Verify hooks' },
      { section: 'acceptance', text: 'Tests pass' },
    ] });
    assert.ok(!filed.isError, textOf(filed));
    const tid = filed.structuredContent.task.id;

    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'write_file', args: {} } }, ctx.dataDir).decision, 'deny');
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-b', workspacePaths: [ws], toolCall: { name: 'write_file', args: {} } }, ctx.dataDir).decision, 'allow');

    // PreInvocation injects task + project cards on invocationNum 0, skips on 1.
    const injected = runHook('pre-invocation', { conversationId: 'conv-a', workspacePaths: [ws], invocationNum: 0 }, ctx.dataDir);
    assert.equal(injected.injectSteps.length, 1);
    const msg = injected.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /Verify hooks/);
    assert.match(msg, /Always run npm test/);
    assert.deepEqual(runHook('pre-invocation', { conversationId: 'conv-a', workspacePaths: [ws], invocationNum: 1 }, ctx.dataDir), {});

    // Confirm task -> allow mutating tools in conv-a.
    await call(ctx, 'task', { action: 'propose', id: tid });
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'run_command', args: {} } }, ctx.dataDir).decision, 'deny');
    await call(ctx, 'task_decision', { id: tid, version: 1, decision: 'confirm' });
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'run_command', args: {} } }, ctx.dataDir).decision, 'allow');

    // Pause -> deny again.
    await call(ctx, 'task_manage', { action: 'pause', id: tid, reason: 'User checking' });
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'edit_file', args: {} } }, ctx.dataDir).decision, 'deny');
    await call(ctx, 'task_manage', { action: 'resume', id: tid });

    // Waiting question card blocks mutating tools in conv-a.
    const q = await call(ctx, 'ask_user', { conversationId: 'conv-a', title: 'Wait', questions: [{ id: 'x', prompt: 'Pick?', type: 'text' }] });
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'edit_file', args: {} } }, ctx.dataDir).decision, 'deny');
    await call(ctx, 'submit_answer', { id: q.structuredContent.card.id, rev: 1, answers: { x: 'ok' } });
    assert.equal(runHook('pre-tool-use', { conversationId: 'conv-a', workspacePaths: [ws], toolCall: { name: 'edit_file', args: {} } }, ctx.dataDir).decision, 'allow');

    // Complete auto-archives to PROJECT-CARDS.md tasks card.
    const done = await call(ctx, 'task_manage', { action: 'complete', id: tid, summary: 'Hooks verified', verdicts: [
      { id: 'G1', pass: true, evidence: 'ran hook tests' },
      { id: 'A1', pass: true, evidence: 'all passed' },
    ] });
    assert.ok(!done.isError, textOf(done));
    assert.ok(done.structuredContent.archived && !done.structuredContent.archived.error, 'archived to PROJECT-CARDS.md');
    const doc = parseDoc(fs.readFileSync(path.join(ws, 'PROJECT-CARDS.md'), 'utf8')).doc;
    const tasksCard = doc.cards.find(c => c.kind === 'tasks');
    assert.ok(tasksCard, 'tasks record card created');
    assert.equal(tasksCard.items[0].status, 'done');
    assert.match(tasksCard.items[0].text, /Hook test — Hooks verified/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('non-UI bookkeeping tools, scrollable:false, and board entrypoints', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('board-ws-');
  try {
    const { tools } = await ctx.client.listTools();
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));
    assert.ok(byName.task_manage, 'task_manage exists');
    assert.equal(byName.task_manage._meta?.ui?.resourceUri, undefined, 'task_manage spawns no iframe');
    assert.ok(byName.project_manage, 'project_manage exists');
    assert.equal(byName.project_manage._meta?.ui?.resourceUri, undefined, 'project_manage spawns no iframe');
    assert.ok(byName.open_board, 'open_board exists');
    const eps = byName.open_board._meta?.['com.google.antigravity/ui']?.entrypoints ?? [];
    assert.ok(eps.some(e => e.type === 'aux_pane' && e.hideFloatingComposer === true), 'aux_pane entrypoint with hideFloatingComposer');
    assert.ok(eps.some(e => e.type === 'global'), 'global entrypoint');
    assert.deepEqual(byName.board_state._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.board_set_config._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.board_delete_task._meta?.ui?.visibility, ['app']);

    const cardRes = await ctx.client.readResource({ uri: UI_URI });
    assert.equal(cardRes.contents[0]._meta?.['com.google.antigravity/ui']?.scrollable, false);

    // open_board works with empty args {} (entrypoint launch contract).
    const opened = await call(ctx, 'open_board', {});
    assert.ok(!opened.isError, textOf(opened));
    assert.equal(opened.structuredContent.board.kind, 'board');

    // Update config through board_set_config and delete task through board_delete_task.
    const cfg = await call(ctx, 'board_set_config', { strictGate: true });
    assert.equal(cfg.structuredContent.config.strictGate, true);
    const created = await call(ctx, 'task_manage', { action: 'file', workspace: ws, title: 'Stale draft', items: [{ section: 'goal', text: 'x' }, { section: 'acceptance', text: 'y' }] });
    const tid = created.structuredContent.task.id;
    const del = await call(ctx, 'board_delete_task', { id: tid });
    assert.equal(del.structuredContent.ok, true);
    const state = await call(ctx, 'board_state', { workspace: ws });
    assert.equal(state.structuredContent.board.tasks.length, 0);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('batch 2: per-item feedback guard, selective adjust rows, and host shutdown guard', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('b2-ws-');
  try {
    const filed = await call(ctx, 'task_manage', { action: 'file', workspace: ws, title: 'Feedback task', items: [
      { section: 'goal', text: 'Goal one' },
      { section: 'acceptance', text: 'Accept one' },
      { section: 'constraint', text: 'Constraint one' },
    ] });
    const tid = filed.structuredContent.task.id;
    await call(ctx, 'task', { action: 'propose', id: tid });

    // Revise with per-item feedback only (no overall note required).
    const rev = await call(ctx, 'task_decision', { id: tid, version: 1, decision: 'revise', itemNotes: { G1: 'Be more specific' } });
    assert.ok(!rev.isError, textOf(rev));
    assert.deepEqual(receiptOf(rev.structuredContent.message).answers.notes, { G1: 'Be more specific' });

    // Re-proposing before addressing G1 is blocked.
    const blocked = await call(ctx, 'task', { action: 'propose', id: tid });
    assert.equal(blocked.isError, true);
    assert.match(textOf(blocked), /G1: Be more specific/);

    // Updating G1 clears feedback and unblocks propose.
    await call(ctx, 'task_manage', { action: 'file', id: tid, items: [{ id: 'G1', text: 'Goal one, tightened' }] });
    const reproposed = await call(ctx, 'task', { action: 'propose', id: tid });
    assert.ok(!reproposed.isError, textOf(reproposed));
    await call(ctx, 'task_decision', { id: tid, version: 1, decision: 'confirm' });

    // Selective row acceptance on adjust.
    await call(ctx, 'task', { action: 'adjust', id: tid, rows: [
      { op: 'edit', id: 'G1', text: 'Updated goal' },
      { op: 'add', section: 'context', text: 'Extra context' },
    ] });
    const partial = await call(ctx, 'task_decision', { id: tid, version: 2, decision: 'confirm', acceptedIndices: [1] });
    assert.ok(!partial.isError, textOf(partial));
    assert.equal(partial.structuredContent.task.items.find(i => i.id === 'G1').text, 'Goal one, tightened', 'unchecked edit was skipped');
    assert.ok(partial.structuredContent.task.items.some(i => i.text === 'Extra context'), 'checked add was applied');
    assert.deepEqual(receiptOf(partial.structuredContent.message).answers.skipped, ['G1']);

    // Host shutdown guard refuses confirm.
    const shut = await call(ctx, 'task_manage', { action: 'file', new: true, title: 'Restart host', requiresHostShutdown: true, items: [
      { section: 'goal', text: 'Restart Antigravity' },
      { section: 'acceptance', text: 'Restarted' },
    ] });
    const sid = shut.structuredContent.task.id;
    const sp = await call(ctx, 'task', { action: 'propose', id: sid });
    assert.equal(sp.structuredContent.task.requiresHostShutdown, true);
    const badConfirm = await call(ctx, 'task_decision', { id: sid, version: 1, decision: 'confirm' });
    assert.equal(badConfirm.isError, true);
    assert.match(textOf(badConfirm), /closing or restarting/);
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

test('read-only tool annotations are exposed for Auto mode', async () => {
  const ctx = await connect();
  try {
    const { tools } = await ctx.client.listTools();
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));
    for (const name of ['open_board', 'board_state', 'get_card', 'get_task', 'get_project']) {
      assert.deepEqual(byName[name].annotations, {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      }, name + ' has read-only annotations');
    }
    for (const name of ['ask_user', 'ui_card', 'task', 'task_manage', 'project_cards', 'project_manage', 'board_set_config', 'board_delete_task']) {
      assert.equal(byName[name].annotations?.readOnlyHint, undefined, name + ' is not marked read-only');
    }
  } finally {
    await ctx.close();
    await ctx.cleanup();
  }
});

test('persistence health warning and quiet hook-context write failures', async () => {
  const tmpDir = await makeTempDir('persist-block-');
  const blockingFile = path.join(tmpDir, 'not-a-dir');
  fs.writeFileSync(blockingFile, 'blocker', 'utf8');
  const htmlPath = path.join(tmpDir, 'ui.html');
  fs.writeFileSync(htmlPath, '<!doctype html><html><body>stub</body></html>', 'utf8');

  const okProbe = checkPersistence(tmpDir);
  assert.equal(okProbe.ok, true);
  const badProbe = checkPersistence(blockingFile);
  assert.equal(badProbe.ok, false);
  assert.ok(badProbe.code, 'reports filesystem error code');

  // recordHookContext must not spam stderr when dataDir is unwritable.
  const logged = [];
  const origErr = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  let ctx;
  try {
    recordHookContext(blockingFile, { conversationId: 'conv-quiet', workspacePaths: [tmpDir] });
    assert.equal(logged.length, 0, 'hook-context write failure stays quiet');

    ctx = await connect({ dataDir: blockingFile, uiPath: htmlPath });
    const opened = await call(ctx, 'open_board', {});
    assert.ok(!opened.isError, textOf(opened));
    assert.equal(opened.structuredContent.board.persistence.ok, false);
    assert.equal(opened.structuredContent.board.persistence.dataDir, blockingFile);

    const state = await call(ctx, 'board_state', {});
    assert.equal(state.structuredContent.board.persistence.ok, false);

    // board_set_config must fail cleanly instead of claiming Settings saved.
    const cfg = await call(ctx, 'board_set_config', { strictGate: true });
    assert.equal(cfg.isError, true);
    assert.match(textOf(cfg), /Could not save hook settings/);

    // Repeated store persist failures log once per distinct error.
    logged.length = 0;
    await call(ctx, 'task_manage', { action: 'file', title: 'One', items: [{ section: 'goal', text: 'g' }, { section: 'acceptance', text: 'a' }] });
    await call(ctx, 'task_manage', { action: 'file', new: true, title: 'Two', items: [{ section: 'goal', text: 'g' }, { section: 'acceptance', text: 'a' }] });
    const taskErrs = logged.filter(line => line.includes('tasks persist failed'));
    assert.equal(taskErrs.length, 1, 'repeated identical task persist error logged only once');
  } finally {
    console.error = origErr;
    await ctx?.close();
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('PreToolUse allows read-only run_command and blocks mutating, chained, redirected, or ambiguous commands', async () => {
  const ctx = await connect();
  const ws = await makeTempDir('ro-cmd-');
  try {
    writeHookConfig(ctx.dataDir, { strictGate: true });
    const decide = CommandLine => runHook('pre-tool-use', {
      conversationId: 'conv-ro',
      workspacePaths: [ws],
      toolCall: { name: 'run_command', args: { CommandLine } },
    }, ctx.dataDir).decision;

    const allowed = [
      'git status',
      'git status --short',
      'git diff --stat',
      'git log -n 5 --oneline',
      'git --no-pager show HEAD',
      'git -C "C:\\some\\repo" status',
      'git branch --show-current',
      'git branch -a',
      'git tag -l',
      'git remote -v',
      'git config --get user.name',
      'agy --version',
      'agy plugin list',
      'agy plugin validate plugin --strict',
      'node --version',
      'npm -v',
      'Get-ChildItem -Path "src"',
      'Get-ChildItem | Select-Object Name',
      'Get-Content README.md',
      'Select-String -Pattern "foo" -Path "src/server/server.mjs"',
      'Test-Path plugin/plugin.json',
      'dir',
      'pwd',
      'echo hello',
    ];
    for (const cmd of allowed) {
      assert.equal(isReadOnlyCommand(cmd), true, 'expected read-only: ' + cmd);
      assert.equal(decide(cmd), 'allow', 'expected allow: ' + cmd);
    }

    const denied = [
      '',
      'npm install',
      'npm run build',
      'node scripts/build.mjs',
      'node -e "console.log(1)"',
      'git commit -m "x"',
      'git push origin main',
      'git checkout main',
      'git branch new-branch',
      'git branch -D old-branch',
      'git tag v1.0.0',
      'git tag -d v1.0.0',
      'git config user.name attacker',
      'git config --unset user.name',
      'git -c core.pager=calc status',
      'git diff --output=patch.txt',
      'rg --pre=sh foo',
      'agy plugin install foo',
      'echo hello > out.txt',
      'Get-Content a.txt | Out-File b.txt',
      'git status; Remove-Item foo',
      'git status && whoami',
      'git status || whoami',
      'echo $(whoami)',
      'echo `n',
      'Where-Object { Remove-Item $_ }',
      'Remove-Item foo',
      '.\\evil\\git.exe status',
      'Set-Content foo bar',
      'git status\nwhoami',
      'echo (whoami)',
    ];
    for (const cmd of denied) {
      assert.equal(isReadOnlyCommand(cmd), false, 'expected mutating/unsafe: ' + cmd);
      assert.equal(decide(cmd), 'deny', 'expected deny: ' + cmd);
    }
  } finally {
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});
