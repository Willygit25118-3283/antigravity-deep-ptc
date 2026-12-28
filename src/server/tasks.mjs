// Task cards for Google Antigravity, adapted from DSH Deep PTC tasks (dsh-deep-ptc-mode 2.9.1, MIT).
// The host-side ledger is replaced by this plugin server and the card UI; all state lives in tasks.json.

import fs from 'node:fs';
import path from 'node:path';
import { quote, withReceipt } from './messages.mjs';

export const TASK_ACTIONS = ['ask', 'file', 'propose', 'keep', 'adjust', 'progress', 'read', 'list', 'complete', 'pause', 'resume'];
export const TASK_SECTIONS = ['goal', 'constraint', 'acceptance', 'context'];
export const TASK_ITEM_PREFIX = { goal: 'G', constraint: 'C', acceptance: 'A', context: 'K' };
const ITEM_ID = /^[GCAK][1-9]\d{0,2}$/u;
const MAX_TITLE = 120;
const MAX_ITEM = 600;
const MAX_ITEMS = 200;
const MAX_ROWS = 40;
const MAX_NOTE = 600;
const MAX_EVIDENCE = 400;

const text = value => typeof value === 'string' ? value.trim() : '';
const clip = (value, max) => text(value).slice(0, max);
const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function itemCounts(items) {
  const counts = { goal: 0, constraint: 0, acceptance: 0, context: 0 };
  for (const item of items) { if (Object.hasOwn(counts, item.section)) counts[item.section] += 1; }
  return counts;
}

function itemsOf(task) {
  return task.phase === 'pending' && task.proposal ? task.proposal.items : task.items;
}

export function checklistItems(task) {
  return itemsOf(task).filter(item => item.section === 'goal' || item.section === 'acceptance');
}

export function openChecks(task) {
  return checklistItems(task).filter(item => !item.done);
}

export function taskSummary(task) {
  const counts = itemCounts(itemsOf(task));
  return counts.goal + ' goal(s), ' + counts.acceptance + ' acceptance check(s), ' + counts.constraint + ' constraint(s), ' + counts.context + ' context item(s)';
}

export function taskLines(task) {
  return itemsOf(task).map(item => item.id + ': ' + item.text + (item.section === 'goal' || item.section === 'acceptance' ? ' [' + item.section + (item.done ? ', done: ' + (item.evidence || '') : ', open') + ']' : ' [' + item.section + ']') + (item.inferred ? ' (inferred)' : ''));
}

export function checklistLines(task) {
  return checklistItems(task).map(item => item.id + ': ' + item.text + (item.done ? ' [done: ' + (item.evidence || '') + ']' : ' [open]'));
}

export function taskSnapshot(task) {
  if (task.phase === 'pending' && task.proposal) {
    const p = task.proposal;
    return {
      kind: 'task', id: task.id, title: p.title, version: p.version, phase: 'pending', mode: p.mode,
      items: clone(p.items), changes: p.changes ? clone(p.changes) : [],
      waiting: true, ...(p.drop ? { drop: true } : {}), ...(p.blocked ? { blocked: true } : {}),
      ...(p.requiresHostShutdown ? { requiresHostShutdown: true } : {}),
      ...(p.note ? { note: p.note } : {}), ...(p.reason ? { reason: p.reason } : {}),
      ...(task.conversationId ? { conversationId: task.conversationId } : {}),
      ...(task.workspace ? { workspace: task.workspace } : {}),
      ...(task.pendingFeedback ? { pendingFeedback: clone(task.pendingFeedback) } : {}),
      createdAt: task.createdAt, updatedAt: task.updatedAt,
    };
  }
  return {
    kind: 'task', id: task.id, title: task.title || (task.phase === 'draft' ? 'Draft task' : 'Task card'),
    version: task.version, phase: task.phase, items: clone(task.items), waiting: false,
    ...(task.requiresHostShutdown ? { requiresHostShutdown: true } : {}),
    ...(task.completion ? { completion: clone(task.completion) } : {}),
    ...(task.pauseReason ? { pauseReason: task.pauseReason } : {}),
    ...(task.conversationId ? { conversationId: task.conversationId } : {}),
    ...(task.workspace ? { workspace: task.workspace } : {}),
    ...(task.pendingFeedback ? { pendingFeedback: clone(task.pendingFeedback) } : {}),
    ...(task.archived ? { archived: clone(task.archived) } : {}),
    createdAt: task.createdAt, updatedAt: task.updatedAt,
  };
}

export class TaskStore {
  constructor({ dataDir } = {}) {
    this.dataDir = dataDir ?? null;
    this.file = this.dataDir ? path.join(this.dataDir, 'tasks.json') : null;
    this.state = { version: 1, seq: 0, tasks: {} };
    this.lastPersistError = null;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && parsed.tasks && typeof parsed.tasks === 'object') {
        this.state = { version: 1, seq: Number.isSafeInteger(parsed.seq) ? parsed.seq : 0, tasks: parsed.tasks };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[deep-ptc] tasks load failed: ' + error.message);
    }
  }

  persist() {
    if (!this.file) return { ok: true, memoryOnly: true };
    const tmp = this.file + '.' + process.pid + '.tmp';
    let wroteTmp = false;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
      wroteTmp = true;
      fs.renameSync(tmp, this.file);
      this.lastPersistError = null;
      return { ok: true };
    } catch (error) {
      if (wroteTmp) {
        try { fs.unlinkSync(tmp); } catch { /* ignore cleanup failure */ }
      }
      const code = typeof error?.code === 'string' ? error.code : '';
      const message = error?.message ?? String(error);
      const key = `${code}:${message}`;
      if (!this.lastPersistError || this.lastPersistError.key !== key) {
        console.error('[deep-ptc] tasks persist failed: ' + message);
      }
      this.lastPersistError = { key, file: path.basename(this.file), code, error: message, at: Date.now() };
      return { ok: false, code, error: message };
    }
  }

  nextId() {
    let id;
    do { this.state.seq += 1; id = 'task-' + this.state.seq; } while (this.state.tasks[id] !== undefined);
    return id;
  }

  get(id) { return this.state.tasks[id]; }
  all() { return Object.values(this.state.tasks); }

  create({ title = '', conversationId, workspace } = {}) {
    const now = Date.now();
    const task = {
      id: this.nextId(), title: clip(title, MAX_TITLE), version: 0, phase: 'draft', items: [],
      counters: { G: 1, C: 1, A: 1, K: 1 }, proposal: null,
      ...(typeof conversationId === 'string' && conversationId ? { conversationId } : {}),
      ...(typeof workspace === 'string' && workspace ? { workspace } : {}),
      createdAt: now, updatedAt: now,
    };
    this.state.tasks[task.id] = task;
    this.persist();
    return task;
  }

  delete(id) {
    if (!this.state.tasks[id]) return false;
    delete this.state.tasks[id];
    this.persist();
    return true;
  }

  save(task) { task.updatedAt = Date.now(); this.persist(); return task; }

  findActive({ conversationId } = {}) {
    const active = this.all().filter(task => {
      if (!['draft', 'pending', 'confirmed', 'paused'].includes(task.phase)) return false;
      if (conversationId && task.conversationId && task.conversationId !== conversationId) return false;
      return true;
    });
    if (active.length === 0) return undefined;
    // Prefer exact conversation match over unscoped legacy tasks.
    active.sort((a, b) => {
      const aMatch = conversationId && a.conversationId === conversationId ? 1 : 0;
      const bMatch = conversationId && b.conversationId === conversationId ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return active[0];
  }
}

function newItem(work, { section, text: body, quote: q, inferred }) {
  if (!TASK_SECTIONS.includes(section)) throw new Error('section: use goal, constraint, acceptance or context');
  const value = clip(body, MAX_ITEM);
  if (!value) throw new Error('text: required');
  const prefix = TASK_ITEM_PREFIX[section];
  const id = prefix + work.counters[prefix];
  work.counters[prefix] += 1;
  return { id, section, text: value, ...(q ? { quote: clip(q, 400) } : {}), ...(inferred === true ? { inferred: true } : {}) };
}

// file: add new draft items, reword existing ones (items with id), and remove ids. Draft phase only.
export function fileTask(store, task, args) {
  if (task.phase !== 'draft') {
    if (['pending', 'confirmed', 'paused'].includes(task.phase)) throw new Error('Task ' + task.id + ' is ' + task.phase + '; wait for confirmation or use task action=adjust for a confirmed task. file is only for a draft. Pass new: true to start a new task, or call task action=list to see existing tasks.');
    throw new Error('Task ' + task.id + ' is closed; start a new task with task action=file.');
  }
  if (!Array.isArray(args.items) && !Array.isArray(args.remove) && args.title === undefined && args.requiresHostShutdown === undefined && args.resolveFeedback !== true && args.workspace === undefined) {
    throw new Error('file: add items, remove ids, or set a title');
  }
  const work = { title: task.title, items: clone(task.items), counters: { ...task.counters } };
  if (args.title !== undefined) { const value = clip(args.title, MAX_TITLE); if (value) work.title = value; }
  if (typeof args.workspace === 'string' && args.workspace.trim()) task.workspace = args.workspace.trim();
  if (typeof args.requiresHostShutdown === 'boolean') {
    if (args.requiresHostShutdown) task.requiresHostShutdown = true;
    else delete task.requiresHostShutdown;
  }
  const added = []; const edited = []; const removed = [];
  const items = Array.isArray(args.items) ? args.items : [];
  if (items.length > MAX_ITEMS) throw new Error('items: use at most ' + MAX_ITEMS + ' items');
  for (const entry of items) {
    if (!isObject(entry)) throw new Error('items: expected objects');
    const body = clip(entry.text, MAX_ITEM);
    if (!body) throw new Error('items: text is required');
    if (entry.id !== undefined) {
      const existing = work.items.find(item => item.id === entry.id);
      if (!existing) throw new Error('items: unknown item ' + entry.id);
      if (entry.section !== undefined && entry.section !== existing.section) throw new Error('items: ' + entry.id + ' belongs to ' + existing.section);
      existing.text = body;
      if (entry.quote !== undefined) { const value = clip(entry.quote, 400); if (value) existing.quote = value; else delete existing.quote; }
      if (entry.inferred !== undefined) { if (entry.inferred === true) existing.inferred = true; else delete existing.inferred; }
      edited.push(existing.id);
    } else {
      const item = newItem(work, { section: entry.section, text: body, quote: entry.quote, inferred: entry.inferred });
      work.items.push(item); added.push(item.id);
    }
  }
  const remove = Array.isArray(args.remove) ? args.remove : [];
  for (const rawId of remove) {
    const id = text(rawId);
    if (!work.items.some(item => item.id === id)) throw new Error('remove: unknown item ' + id);
    work.items = work.items.filter(item => item.id !== id); removed.push(id);
  }
  if (work.items.length > MAX_ITEMS) throw new Error('items: use at most ' + MAX_ITEMS + ' items');
  task.title = work.title; task.items = work.items; task.counters = work.counters;
  // Clear pending revision feedback for edited/removed items, and overall feedback once changed or acknowledged.
  if (task.pendingFeedback) {
    const fb = task.pendingFeedback;
    if (fb.itemNotes && typeof fb.itemNotes === 'object') {
      for (const id of [...edited, ...removed]) delete fb.itemNotes[id];
    }
    const madeChange = added.length > 0 || edited.length > 0 || removed.length > 0 || args.title !== undefined || args.requiresHostShutdown === false;
    if (args.resolveFeedback === true || (madeChange && !fb.note)) {
      if (!fb.itemNotes || Object.keys(fb.itemNotes).length === 0) delete task.pendingFeedback;
    } else if (madeChange && fb.note) {
      delete fb.note;
      if (!fb.itemNotes || Object.keys(fb.itemNotes).length === 0) delete task.pendingFeedback;
    }
  }
  return { task: store.save(task), added, edited, removed };
}

export function proposeTask(store, task, args) {
  if (task.phase !== 'draft') throw new Error('propose is only for an open draft. Use adjust for a confirmed task or keep after the user wrote.');
  if (!task.items.length) throw new Error('There is no draft. File items with task action=file first.');
  if (task.pendingFeedback) {
    const fb = task.pendingFeedback;
    const itemList = Object.entries(fb.itemNotes ?? {}).map(([id, note]) => `${id}: ${note}`);
    const details = [fb.note ? `overall: "${fb.note}"` : '', ...itemList].filter(Boolean).join('; ');
    throw new Error(`Address the pending revision feedback before re-proposing (${details || 'user requested changes'}). Update those items with file (or pass resolveFeedback: true once addressed).`);
  }
  const title = clip(args.title, MAX_TITLE) || task.title;
  if (!title) throw new Error('title: required');
  if (!task.items.some(item => item.section === 'goal')) throw new Error('The draft needs at least one goal.');
  if (!task.items.some(item => item.section === 'acceptance')) throw new Error('The draft needs at least one acceptance check: how the user will know the work is done.');
  if (typeof args.workspace === 'string' && args.workspace.trim()) task.workspace = args.workspace.trim();
  const requiresHostShutdown = args.requiresHostShutdown === true || task.requiresHostShutdown === true;
  if (requiresHostShutdown) task.requiresHostShutdown = true;
  const note = clip(args.note, MAX_NOTE);
  task.title = title;
  task.proposal = {
    mode: 'new', version: task.version + 1, title, items: clone(task.items),
    ...(note ? { note } : {}),
    ...(requiresHostShutdown ? { requiresHostShutdown: true } : {}),
    priorPhase: 'draft',
  };
  task.phase = 'pending';
  return store.save(task);
}

export function keepTask(store, task, args) {
  if (task.phase !== 'confirmed' && task.phase !== 'paused') throw new Error('keep is for a confirmed or paused task after the user wrote without changing scope. Use propose for a draft.');
  const title = clip(args.title, MAX_TITLE) || task.title;
  if (!title) throw new Error('title: required');
  const note = clip(args.note, MAX_NOTE);
  task.proposal = { mode: 'keep', version: task.version + 1, title, items: clone(task.items), ...(note ? { note } : {}), priorPhase: task.phase };
  task.phase = 'pending';
  return store.save(task);
}

// adjust: propose rows old beside new on a confirmed card. Rows: add, edit, remove, or a single drop.
export function adjustTask(store, task, args) {
  if (task.phase !== 'confirmed' && task.phase !== 'paused') throw new Error('adjust is for a confirmed or paused task card. Use file and propose for a draft.');
  const rows = Array.isArray(args.rows) ? args.rows : [];
  if (rows.length < 1 || rows.length > MAX_ROWS) throw new Error('rows: use 1-' + MAX_ROWS + ' rows');
  const title = clip(args.title, MAX_TITLE) || task.title;
  if (!title) throw new Error('title: required');
  const note = clip(args.note, MAX_NOTE);
  const reason = clip(args.reason, MAX_NOTE);
  const blocked = args.blocked === true ? { blocked: true } : {};
  const requiresHostShutdown = args.requiresHostShutdown === true ? { requiresHostShutdown: true } : {};
  const priorPhase = task.phase;
  const work = { items: clone(task.items), counters: { ...task.counters } };
  const dropRows = rows.filter(row => row && row.op === 'drop');
  if (dropRows.length > 0 && rows.length > 1) throw new Error('rows: dropping the task is a row of its own');
  const changes = [];
  if (dropRows.length === 1) {
    const because = clip(dropRows[0].because, 300);
    changes.push({ op: 'drop', ...(because ? { because } : {}) });
    task.proposal = { mode: 'adjust', version: task.version + 1, title, items: work.items, changes, drop: true, ...(note ? { note } : {}), ...(reason ? { reason } : {}), ...blocked, ...requiresHostShutdown, priorPhase };
    task.phase = 'pending';
    return store.save(task);
  }
  for (const row of rows) {
    if (!isObject(row)) throw new Error('rows: expected objects');
    const op = row.op;
    if (op === 'add') {
      if (!TASK_SECTIONS.includes(row.section)) throw new Error('rows: add needs a goal, constraint, acceptance or context section');
      const item = newItem(work, { section: row.section, text: row.text });
      work.items.push(item);
      changes.push({ op: 'add', id: item.id, section: item.section, after: item.text, ...(row.because ? { because: clip(row.because, 300) } : {}) });
    } else if (op === 'edit' || op === 'remove') {
      const id = text(row.id);
      const existing = work.items.find(item => item.id === id);
      if (!existing) throw new Error('rows: unknown item ' + id);
      if (op === 'edit') {
        const body = clip(row.text, MAX_ITEM);
        if (!body) throw new Error('rows: edit needs text');
        const before = existing.text;
        existing.text = body;
        // A changed check is no longer verified.
        if (existing.section === 'goal' || existing.section === 'acceptance') { delete existing.done; delete existing.evidence; }
        changes.push({ op: 'edit', id: existing.id, before, after: body, ...(row.because ? { because: clip(row.because, 300) } : {}) });
      } else {
        work.items = work.items.filter(item => item.id !== existing.id);
        changes.push({ op: 'remove', id: existing.id, before: existing.text, ...(row.because ? { because: clip(row.because, 300) } : {}) });
      }
    } else {
      throw new Error('rows: use add, edit, remove or drop');
    }
  }
  if (!changes.length) throw new Error('rows: nothing to change');
  if (!work.items.length) throw new Error('The adjusted task needs at least one item.');
  if (!work.items.some(item => item.section === 'goal')) throw new Error('The adjusted task needs at least one goal.');
  if (!work.items.some(item => item.section === 'acceptance')) throw new Error('The adjusted task needs at least one acceptance check.');
  if (work.items.length > MAX_ITEMS) throw new Error('items: use at most ' + MAX_ITEMS + ' items');
  task.counters = work.counters;
  task.proposal = { mode: 'adjust', version: task.version + 1, title, items: work.items, changes, ...(note ? { note } : {}), ...(reason ? { reason } : {}), ...blocked, ...requiresHostShutdown, priorPhase };
  task.phase = 'pending';
  return store.save(task);
}

export function progressTask(store, task, done) {
  if (task.phase === 'paused') throw new Error('Task ' + task.id + ' is paused. Call task action=resume after the user writes again before recording progress.');
  if (task.phase !== 'confirmed') throw new Error('Confirm the latest task card before recording progress.');
  if (!Array.isArray(done) || done.length === 0) throw new Error('done: give the items finished, each with evidence');
  const work = clone(task.items);
  const marked = [];
  done.forEach((row, index) => {
    const id = typeof row === 'string' ? row : row?.id;
    const evidence = clip(typeof row === 'string' ? '' : row?.evidence, MAX_EVIDENCE);
    const item = work.find(entry => entry.id === id);
    if (!item) throw new Error('done.' + index + ': unknown item ' + id);
    if (item.section !== 'goal' && item.section !== 'acceptance') throw new Error('done.' + index + ': only goals and acceptance checks can be marked');
    if (!evidence) throw new Error('done.' + index + ': give evidence for ' + id + ' before marking it done.');
    item.done = true; item.evidence = evidence;
    marked.push(id);
  });
  task.items = work;
  store.save(task);
  return { task, marked, open: openChecks(task).map(item => item.id) };
}

export function completeTask(store, task, verdicts, { summary, title } = {}) {
  if (task.phase === 'paused') throw new Error('Task ' + task.id + ' is paused. Call task action=resume after the user writes again before completing it.');
  if (task.phase !== 'confirmed') throw new Error('Confirm the latest task card before completing it.');
  const list = checklistItems(task);
  if (!Array.isArray(verdicts)) return { task, checklist: list, done: false };
  const byId = new Map();
  for (const row of verdicts) { if (isObject(row) && typeof row.id === 'string') byId.set(row.id, row); }
  const missing = list.filter(item => !byId.has(item.id)).map(item => item.id);
  if (missing.length) throw new Error('Give a verdict for every goal and acceptance item; missing ' + missing.join(' ') + '.');
  const failed = list.filter(item => byId.get(item.id).pass !== true).map(item => item.id);
  if (failed.length) throw new Error('Not complete: ' + failed.join(' ') + ' did not pass. Finish them, or post task action=adjust (blocked:true) to tell the user what cannot be met.');
  const work = clone(task.items);
  const rows = [];
  for (const item of list) {
    const verdict = byId.get(item.id);
    const evidence = clip(verdict.evidence, MAX_EVIDENCE) || (item.evidence ? text(item.evidence) : '');
    if (!evidence) throw new Error('Give evidence for ' + item.id + ' before closing the task.');
    const target = work.find(entry => entry.id === item.id);
    target.done = true; target.evidence = evidence;
    rows.push({ id: item.id, pass: true, evidence });
  }
  task.items = work;
  task.phase = 'done';
  task.proposal = null;
  task.completion = { summary: clip(summary, 200), title: clip(title, 120) || task.title, version: task.version, verdicts: rows, completedAt: Date.now() };
  store.save(task);
  return { task, checklist: list, done: true };
}

export function pauseTask(store, task, reason) {
  if (task.phase !== 'confirmed') throw new Error('Only a confirmed task can be paused.');
  task.phase = 'paused';
  task.pauseReason = clip(reason, MAX_NOTE) || 'the user asked to wait';
  return store.save(task);
}

export function resumeTask(store, task) {
  if (task.phase !== 'paused') throw new Error('The task is not paused.');
  task.phase = 'confirmed';
  delete task.pauseReason;
  return store.save(task);
}

// Rebuild items when the user accepts only a subset of rows on an adjust card.
function applySelectedChanges(baseItems, changes, acceptedIndices) {
  const work = clone(baseItems);
  const skipped = [];
  const applied = [];
  const allowed = new Set(acceptedIndices);
  changes.forEach((change, index) => {
    if (!allowed.has(index)) { skipped.push(change); return; }
    applied.push(change);
    if (change.op === 'add') {
      if (!work.some(item => item.id === change.id)) {
        work.push({ id: change.id, section: change.section, text: change.after });
      }
    } else if (change.op === 'edit') {
      const existing = work.find(item => item.id === change.id);
      if (existing) {
        existing.text = change.after;
        if (existing.section === 'goal' || existing.section === 'acceptance') { delete existing.done; delete existing.evidence; }
      }
    } else if (change.op === 'remove') {
      const idx = work.findIndex(item => item.id === change.id);
      if (idx >= 0) work.splice(idx, 1);
    }
  });
  return { items: work, applied, skipped };
}

// The user's card decision. The card UI calls this app-only; the model never can.
export function applyTaskDecision(store, { id, version, decision, note, itemNotes, acceptedIndices }) {
  const task = store.get(id);
  if (!task) throw new Error('Unknown task id');
  if (task.phase !== 'pending' || !task.proposal) throw new Error('This task card is no longer waiting for confirmation.');
  const p = task.proposal;
  if (p.version !== version) throw new Error('This task card was replaced by a newer revision (v' + p.version + '). Reload it before deciding.');
  if (!['confirm', 'revise', 'cancel', 'reject'].includes(decision)) throw new Error('decision: use confirm, revise, cancel or reject');
  if (decision === 'reject' && p.mode !== 'adjust') throw new Error('decision: reject is only for an adjustment card');
  if (decision === 'confirm' && p.requiresHostShutdown) {
    throw new Error('This task requires closing or restarting the active host. Request changes instead of confirming it.');
  }
  const userNote = clip(note, MAX_NOTE);
  const validItemIds = new Set((p.items ?? []).map(item => item.id));
  const cleanItemNotes = {};
  if (isObject(itemNotes)) {
    for (const [itemId, rawNote] of Object.entries(itemNotes)) {
      if (!validItemIds.has(itemId)) continue;
      const cleaned = clip(rawNote, MAX_NOTE);
      if (cleaned) cleanItemNotes[itemId] = cleaned;
    }
  }
  const hasItemNotes = Object.keys(cleanItemNotes).length > 0;
  if (decision === 'revise' && !userNote && !hasItemNotes) throw new Error('Say what should change.');
  const cardKind = p.mode === 'adjust' ? 'task-adjust' : 'task-confirm';
  const cardId = cardKind + '-' + p.version;
  const title = p.title || task.title || 'Task card';
  let event; let guidance; let answers;
  if (decision === 'confirm') {
    const settledPhase = p.priorPhase === 'paused' ? 'paused' : 'confirmed';
    let skippedChanges = [];
    if (p.mode === 'adjust') {
      if (p.drop) {
        task.version = p.version; task.title = p.title;
        task.phase = 'dropped'; task.droppedAt = Date.now(); delete task.pauseReason;
        guidance = 'The user confirmed giving up the task; it is closed as dropped. Stop work on it.';
      } else {
        let nextItems = p.items;
        if (Array.isArray(acceptedIndices) && Array.isArray(p.changes) && p.changes.length > 0) {
          const valid = acceptedIndices.filter(i => Number.isSafeInteger(i) && i >= 0 && i < p.changes.length);
          if (valid.length === 0) throw new Error('Select at least one change to apply, or click Reject change.');
          if (valid.length < p.changes.length) {
            const partial = applySelectedChanges(task.items, p.changes, valid);
            if (!partial.items.some(item => item.section === 'goal')) throw new Error('Keep at least one goal in the task.');
            if (!partial.items.some(item => item.section === 'acceptance')) throw new Error('Keep at least one acceptance check in the task.');
            nextItems = partial.items;
            skippedChanges = partial.skipped;
          }
        }
        task.version = p.version; task.title = p.title;
        task.items = nextItems; task.phase = settledPhase; delete task.droppedAt;
        const skippedNote = skippedChanges.length
          ? ' Skipped row(s): ' + skippedChanges.map(row => row.id || row.op).join(', ') + '.'
          : '';
        guidance = settledPhase === 'paused'
          ? 'The user applied the adjustment; the task card is v' + task.version + ' now, and remains paused.' + skippedNote + ' Wait for the user and call task_manage action=resume before continuing.'
          : 'The user applied the adjustment; the task card is v' + task.version + ' now.' + skippedNote + ' Work within the confirmed scope.';
      }
    } else {
      task.version = p.version; task.title = p.title; task.items = p.items; task.phase = settledPhase; delete task.droppedAt;
      delete task.pendingFeedback;
      guidance = settledPhase === 'paused'
        ? 'The user confirmed the task card; it is v' + task.version + ' now, and remains paused. Wait for the user and call task_manage action=resume before continuing.'
        : 'The user confirmed the task card; it is v' + task.version + ' now. Work within the confirmed scope.';
    }
    event = 'confirmed';
    answers = {
      decision: 'confirm',
      ...(userNote ? { note: userNote } : {}),
      ...(skippedChanges.length ? { skipped: skippedChanges.map(row => row.id || row.op) } : {}),
    };
  } else if (decision === 'revise') {
    const feedbackParts = [
      userNote || '',
      ...Object.entries(cleanItemNotes).map(([itemId, textVal]) => `${itemId}: ${textVal}`),
    ].filter(Boolean);
    const feedbackSummary = feedbackParts.join('; ');
    if (p.priorPhase === 'confirmed' || p.priorPhase === 'paused') {
      task.phase = p.priorPhase;
      guidance = 'The user asks for changes before confirming: ' + feedbackSummary + '. The task card stays as it is at v' + task.version + '; adjust with task action=adjust and post a fresh card for confirmation.';
    } else {
      task.phase = 'draft';
      task.pendingFeedback = {
        ...(userNote ? { note: userNote } : {}),
        ...(hasItemNotes ? { itemNotes: cleanItemNotes } : {}),
        fromVersion: p.version,
        at: Date.now(),
      };
      guidance = 'The user did not confirm the task card and asks for changes: ' + feedbackSummary + '. Address the feedback in the draft with task_manage action=file and post a fresh card with task action=propose; do not start work before it is confirmed.';
    }
    event = 'revise';
    answers = {
      decision: 'revise',
      ...(userNote ? { note: userNote } : {}),
      ...(hasItemNotes ? { notes: cleanItemNotes } : {}),
    };
  } else if (decision === 'reject') {
    task.phase = p.priorPhase === 'paused' ? 'paused' : 'confirmed';
    event = 'rejected';
    guidance = 'The user rejected the proposed change; the task card stays as it is at v' + task.version + '. Do not apply it.';
    answers = { decision: 'reject', ...(userNote ? { note: userNote } : {}) };
  } else {
    task.version = p.version; task.title = p.title || task.title; task.phase = 'dropped'; task.droppedAt = Date.now(); delete task.pauseReason; delete task.pendingFeedback;
    event = 'cancelled';
    guidance = 'The user cancelled the task card; stop work on it. Do not continue or reopen it.';
    answers = { decision: 'cancel', ...(userNote ? { note: userNote } : {}) };
  }
  task.proposal = null;
  store.save(task);
  const receipt = {
    kind: cardKind, id: cardId, rev: p.version, via: 'card', event, answers,
    taskVersion: task.version, taskId: task.id, ...(p.drop && decision === 'confirm' ? { dropped: true } : {}),
  };
  const lines = ['[Card answer: ' + cardId + ' ' + quote(title) + ']', guidance];
  if (userNote && ['confirm', 'reject', 'cancel'].includes(decision)) lines.push('User note: ' + userNote);
  const message = withReceipt(lines.join('\n'), receipt);
  return { task, snapshot: taskSnapshot(task), message, receipt, cardKind, cardId, event };
}
