// MCP registration for Deep PTC task cards (ported from the DSH task tool, MIT).
import { fromJsonSchema } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import {
  TASK_ACTIONS, fileTask, proposeTask, keepTask, adjustTask, progressTask, completeTask,
  pauseTask, resumeTask, applyTaskDecision, taskSnapshot, taskSummary, taskLines, checklistLines, itemCounts,
} from './tasks.mjs';
import { writeRecordCard } from './project-store.mjs';
import { readHookContext, resolveConversationWorkspace } from './hook-state.mjs';

const BOOKKEEPING_ACTIONS = ['file', 'progress', 'read', 'list', 'complete', 'pause', 'resume'];

export function registerTaskTools({
  server, tasks, projects, dataDir, ok, fail, askUserCard, cardUri, appOnly, questionSchema, uiAvailable = () => true, readOnlyAnnotations,
}) {
  const taskQuestionSchema = {
    ...questionSchema,
    items: { ...questionSchema.items, properties: { ...questionSchema.items.properties,
      group: { type: 'string', enum: ['goal', 'detail', 'requirement'], description: 'goal, detail (default) or requirement.' },
    } },
  };
  const item = {
    type: 'object', additionalProperties: false, required: ['text'], properties: {
      id: { type: 'string', description: 'file: an existing draft item (G1, C2, ...) to reword; omit for a new item.' },
      section: { type: 'string', enum: ['goal', 'constraint', 'acceptance', 'context'], description: 'New items: goal, constraint, acceptance or context.' },
      text: { type: 'string', description: 'One self-contained fact in the user language.' },
      quote: { type: 'string', description: 'The user words this item restates, copied exactly.' },
      inferred: { type: 'boolean', description: 'true for an implicit need the user did not state; no quote.' },
    },
  };
  const TASK_PROPERTIES = {
    id: { type: 'string', description: 'Task id from a previous call (e.g. task-1). Omit to use the active task; file creates a new task when none is active.' },
    conversationId: { type: 'string', description: 'Optional conversation id for scoping tasks across parallel chats (auto-detected from hooks when available).' },
    workspace: { type: 'string', description: 'Optional absolute workspace folder path for auto-archiving closed tasks to PROJECT-CARDS.md.' },
    new: { type: 'boolean', description: 'file: true to start a brand-new task even when another task is active.' },
    all: { type: 'boolean', description: 'list: true to list tasks across all conversations.' },
    title: { type: 'string', description: 'ask, propose, keep, adjust: the card title. complete: the task in one line.' },
    subtitle: { type: 'string', description: 'ask: one line of context.' },
    questions: taskQuestionSchema,
    items: { type: 'array', items: item, description: 'file: draft items, each one self-contained fact.' },
    remove: { type: 'array', items: { type: 'string' }, description: 'file: draft item ids no longer wanted.' },
    resolveFeedback: { type: 'boolean', description: 'file: true to mark pending revision feedback as addressed.' },
    requiresHostShutdown: { type: 'boolean', description: 'Set true if completing the task requires closing or restarting the active Antigravity host.' },
    note: { type: 'string', description: 'propose, keep: one line the card shows under the items.' },
    reason: { type: 'string', description: 'adjust: why the card should change. pause: what the user asked to wait for.' },
    blocked: { type: 'boolean', description: 'adjust: true when you cannot do what an item asks.' },
    rows: { type: 'array', description: 'adjust: 1-40 rows. Set op=drop as the only row to propose giving the task up.', items: {
      type: 'object', additionalProperties: false, required: ['op'], properties: {
        op: { type: 'string', enum: ['add', 'edit', 'remove', 'drop'] },
        id: { type: 'string', description: 'edit, remove: the item.' },
        section: { type: 'string', enum: ['goal', 'constraint', 'acceptance', 'context'], description: 'add: the section.' },
        text: { type: 'string', description: 'add, edit: the new wording.' },
        because: { type: 'string', description: 'Why; the card shows it.' },
      },
    } },
    done: { type: 'array', description: 'progress: finished goals or acceptance checks.', items: {
      type: 'object', additionalProperties: false, required: ['id'], properties: {
        id: { type: 'string' }, evidence: { type: 'string', description: 'How you verified it.' },
      },
    } },
    verdicts: { type: 'array', description: 'complete: one verdict per goal and acceptance item.', items: {
      type: 'object', additionalProperties: false, required: ['id', 'pass'], properties: {
        id: { type: 'string' }, pass: { type: 'boolean' }, evidence: { type: 'string' },
      },
    } },
    summary: { type: 'string', description: 'complete: the outcome in one line.' },
  };
  const TASK_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: TASK_ACTIONS, description: 'The task-card action.' },
      ...TASK_PROPERTIES,
    },
  };
  const MANAGE_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: BOOKKEEPING_ACTIONS, description: 'Non-UI task bookkeeping action (no inline card iframe spawned).' },
      ...TASK_PROPERTIES,
    },
  };
  const DECISION_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['id', 'version', 'decision'], properties: {
      id: { type: 'string' }, version: { type: 'integer' },
      decision: { type: 'string', enum: ['confirm', 'revise', 'cancel', 'reject'] },
      note: { type: 'string' },
      itemNotes: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional per-item revision notes keyed by item id (G1, C1, ...).' },
      acceptedIndices: { type: 'array', items: { type: 'integer' }, description: 'adjust: indices of rows to apply when confirming a subset.' },
    },
  };
  const GET_SCHEMA = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } };

  const resolveConvId = (args, extra) => {
    if (typeof args?.conversationId === 'string' && args.conversationId.trim()) return args.conversationId.trim();
    const metaId = extra?._meta?.conversationId;
    if (typeof metaId === 'string' && metaId.trim()) return metaId.trim();
    if (dataDir) {
      const ctx = readHookContext(dataDir);
      if (ctx.lastConversationId) return ctx.lastConversationId;
    }
    return undefined;
  };

  const resolveWorkspaceForTask = (args, task, convId) => {
    if (typeof args?.workspace === 'string' && args.workspace.trim()) return args.workspace.trim();
    if (task?.workspace) return task.workspace;
    if (dataDir && convId) {
      const ws = resolveConversationWorkspace(dataDir, convId);
      if (ws) return ws;
    }
    if (process.env.DEEP_PTC_WORKSPACE) return process.env.DEEP_PTC_WORKSPACE;
    return undefined;
  };

  const autoArchiveTask = (task, { status, summary, title, workspace }) => {
    if (!projects || !workspace) return null;
    try {
      const date = new Date().toISOString().slice(0, 10);
      const label = (title || task.title || task.id).trim();
      const line = `${label}${summary ? ' — ' + summary.trim() : ''} (${task.id}, ${date})`;
      const res = writeRecordCard(projects, workspace, {
        card: 'tasks', mode: 'append', items: [{ text: line, status }],
      });
      const archived = { path: res.file.path, cardId: res.card.id, rev: res.card.rev, status };
      task.archived = archived;
      tasks.save(task);
      return archived;
    } catch (error) {
      return { error: error.message };
    }
  };

  const renderTaskText = (task) => {
    const p = task.proposal;
    const title = p?.title || task.title || 'Task card';
    const lines = [`Task ${task.id} v${p?.version ?? task.version} (${p?.mode ?? task.phase}) «${title}»`];
    if (p?.requiresHostShutdown) lines.push('WARNING: This task requires closing or restarting the active host and cannot be confirmed.');
    if (p?.note) lines.push(p.note);
    if (p?.reason) lines.push('Reason: ' + p.reason);
    if (p?.blocked) lines.push('Blocked: the agent cannot meet part of this task as written.');
    if (p?.drop) lines.push('Proposal: give up this task.');
    if (Array.isArray(p?.changes) && p.changes.length) {
      lines.push('Proposed changes:');
      for (const change of p.changes) {
        const because = change.because ? ' — ' + change.because : '';
        if (change.op === 'add') lines.push(`+ ${change.id} ${change.after ?? ''}${because}`);
        else if (change.op === 'edit') lines.push(`~ ${change.id}: ${change.before ?? ''} → ${change.after ?? ''}${because}`);
        else if (change.op === 'remove') lines.push(`− ${change.id}: ${change.before ?? ''}${because}`);
        else if (change.op === 'drop') lines.push(`drop: Give up this task${because}`);
      }
    }
    const items = taskLines(task);
    if (items.length) lines.push(...items);
    return lines.join('\n');
  };

  const waitingText = (task, kind, version) => {
    const title = task.proposal?.title || task.title || 'Task card';
    if (!uiAvailable()) {
      return `[Deep PTC] This host cannot render the task card, so task ${task.id} v${version} is NOT confirmed. Present this task card as plain text and ask the user to confirm it in the Antigravity App. Do not treat a chat message as confirmation or start work:\n\n${renderTaskText(task)}`;
    }
    return `[Deep PTC] Task card ${task.id} v${version} «${title}» (${kind}-${version}) is posted inline and waits for the user. END YOUR TURN now without starting work or changing anything. The user's click will arrive as a compact one-line message (e.g. "✓ Confirmed: «${title}» (${task.id} v${version})"). Wait for it. If the user writes in chat instead, use task action=keep when the scope is unchanged or task action=adjust when it changed; never confirm for the user.`;
  };

  const executeTask = async (args, extra) => {
    try {
      const action = args.action;
      const convId = resolveConvId(args, extra);
      if (action === 'ask') {
        return askUserCard({ title: args.title, subtitle: args.subtitle, questions: args.questions, conversationId: convId }, 'task ask');
      }
      if (action === 'list') {
        const showAll = args.all === true || !convId;
        const list = tasks.all()
          .filter(entry => showAll || !entry.conversationId || entry.conversationId === convId)
          .slice()
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        if (!list.length) return ok('[Deep PTC] No task cards yet.', { tasks: [] });
        const summaries = list.map(entry => ({
          id: entry.id, title: entry.proposal?.title || entry.title || 'Untitled task',
          phase: entry.phase, version: entry.proposal?.version ?? entry.version,
          ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
          ...(entry.workspace ? { workspace: entry.workspace } : {}),
          updatedAt: entry.updatedAt,
        }));
        const lines = summaries.map(row => `- ${row.id} [${row.phase} v${row.version}] «${row.title}»`);
        return ok(`[Deep PTC] Tasks (${summaries.length}):\n${lines.join('\n')}`, { tasks: summaries });
      }
      let task;
      if (action === 'file' && args.new === true) {
        if (typeof args.id === 'string') return fail('file: omit id when new is true');
        const ws = resolveWorkspaceForTask(args, undefined, convId);
        task = tasks.create({ title: typeof args.title === 'string' ? args.title : '', conversationId: convId, workspace: ws });
      } else if (typeof args.id === 'string') {
        task = tasks.get(args.id);
        if (!task) return fail('Unknown task id');
      } else {
        task = tasks.findActive({ conversationId: convId });
      }
      if (!task) {
        if (action === 'file') {
          const ws = resolveWorkspaceForTask(args, undefined, convId);
          task = tasks.create({ title: typeof args.title === 'string' ? args.title : '', conversationId: convId, workspace: ws });
        } else {
          return fail('There is no active task card. File the items with task_manage action=file (or task action=file) first.');
        }
      }
      if (action === 'file') {
        const ws = resolveWorkspaceForTask(args, task, convId);
        const result = fileTask(tasks, task, { ...args, ...(ws && !task.workspace ? { workspace: ws } : {}) });
        const changed = [...result.added.map(id => '+' + id), ...result.edited.map(id => '~' + id), ...result.removed.map(id => '-' + id)].join(' ') || 'none';
        const counts = itemCounts(task.items);
        const missing = counts.goal === 0 ? ' The draft needs at least one goal.' : counts.acceptance === 0 ? ' The draft has no acceptance check; add how the user will know it is done.' : '';
        const fbNote = task.pendingFeedback ? ' Pending revision feedback remains; update those items or pass resolveFeedback: true.' : '';
        return ok(`[Deep PTC] Task ${task.id} draft updated (${changed}). ${taskSummary(task)}.${missing}${fbNote} Next: call task action=propose when the draft is complete; do not start work before the user confirms.`, { task: taskSnapshot(task) });
      }
      if (action === 'propose') {
        const ws = resolveWorkspaceForTask(args, task, convId);
        proposeTask(tasks, task, { ...args, ...(ws && !task.workspace ? { workspace: ws } : {}) });
        return ok(waitingText(task, 'task-confirm', task.proposal.version), { task: taskSnapshot(task) });
      }
      if (action === 'keep') {
        keepTask(tasks, task, args);
        return ok(waitingText(task, 'task-confirm', task.proposal.version), { task: taskSnapshot(task) });
      }
      if (action === 'adjust') {
        adjustTask(tasks, task, args);
        const p = task.proposal;
        return ok(waitingText(task, 'task-adjust', p.version), { task: taskSnapshot(task) });
      }
      if (action === 'progress') {
        const result = progressTask(tasks, task, args.done);
        const open = result.open.length ? 'Still open: ' + result.open.join(', ') + '. Next: continue with the open items.' : 'Every goal and acceptance check is marked. Verify the whole result, then call task_manage action=complete for the checklist.';
        return ok(`[Deep PTC] Progress recorded for task ${task.id}: ${result.marked.join(', ')}. ${open}`, { task: taskSnapshot(task) });
      }
      if (action === 'read') {
        const lines = taskLines(task);
        const label = task.phase === 'pending' && task.proposal ? 'pending (' + task.proposal.mode + ' v' + task.proposal.version + ')' : task.phase + ' v' + task.version;
        const extraLine = task.phase === 'pending' ? ' Waiting for the user to confirm; do not start work.' : task.phase === 'confirmed' ? ' Confirmed; work on the open items.' : task.phase === 'paused' ? ' Paused; wait for the user and then resume.' : '';
        return ok(`[Deep PTC] Task ${task.id} ${label} «${task.title || 'Task card'}». ${taskSummary(task)}.${extraLine}\n${lines.join('\n') || '(no items yet)'}`, { task: taskSnapshot(task) });
      }
      if (action === 'complete') {
        const result = completeTask(tasks, task, args.verdicts, { summary: args.summary, title: args.title });
        if (!result.done) {
          return ok(`[Deep PTC] Completion checklist for task ${task.id}:\n${checklistLines(task).join('\n')}\nCall task_manage action=complete again with one verdict {id, pass, evidence} per goal and acceptance item; only a pass with evidence for every item closes the task.`, { task: taskSnapshot(task) });
        }
        const ws = resolveWorkspaceForTask(args, task, convId);
        const archived = autoArchiveTask(task, { status: 'done', summary: args.summary, title: args.title, workspace: ws });
        const archiveNote = archived && !archived.error
          ? ` Archived to ${archived.path} (${archived.cardId} rev ${archived.rev}).`
          : archived?.error ? ` Auto-archive skipped: ${archived.error}.` : '';
        return ok(`[Deep PTC] Task ${task.id} completed and closed at v${task.version}.${archiveNote} Report the result to the user.`, { task: taskSnapshot(task), ...(archived ? { archived } : {}) });
      }
      if (action === 'pause') {
        pauseTask(tasks, task, args.reason);
        return ok(`[Deep PTC] Task ${task.id} paused: ${task.pauseReason}. Execution is on hold. Acknowledge in one line and end your turn; only the user resumes it. After the user writes again, call task_manage action=resume before continuing.`, { task: taskSnapshot(task) });
      }
      if (action === 'resume') {
        resumeTask(tasks, task);
        return ok(`[Deep PTC] Task ${task.id} resumed at v${task.version}. Continue the confirmed work.`, { task: taskSnapshot(task) });
      }
      return fail('action: use ' + TASK_ACTIONS.join(', '));
    } catch (error) {
      return fail(error.message);
    }
  };

  registerAppTool(server, 'task', {
    title: 'Deep PTC task card',
    description: 'Post interactive Deep PTC task cards (ask, propose, keep, adjust) in the conversation. Also supports bookkeeping actions (file, progress, read, list, complete, pause, resume), though prefer task_manage for bookkeeping so no extra inline card frame is spawned. Load the deep-ptc-task-cards skill for the exact workflow and allowed states.',
    inputSchema: fromJsonSchema(TASK_SCHEMA),
    _meta: { ui: { resourceUri: cardUri } },
  }, executeTask);

  // Non-UI companion tool: identical bookkeeping logic without spawning an inline MCP App iframe.
  server.registerTool('task_manage', {
    title: 'Manage Deep PTC task state',
    description: 'Bookkeeping for Deep PTC task cards without spawning an inline card iframe: file (draft items, new:true for a fresh task), progress (mark checks with evidence), read, list, complete (checklist and verdicts; auto-archives to PROJECT-CARDS.md when workspace is known), pause, resume. Use the task tool when posting a card (ask, propose, keep, adjust).',
    inputSchema: fromJsonSchema(MANAGE_SCHEMA),
  }, executeTask);

  registerAppTool(server, 'task_decision', {
    title: 'Record a task card decision',
    description: 'Record the user confirm/revise/cancel/reject decision on a pending task card (with optional per-item notes and selective row indices for adjustments) and return the message to send to the conversation. App-only helper for the task card view.',
    inputSchema: fromJsonSchema(DECISION_SCHEMA),
    _meta: appOnly,
  }, async (args) => {
    try {
      if (typeof args?.id !== 'string' || !Number.isSafeInteger(args?.version) || typeof args?.decision !== 'string') return fail('id, version and decision are required');
      const result = applyTaskDecision(tasks, {
        id: args.id, version: args.version, decision: args.decision,
        note: args.note, itemNotes: args.itemNotes, acceptedIndices: args.acceptedIndices,
      });
      // Auto-archive dropped/cancelled tasks when a workspace is known.
      let archived = null;
      if (result.task.phase === 'dropped') {
        const ws = resolveWorkspaceForTask({}, result.task, result.task.conversationId);
        archived = autoArchiveTask(result.task, { status: 'dropped', summary: args.note || result.event, title: result.task.title, workspace: ws });
      }
      return ok('Task decision recorded.', { ok: true, task: taskSnapshot(result.task), message: result.message, receipt: result.receipt, ...(archived ? { archived } : {}) });
    } catch (error) {
      return fail(error.message);
    }
  });

  registerAppTool(server, 'get_task', {
    title: 'Read a Deep PTC task card state',
    description: 'Return the current state of one Deep PTC task card. App-only helper for the task card view.',
    inputSchema: fromJsonSchema(GET_SCHEMA),
    annotations: readOnlyAnnotations,
    _meta: appOnly,
  }, async (args) => {
    if (typeof args?.id !== 'string') return fail('id: required');
    const task = tasks.get(args.id);
    if (!task) return fail('Unknown task id');
    const snapshot = taskSnapshot(task);
    return ok(JSON.stringify(snapshot), { task: snapshot });
  });
}
