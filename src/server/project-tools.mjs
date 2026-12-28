// MCP registration for Deep PTC project cards (ported from the DSH project_cards tool, MIT).
import { fromJsonSchema } from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import {
  CATEGORIES, REQUIREMENT_STATES, TASK_STATES, itemLine,
} from './project-cards.mjs';
import {
  resolveWorkspace, createSettingProposal, decideProjectProposal, writeRecordCard, proposalSnapshot, overviewSnapshot,
} from './project-store.mjs';

function setupGuidance(setup, doc) {
  if (doc.cards.some(card => card.kind === 'setting')) return '';
  if (setup?.status === 'deferred') return 'The user deferred setup for this project; do not start setup again until they ask.';
  if (setup?.status === 'guiding') return `Setup is underway${setup.summary ? ': ' + setup.summary : ''}. Continue the existing discussion; do not repeat questions already answered.`;
  return 'No setting cards yet. Start setup: ask one concrete project question with ask_user (or propose a grounded setting card), then record it with project_cards action=setup.';
}

function renderCard(card) {
  const kind = card.kind === 'setting' ? `setting, ${card.category ?? 'other'}` : card.kind;
  const lines = [`### ${card.title} (${card.id}, ${kind}, rev ${card.rev})`];
  if (!card.items?.length) lines.push('(no items)');
  else for (const item of card.items) lines.push(itemLine(card, item));
  return lines.join('\n');
}

function cardsText(file, setup, pending) {
  const lines = [
    `[Deep PTC] Project cards at ${file.path} (${file.exists ? `file version ${file.version.slice(0, 12)}` : 'no project file yet'}).`,
  ];
  if (setup) lines.push(`Setup: ${setup.status}${setup.summary ? ' — ' + setup.summary : ''}.`);
  if (file.doc.cards.length === 0) lines.push('The project has no cards yet.');
  else lines.push(file.doc.cards.map(renderCard).join('\n\n'));
  if (pending.length > 0) lines.push('Pending setting proposals: ' + pending.map(row => `${row.id} «${row.title}»`).join(', ') + '.');
  const guidance = setupGuidance(setup, file.doc);
  if (guidance) lines.push(guidance);
  if (file.warnings?.length) lines.push('Warnings: ' + file.warnings.join('; '));
  return lines.join('\n');
}

export function registerProjectTools({ server, projects, ok, fail, cardUri, appOnly, uiAvailable, readOnlyAnnotations }) {
  const item = {
    type: 'object', additionalProperties: false, required: ['text'], properties: {
      id: { type: 'string', description: 'Existing item id to keep (R1, F1, Q1, T1); omit for a new item.' },
      text: { type: 'string', description: 'One precise, self-contained rule or record, up to 2000 characters.' },
      status: { type: 'string', enum: [...new Set([...REQUIREMENT_STATES, ...TASK_STATES])], description: 'requirements: active, done or superseded; tasks: done or dropped.' },
      by: { type: 'string', description: 'requirements only: the Q id that supersedes this one.' },
    },
  };
  const PROJECT_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['read', 'propose', 'write', 'setup'], description: 'read: load the cards; propose: draft a setting card change for user approval; write: update the features, requirements or tasks record card; setup: record setup progress.' },
      workspace: { type: 'string', description: 'Absolute path of the current project folder (the folder holding or receiving PROJECT-CARDS.md). Pass the workspace root the agent is working in.' },
      card: { type: 'string', description: 'read: one card id (omit for every card). propose: the existing setting card id to change (omit for a brand-new card). write: features, requirements or tasks.' },
      title: { type: 'string', description: 'propose / write: the card title.' },
      category: { type: 'string', enum: CATEGORIES, description: 'propose: the setting card topic group.' },
      items: { type: 'array', items: item, description: 'propose: only what changes (a reworded item keeps its id; a new item has none; omitted items stay). write: the full list, or the new items with mode append.' },
      remove: { type: 'array', items: { type: 'string' }, description: 'propose: ids of existing setting items to delete.' },
      mode: { type: 'string', enum: ['replace', 'append'], description: 'write: replace (default) or append items.' },
      reason: { type: 'string', description: 'propose: why the setting should change, shown to the user.' },
      status: { type: 'string', enum: ['guiding', 'deferred'], description: 'setup: record a setup question in progress or an explicit user deferral.' },
      summary: { type: 'string', description: 'setup: the outstanding setup question or a brief draft for other conversations.' },
    },
  };
  const DECISION_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['id', 'version', 'decision'], properties: {
      id: { type: 'string' }, version: { type: 'integer' },
      decision: { type: 'string', enum: ['approve', 'revise', 'reject'] }, note: { type: 'string' },
    },
  };
  const GET_SCHEMA = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } };

  const executeProject = async (args) => {
    try {
      const root = resolveWorkspace(args.workspace);
      if (args.action === 'read') {
        const file = projects.read(root);
        const setup = projects.setup(root);
        const pending = projects.proposals(root).filter(row => row.phase === 'pending');
        let snapshot = overviewSnapshot(projects, root, file);
        let out;
        if (typeof args.card === 'string' && args.card !== '') {
          const card = file.doc.cards.find(row => row.id === args.card);
          if (!card) return fail(`No card ${args.card}. Cards: ${file.doc.cards.map(row => row.id).join(', ') || 'none'}`);
          out = { path: file.path, workspace: root, exists: file.exists, version: file.version ?? null, card, setup: setup ?? null, setupStatus: setup?.status ?? null, proposals: pending };
          snapshot = { ...snapshot, title: card.title, cards: [card], single: true };
        } else {
          out = { path: file.path, workspace: root, exists: file.exists, version: file.version ?? null, cards: file.doc.cards, warnings: file.warnings, setup: setup ?? null, setupStatus: setup?.status ?? null, proposals: pending };
        }
        return ok(cardsText(file, setup, pending), { project: snapshot, ...out });
      }
      if (args.action === 'setup') {
        if (!['guiding', 'deferred'].includes(args.status)) return fail('status: use guiding or deferred');
        const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
        if (args.status === 'guiding' && !summary) return fail('summary: record the open setup question or a brief draft.');
        const setup = projects.setSetup(root, args.status, summary);
        const snapshot = {
          kind: 'project', id: 'project-setup-' + root, mode: 'setup', phase: 'info', waiting: false,
          title: 'Project setup', subtitle: root, setup: { ...setup }, updatedAt: Date.now(),
        };
        const next = args.status === 'guiding'
          ? 'Next: ask the open question on an ask_user card or propose a grounded setting card, then wait for the user.'
          : 'Setup is deferred; do not ask setup questions again until the user asks.';
        return ok(`[Deep PTC] Project setup recorded as ${args.status}${summary ? ': ' + summary : ''}. ${next}`, { project: snapshot, setup });
      }
      if (args.action === 'propose') {
        const { draft } = createSettingProposal(projects, root, args);
        const proposal = projects.addProposal(root, draft);
        const snapshot = proposalSnapshot(proposal);
        const rows = snapshot.rows.length ? '\n' + snapshot.rows.map(row => row.op === 'add' ? `+ ${row.after}` : row.op === 'edit' ? `~ ${row.id}: ${row.before} → ${row.after}` : row.op === 'remove' ? `− ${row.id}: ${row.before}` : `· ${row.id}`).join('\n') : '';
        const preview = `${snapshot.mode === 'new' ? 'New setting card' : 'Change to setting card ' + snapshot.cardId} «${snapshot.title}» (${snapshot.category})${snapshot.reason ? ' — ' + snapshot.reason : ''}${rows}`;
        if (!uiAvailable()) {
          return ok(`[Deep PTC] This host cannot render the approval card, so the setting change is NOT applied. Proposal ${snapshot.id} is waiting; present it to the user as plain text and ask them to approve it in the Antigravity App or edit PROJECT-CARDS.md directly. Do not treat a chat message as approval:\n${preview}`, { project: snapshot });
        }
        return ok(`[Deep PTC] Project setting proposal ${snapshot.id} v${snapshot.version} is posted inline and waits for the user's approval. END YOUR TURN now without changing files. The next user message will begin "[Card answer: ${snapshot.id} «...»]" with a "[Deep PTC result]" receipt (kind project-proposal; event approved, revise or rejected). Never approve it yourself or treat chat as approval; if the user writes feedback in chat instead, re-propose with their changes.`, { project: snapshot });
      }
      if (args.action === 'write') {
        const result = writeRecordCard(projects, root, args);
        const file = result.file;
        const snapshot = {
          kind: 'project', id: 'project-record-' + result.card.kind + '-' + result.card.rev, mode: 'record', phase: 'info', waiting: false,
          title: result.card.title, subtitle: `${result.card.kind} · rev ${result.card.rev}`, changes: result.changes,
          card: result.card, path: file.path, updatedAt: Date.now(),
        };
        const head = result.changed
          ? `[Deep PTC] ${result.card.kind} card ${result.card.id} updated to rev ${result.card.rev} (${result.changes}).`
          : `[Deep PTC] ${result.card.kind} card ${result.card.id} is unchanged (rev ${result.card.rev}).`;
        return ok(`${head} PROJECT-CARDS.md: ${file.path}.`, { project: snapshot, card: result.card, changes: result.changes, path: file.path });
      }
      return fail('action: use read, propose, write or setup');
    } catch (error) {
      return fail(error.message);
    }
  };

  registerAppTool(server, 'project_cards', {
    title: 'Deep PTC project cards',
    description: 'Read and maintain the workspace project cards in PROJECT-CARDS.md. Setting cards belong to the user: change them only with propose, which posts an approval card with old/new rows and waits for the user. Prefer project_manage for non-card bookkeeping (read, write, setup) so no extra inline card frame is spawned. Always pass the current workspace root as workspace. Load the deep-ptc-project-cards skill for the workflow.',
    inputSchema: fromJsonSchema(PROJECT_SCHEMA),
    _meta: { ui: { resourceUri: cardUri } },
  }, executeProject);

  // Non-UI companion tool for read/write/setup without spawning an inline card iframe.
  const MANAGE_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['action'], properties: {
      ...PROJECT_SCHEMA.properties,
      action: { type: 'string', enum: ['read', 'write', 'setup'], description: 'Non-UI project-card bookkeeping action (no inline card iframe spawned).' },
    },
  };
  server.registerTool('project_manage', {
    title: 'Manage Deep PTC project cards',
    description: 'Non-UI companion to project_cards for read, write (features/requirements/tasks), and setup without spawning an inline card iframe. Use project_cards action=propose for setting card changes.',
    inputSchema: fromJsonSchema(MANAGE_SCHEMA),
  }, executeProject);

  registerAppTool(server, 'project_decision', {
    title: 'Record a project proposal decision',
    description: 'Record the user approve/revise/reject decision on a pending project setting proposal and return the message to send to the conversation. App-only helper for the project card view.',
    inputSchema: fromJsonSchema(DECISION_SCHEMA),
    _meta: appOnly,
  }, async (args) => {
    try {
      if (typeof args?.id !== 'string' || !Number.isSafeInteger(args?.version) || typeof args?.decision !== 'string') return fail('id, version and decision are required');
      const result = decideProjectProposal(projects, { id: args.id, version: args.version, decision: args.decision, note: args.note });
      return ok('Project proposal decision recorded.', { ok: true, project: result.snapshot, message: result.message });
    } catch (error) {
      return fail(error.message);
    }
  });

  registerAppTool(server, 'get_project', {
    title: 'Read a Deep PTC project proposal state',
    description: 'Return the current state of one project setting proposal. App-only helper for the project card view.',
    inputSchema: fromJsonSchema(GET_SCHEMA),
    annotations: readOnlyAnnotations,
    _meta: appOnly,
  }, async (args) => {
    if (typeof args?.id !== 'string') return fail('id: required');
    const proposal = projects.findProposal(args.id);
    if (!proposal) return fail('Unknown project proposal');
    const snapshot = proposalSnapshot(proposal);
    return ok(JSON.stringify(snapshot), { project: snapshot });
  });
}
