// Project card store for the Antigravity plugin: PROJECT-CARDS.md in the workspace plus the
// plugin-side bookkeeping (setup state and setting-card proposals) in projects.json.
// Adapted from DSH Deep PTC project-store.mjs and the proposal flow in project-context.mjs (MIT).

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  PROJECT_FILE, CATEGORIES, DEFAULT_TITLES, MAX_ITEMS, MODEL_KINDS, blankDoc, parseDoc, serializeDoc,
  writeCard, mergeProposal, diffText, ordered,
} from './project-cards.mjs';
import { quote, withReceipt } from './messages.mjs';

const MAX_PROPOSALS = 200;
const MAX_NOTE = 600;
const MAX_REASON = 300;
const MAX_SUMMARY = 1200;
const text = value => typeof value === 'string' ? value.trim() : '';
const clip = (value, max) => text(value).slice(0, max);
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function conflict(message) {
  const error = new Error(message);
  error.code = 'PROJECT_CARDS_CONFLICT';
  return error;
}

/** Resolve the workspace root: explicit argument, env var, or the nearest PROJECT-CARDS.md above cwd. */
export function resolveWorkspace(explicit) {
  const use = value => {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    const trimmed = value.trim();
    if (!path.isAbsolute(trimmed)) throw new Error('workspace: pass an absolute path');
    const root = path.resolve(trimmed);
    let stat;
    try { stat = fs.statSync(root); } catch { throw new Error(`workspace not found: ${root}`); }
    if (!stat.isDirectory()) throw new Error(`workspace is not a folder: ${root}`);
    return root;
  };
  const fromArg = use(explicit);
  if (fromArg) return fromArg;
  const fromEnv = use(process.env.DEEP_PTC_WORKSPACE);
  if (fromEnv) return fromEnv;
  let folder = path.resolve(process.cwd());
  const { root } = path.parse(folder);
  for (;;) {
    if (fs.existsSync(path.join(folder, PROJECT_FILE))) return folder;
    if (folder === root) break;
    folder = path.dirname(folder);
  }
  throw new Error('workspace: pass the current project folder as an absolute path (the folder that holds or will hold PROJECT-CARDS.md).');
}

function versionOf(file, source) {
  return createHash('sha256').update(file).update('\0').update(source).digest('hex');
}

export class ProjectStore {
  constructor({ dataDir } = {}) {
    this.dataDir = dataDir ?? null;
    this.file = this.dataDir ? path.join(this.dataDir, 'projects.json') : null;
    this.state = { version: 1, seq: 0, workspaces: {} };
    this.lastPersistError = null;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && parsed.workspaces && typeof parsed.workspaces === 'object') {
        this.state = {
          version: 1,
          seq: Number.isSafeInteger(parsed.seq) ? parsed.seq : 0,
          workspaces: parsed.workspaces,
        };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[deep-ptc] projects load failed: ' + error.message);
    }
  }

  persist() {
    if (!this.file) return { ok: true, memoryOnly: true };
    const tmp = this.file + '.' + process.pid + '.tmp';
    let wroteTmp = false;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1), 'utf8');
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
        console.error('[deep-ptc] projects persist failed: ' + message);
      }
      this.lastPersistError = { key, file: path.basename(this.file), code, error: message, at: Date.now() };
      return { ok: false, code, error: message };
    }
  }

  fileOf(root) { return path.join(root, PROJECT_FILE); }

  /** Read PROJECT-CARDS.md fresh from the workspace. Missing files read as an empty document. */
  read(root) {
    const file = this.fileOf(root);
    let source;
    try { source = fs.readFileSync(file, 'utf8'); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { path: file, exists: false, version: null, doc: blankDoc(), warnings: [] };
    }
    const parsed = parseDoc(source, { trackLayout: true });
    return { path: file, exists: true, source, ...parsed, version: versionOf(file, source) };
  }

  /** Write PROJECT-CARDS.md, checking the version this edit was based on. */
  write(root, doc, expectedVersion) {
    const previous = this.read(root);
    if (expectedVersion !== undefined && expectedVersion !== (previous.version ?? null)) {
      throw conflict('PROJECT-CARDS.md changed. Re-read the current cards and propose again.');
    }
    const file = this.fileOf(root);
    const output = serializeDoc(doc, previous.exists ? previous : undefined);
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, output, 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
    return this.read(root);
  }

  entry(root) {
    if (!this.state.workspaces[root]) this.state.workspaces[root] = { setup: null, proposals: [] };
    return this.state.workspaces[root];
  }

  setup(root) { return this.state.workspaces[root]?.setup ?? null; }

  setSetup(root, status, summary) {
    const entry = this.entry(root);
    entry.setup = { status, summary: clip(summary, MAX_SUMMARY), updatedAt: Date.now() };
    this.persist();
    return entry.setup;
  }

  proposals(root) { return this.state.workspaces[root]?.proposals ?? []; }

  findProposal(id) {
    for (const entry of Object.values(this.state.workspaces)) {
      const proposal = entry.proposals?.find(row => row.id === id);
      if (proposal) return proposal;
    }
    return undefined;
  }

  /** Store a new proposal and supersede any pending one in the same workspace. */
  addProposal(root, draft) {
    const entry = this.entry(root);
    const now = Date.now();
    for (const proposal of entry.proposals) {
      if (proposal.phase === 'pending') {
        proposal.phase = 'superseded';
        proposal.updatedAt = now;
      }
    }
    let id;
    do {
      this.state.seq += 1;
      id = 'project-proposal-' + this.state.seq;
    } while (entry.proposals.some(row => row.id === id));
    const row = {
      id, version: 1, createdAt: now, updatedAt: now, phase: 'pending', workspace: root, ...draft,
    };
    entry.proposals.push(row);
    if (entry.proposals.length > MAX_PROPOSALS) entry.proposals = entry.proposals.slice(-MAX_PROPOSALS);
    this.persist();
    return row;
  }

  saveProposal(proposal) {
    proposal.updatedAt = Date.now();
    this.persist();
    return proposal;
  }
}

export function proposalSnapshot(proposal) {
  const pending = proposal.phase === 'pending';
  return {
    kind: 'project',
    id: proposal.id,
    version: proposal.version,
    phase: proposal.phase,
    mode: 'proposal',
    proposalMode: proposal.mode,
    waiting: pending,
    title: proposal.title,
    category: proposal.category,
    cardId: proposal.cardId ?? null,
    previousTitle: proposal.previousTitle ?? null,
    previousCategory: proposal.previousCategory ?? null,
    rows: clone(proposal.rows ?? []),
    items: clone(proposal.items ?? []),
    changes: proposal.changes ?? 'none',
    reason: proposal.reason ?? '',
    ...(proposal.result ? { result: clone(proposal.result) } : {}),
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
  };
}

function sanitizeItems(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('items: expected an array');
  return raw.map(entry => {
    if (typeof entry === 'string') {
      if (entry.trim() === '') throw new Error('items: text is required (use remove to delete an item)');
      return { text: entry };
    }
    if (entry === null || typeof entry !== 'object') throw new Error('items: expected objects or strings');
    if (typeof entry.text !== 'string' || entry.text.trim() === '') {
      const target = typeof entry.id === 'string' && entry.id !== '' ? ` for ${entry.id}` : '';
      throw new Error(`items: text is required${target} (use remove to delete an item)`);
    }
    return {
      ...(typeof entry.id === 'string' && entry.id !== '' ? { id: entry.id } : {}),
      text: entry.text,
    };
  });
}

function rowsFor(current, preview, change) {
  const removed = new Set(change.remove);
  const after = new Map(preview.items.map(item => [item.id, item]));
  const known = new Set((current?.items ?? []).map(item => item.id));
  const rows = [];
  for (const item of current?.items ?? []) {
    if (removed.has(item.id)) {
      rows.push({ op: 'remove', id: item.id, before: item.text });
      continue;
    }
    const replacement = after.get(item.id);
    if (!replacement) rows.push({ op: 'remove', id: item.id, before: item.text });
    else if (replacement.text !== item.text) rows.push({ op: 'edit', id: item.id, before: item.text, after: replacement.text });
    else rows.push({ op: 'keep', id: item.id, text: item.text });
  }
  for (const item of preview.items) {
    if (!known.has(item.id)) rows.push({ op: 'add', id: item.id, after: item.text });
  }
  return rows;
}

/** Build a preview of a setting-card proposal without touching PROJECT-CARDS.md. */
export function createSettingProposal(store, root, args) {
  const file = store.read(root);
  const current = args.card === undefined ? undefined : file.doc.cards.find(card => card.id === args.card);
  if (args.card !== undefined && current === undefined) throw new Error(`Unknown card ${args.card}`);
  if (current !== undefined && MODEL_KINDS.includes(current.kind)) throw new Error('Use write for the features, requirements and tasks cards');
  if (args.remove !== undefined && !Array.isArray(args.remove)) throw new Error('remove: expected an array');
  const items = sanitizeItems(args.items);
  const remove = (args.remove ?? []).map(value => text(value)).filter(Boolean);
  if (current === undefined && remove.length > 0) throw new Error('remove applies to an existing card only');
  const title = clip(args.title, 60) || current?.title || '';
  if (!title) throw new Error('title: required');
  const category = CATEGORIES.includes(args.category) ? args.category : current?.category ?? 'other';
  const merged = mergeProposal(current, items, remove);
  if (merged.error) throw new Error(merged.error);
  const preview = writeCard(file.doc, {
    id: current?.id, kind: 'setting', title, category, items: merged.items, baseRev: current?.rev,
  });
  if (preview.error) throw new Error(preview.error);
  if (current === undefined && preview.card.items.length === 0) {
    throw new Error('items: add at least one setting item for a new card.');
  }
  if (current !== undefined && title === current.title && category === current.category
      && preview.diff.added.length === 0 && preview.diff.removed.length === 0 && preview.diff.changed.length === 0) {
    throw new Error('Nothing to change: the proposed setting card matches the current card.');
  }
  const change = { title, category, items, remove };
  return {
    draft: {
      mode: current ? 'change' : 'new',
      cardId: current?.id ?? null,
      title,
      category,
      previousTitle: current?.title ?? null,
      previousCategory: current?.category ?? null,
      reason: clip(args.reason, MAX_REASON),
      rows: rowsFor(current, preview.card, change),
      items: preview.card.items,
      previewId: preview.card.id,
      diff: preview.diff,
      changes: diffText(preview.diff) || 'none',
      baseVersion: file.version ?? null,
      baseCardRev: current?.rev ?? null,
      change,
    },
    file,
  };
}

/** Decide a pending setting proposal; approval writes PROJECT-CARDS.md. */
export function decideProjectProposal(store, { id, version, decision, note }) {
  const proposal = store.findProposal(id);
  if (!proposal) throw new Error('Unknown project proposal');
  if (proposal.phase !== 'pending') throw new Error('This project proposal is no longer waiting for approval.');
  if (proposal.version !== version) throw new Error(`This project proposal card was replaced (v${proposal.version}). Reload it before deciding.`);
  if (!['approve', 'revise', 'reject'].includes(decision)) throw new Error('decision: use approve, revise or reject');
  const userNote = clip(note, MAX_NOTE);
  if (decision === 'revise' && !userNote) throw new Error('Say what should change.');
  const title = proposal.title;
  let message;
  if (decision === 'approve') {
    const file = store.read(proposal.workspace);
    if ((proposal.baseVersion ?? null) !== (file.version ?? null)) {
      throw conflict('PROJECT-CARDS.md changed since this proposal was drafted. Ask the agent to re-read the cards and propose again.');
    }
    const currentCard = proposal.cardId ? file.doc.cards.find(card => card.id === proposal.cardId) : undefined;
    if (proposal.cardId && currentCard === undefined) throw conflict(`The setting card ${proposal.cardId} is no longer in PROJECT-CARDS.md. Ask the agent to propose again.`);
    if (currentCard && currentCard.kind !== 'setting') throw conflict(`${proposal.cardId} is no longer a setting card.`);
    if (currentCard && currentCard.rev !== proposal.baseCardRev) throw conflict(`The setting card ${currentCard.id} changed since this proposal was drafted. Ask the agent to propose again.`);
    const merged = mergeProposal(currentCard, proposal.change.items, proposal.change.remove ?? []);
    if (merged.error) throw new Error(merged.error);
    const written = writeCard(file.doc, {
      id: currentCard?.id, kind: 'setting', title: proposal.change.title, category: proposal.change.category,
      items: merged.items, baseRev: currentCard?.rev,
    });
    if (written.error) throw new Error(written.error);
    store.write(proposal.workspace, written.doc, file.version);
    proposal.phase = 'approved';
    proposal.result = {
      cardId: written.card.id, rev: written.card.rev, changes: diffText(written.diff) || 'none',
      title: written.card.title, category: written.card.category,
    };
    store.saveProposal(proposal);
    const lines = [
      `[Card answer: ${proposal.id} ${quote(title)}]`,
      `The user approved the project setting proposal. It is applied to PROJECT-CARDS.md as ${written.card.id} rev ${written.card.rev} (${proposal.result.changes === 'none' ? 'no item changes' : proposal.result.changes}). Read the cards again before relying on them.`,
    ];
    if (userNote) lines.push('User note: ' + userNote);
    message = withReceipt(lines.join('\n'), {
      kind: 'project-proposal', id: proposal.id, rev: proposal.version, via: 'card', event: 'approved',
      answers: { decision: 'approve', ...(userNote ? { note: userNote } : {}) },
      card: written.card.id, cardRev: written.card.rev, changes: proposal.result.changes,
    });
  } else if (decision === 'revise') {
    proposal.phase = 'returned';
    proposal.result = { decision: 'revise', note: userNote };
    store.saveProposal(proposal);
    const lines = [
      `[Card answer: ${proposal.id} ${quote(title)}]`,
      `The user asked for changes before approving: ${userNote}. PROJECT-CARDS.md is unchanged. Rewrite the proposal and post a fresh project setting card for approval.`,
    ];
    message = withReceipt(lines.join('\n'), {
      kind: 'project-proposal', id: proposal.id, rev: proposal.version, via: 'card', event: 'revise',
      answers: { decision: 'revise', note: userNote },
    });
  } else {
    proposal.phase = 'rejected';
    proposal.result = { decision: 'reject', ...(userNote ? { note: userNote } : {}) };
    store.saveProposal(proposal);
    const lines = [
      `[Card answer: ${proposal.id} ${quote(title)}]`,
      'The user rejected the project setting proposal. PROJECT-CARDS.md is unchanged. Do not apply it.',
    ];
    if (userNote) lines.push('User note: ' + userNote);
    message = withReceipt(lines.join('\n'), {
      kind: 'project-proposal', id: proposal.id, rev: proposal.version, via: 'card', event: 'rejected',
      answers: { decision: 'reject', ...(userNote ? { note: userNote } : {}) },
    });
  }
  return { proposal, snapshot: proposalSnapshot(proposal), message };
}

/** Write one of the model-owned record cards (features, requirements, tasks). */
export function writeRecordCard(store, root, args) {
  if (!MODEL_KINDS.includes(args.card)) throw new Error('write takes card features, requirements or tasks');
  const file = store.read(root);
  const current = file.doc.cards.find(card => card.kind === args.card);
  const supplied = args.items === undefined ? [] : args.items;
  if (!Array.isArray(supplied)) throw new Error('items: expected an array');
  let items = args.mode === 'append' ? [...(current?.items ?? []), ...supplied] : supplied;
  if (args.card === 'tasks') items = items.slice(-MAX_ITEMS);
  const written = writeCard(file.doc, {
    id: current?.id, kind: args.card, title: args.title ?? current?.title ?? DEFAULT_TITLES[args.card], items,
  });
  if (written.error) throw new Error(written.error);
  if (current && current.title === written.card.title && JSON.stringify(current.items) === JSON.stringify(written.card.items)) {
    return { card: current, changes: 'none', file, doc: file.doc, changed: false };
  }
  const nextFile = store.write(root, written.doc, file.version);
  return { card: written.card, changes: diffText(written.diff) || 'none', file: nextFile, doc: written.doc, changed: true };
}

/** A compact overview snapshot for the read action's card. */
export function overviewSnapshot(store, root, file) {
  const cards = ordered(file.doc.cards);
  const pending = store.proposals(root).filter(row => row.phase === 'pending')
    .map(row => ({ id: row.id, title: row.title, category: row.category, description: (row.rows ?? []).length + ' change row(s)' }));
  return {
    kind: 'project',
    id: 'project-overview-' + (createHash('sha1').update(root).digest('hex').slice(0, 8)),
    mode: 'overview',
    phase: 'info',
    waiting: false,
    title: 'Project cards',
    subtitle: file.path,
    path: file.path,
    cards: clone(cards),
    setup: clone(store.setup(root)),
    proposals: pending,
    warnings: clone(file.warnings ?? []),
    updatedAt: Date.now(),
  };
}
