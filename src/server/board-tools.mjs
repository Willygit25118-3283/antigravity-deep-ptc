// MCP registration for the Deep PTC Board (aux_pane + global MCP App entrypoint).
import fs from 'node:fs';
import { fromJsonSchema } from '@modelcontextprotocol/server';
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { taskSnapshot } from './tasks.mjs';
import { ordered } from './project-cards.mjs';
import { proposalSnapshot, resolveWorkspace } from './project-store.mjs';
import { readHookConfig, writeHookConfigDetailed, readHookContext, checkPersistence } from './hook-state.mjs';

export const BOARD_URI = 'ui://deep-ptc/board.html';

export function buildBoardSnapshot({ store, tasks, projects, dataDir, workspace, conversationId }) {
  const hookCtx = dataDir ? readHookContext(dataDir) : { lastConversationId: null, conversations: {} };
  const activeConversationId = conversationId || hookCtx.lastConversationId || null;

  // Collect known workspaces from projects.json and recent hook context.
  const wsSet = new Set(Object.keys(projects?.state?.workspaces ?? {}));
  for (const row of Object.values(hookCtx.conversations ?? {})) {
    for (const p of row?.workspacePaths ?? []) if (typeof p === 'string' && p.trim()) wsSet.add(p.trim());
  }
  const workspaces = [...wsSet];

  // Pick workspace to inspect.
  let selectedWorkspace = null;
  if (typeof workspace === 'string' && workspace.trim()) {
    try { selectedWorkspace = resolveWorkspace(workspace); } catch { selectedWorkspace = null; }
  } else if (activeConversationId && hookCtx.conversations[activeConversationId]?.workspacePaths?.[0]) {
    try { selectedWorkspace = resolveWorkspace(hookCtx.conversations[activeConversationId].workspacePaths[0]); } catch { selectedWorkspace = null; }
  } else if (workspaces.length > 0) {
    try { selectedWorkspace = resolveWorkspace(workspaces[0]); } catch { selectedWorkspace = null; }
  }

  let project = null;
  if (selectedWorkspace) {
    try {
      const file = projects.read(selectedWorkspace);
      const pending = projects.proposals(selectedWorkspace).filter(row => row.phase === 'pending').map(proposalSnapshot);
      project = {
        workspace: selectedWorkspace,
        path: file.path,
        exists: file.exists,
        cards: ordered(file.doc.cards),
        warnings: file.warnings ?? [],
        setup: projects.setup(selectedWorkspace),
        proposals: pending,
      };
    } catch (error) {
      project = { workspace: selectedWorkspace, error: error.message, cards: [], proposals: [], warnings: [] };
    }
  }

  const taskList = tasks.all()
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map(taskSnapshot);

  const cardList = store.all()
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 50)
    .map(card => store.snapshot(card));

  const probe = checkPersistence(dataDir);
  const storeErr = [store?.lastPersistError, tasks?.lastPersistError, projects?.lastPersistError].find(Boolean) ?? null;
  const persistence = probe.ok
    ? {
        ok: true,
        ...(probe.memoryOnly ? { memoryOnly: true } : {}),
        dataDir: probe.dataDir,
        ...(storeErr ? { lastError: { file: storeErr.file, code: storeErr.code, error: storeErr.error } } : {}),
      }
    : {
        ok: false,
        dataDir: probe.dataDir,
        code: probe.code,
        error: probe.error,
        ...(storeErr ? { lastError: { file: storeErr.file, code: storeErr.code, error: storeErr.error } } : {}),
      };

  return {
    kind: 'board',
    activeConversationId,
    workspaces,
    tasks: taskList,
    cards: cardList,
    project,
    config: readHookConfig(dataDir),
    persistence,
    updatedAt: Date.now(),
  };
}

export function registerBoardTools({ server, store, tasks, projects, dataDir, boardUiPath, ok, fail, appOnly, readOnlyAnnotations }) {
  const OPEN_SCHEMA = {
    type: 'object', additionalProperties: false, properties: {
      workspace: { type: 'string', description: 'Optional absolute workspace folder to inspect.' },
      tab: { type: 'string', enum: ['tasks', 'project', 'cards', 'settings'], description: 'Initial tab to show.' },
    },
  };
  const STATE_SCHEMA = {
    type: 'object', additionalProperties: false, properties: {
      workspace: { type: 'string' },
      conversationId: { type: 'string' },
    },
  };
  const CONFIG_SCHEMA = {
    type: 'object', additionalProperties: false, properties: {
      strictGate: { type: 'boolean' },
      injectProjectCards: { type: 'boolean' },
      injectTaskState: { type: 'boolean' },
    },
  };
  const DELETE_SCHEMA = {
    type: 'object', additionalProperties: false, required: ['id'], properties: {
      id: { type: 'string' },
    },
  };

  registerAppTool(server, 'open_board', {
    title: 'Deep PTC Board',
    description: 'Open the Deep PTC side-pane board (tasks, project cards, waiting cards, and gate settings). All arguments are optional.',
    inputSchema: fromJsonSchema(OPEN_SCHEMA),
    annotations: readOnlyAnnotations,
    _meta: {
      ui: { resourceUri: BOARD_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Deep PTC Board', hideFloatingComposer: true },
          { type: 'global', title: 'Deep PTC' },
        ],
      },
    },
  }, async (args = {}, extra) => {
    const convId = extra?._meta?.conversationId;
    const board = buildBoardSnapshot({ store, tasks, projects, dataDir, workspace: args.workspace, conversationId: convId });
    const tab = ['tasks', 'project', 'cards', 'settings'].includes(args.tab) ? args.tab : 'tasks';
    const activeCount = board.tasks.filter(t => ['draft', 'pending', 'confirmed', 'paused'].includes(t.phase)).length;
    const waitingCount = board.cards.filter(c => c.phase === 'open' && c.waiting).length;
    return ok(
      `[Deep PTC] Board opened (${activeCount} active task(s), ${waitingCount} waiting card(s)${board.project ? `, project ${board.project.workspace}` : ''}).`,
      { board, initialTab: tab },
    );
  });

  registerAppTool(server, 'board_state', {
    title: 'Read Deep PTC board state',
    description: 'Return current tasks, cards, project cards, and hook configuration for the Deep PTC board view. App-only helper.',
    inputSchema: fromJsonSchema(STATE_SCHEMA),
    annotations: readOnlyAnnotations,
    _meta: appOnly,
  }, async (args = {}) => {
    const board = buildBoardSnapshot({ store, tasks, projects, dataDir, workspace: args.workspace, conversationId: args.conversationId });
    return ok('ok', { board });
  });

  registerAppTool(server, 'board_set_config', {
    title: 'Update Deep PTC hook settings',
    description: 'Toggle strict pre-draft gating or automatic PreInvocation context injection. App-only helper for the board view.',
    inputSchema: fromJsonSchema(CONFIG_SCHEMA),
    _meta: appOnly,
  }, async (args = {}) => {
    const { config, persist } = writeHookConfigDetailed(dataDir, args);
    if (!persist.ok) {
      return fail(`Could not save hook settings to ${dataDir}: ${persist.code ? persist.code + ': ' : ''}${persist.error}`);
    }
    return ok('Hook configuration updated.', { ok: true, config });
  });

  registerAppTool(server, 'board_delete_task', {
    title: 'Delete a stale task card',
    description: 'Remove a stale or abandoned task card from tasks.json. App-only helper for the board view.',
    inputSchema: fromJsonSchema(DELETE_SCHEMA),
    _meta: appOnly,
  }, async (args) => {
    if (typeof args?.id !== 'string' || !args.id.trim()) return fail('id: required');
    const deleted = tasks.delete(args.id.trim());
    if (!deleted) return fail('Unknown task id');
    return ok('Task removed.', { ok: true, id: args.id.trim() });
  });

  registerAppResource(server, 'Deep PTC board UI', BOARD_URI, {
    description: 'Side-pane and global board for Deep PTC tasks, project cards, waiting cards, and hook settings.',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } },
  }, async () => {
    let html;
    try {
      html = fs.readFileSync(boardUiPath, 'utf8');
    } catch (error) {
      throw new Error(`Deep PTC board UI is missing at ${boardUiPath}. Run npm run build first. (${error.message})`);
    }
    return {
      contents: [{
        uri: BOARD_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: html,
        _meta: { ui: { prefersBorder: false } },
      }],
    };
  });
}
