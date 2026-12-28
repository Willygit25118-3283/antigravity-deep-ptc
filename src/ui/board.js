// Deep PTC Board UI for Antigravity aux_pane and global views.
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  applyHostFonts,
} from '@modelcontextprotocol/ext-apps';

const root = document.getElementById('root');
const app = new App({ name: 'Deep PTC Board', version: '0.4.0' }, {});

let board = null;
let activeTab = 'tasks'; // tasks | project | cards | settings
let taskFilter = 'active'; // active | all | done
let selectedWorkspace = '';
let statusError = '';
let statusNote = '';
let busy = false;
let hostConnected = false;
let pollTimer = null;

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

function canCallTools() { return hostConnected && Boolean(app.getHostCapabilities()?.serverTools); }
function canSendMessage() { return hostConnected && Boolean(app.getHostCapabilities()?.message); }

function errorFromResult(result) {
  const texts = (result?.content ?? []).filter(item => item?.type === 'text').map(item => item.text).filter(Boolean);
  return texts.join('\n') || result?.structuredContent?.error || 'Request failed';
}

function toFileUri(winOrPosixPath) {
  const normalized = String(winOrPosixPath ?? '').replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(normalized)) return 'file:///' + encodeURI(normalized);
  if (normalized.startsWith('/')) return 'file://' + encodeURI(normalized);
  return '';
}

async function openFileInPane(filePath) {
  const uri = toFileUri(filePath);
  if (!uri) { statusError = 'Invalid file path.'; render(); return; }
  try {
    const res = await app.request({
      method: 'com.google.antigravity/toggle-aux-pane',
      params: { tabType: 'fileView', uri },
    }, {
      '~standard': {
        version: 1,
        vendor: 'deep-ptc',
        validate: value => ({ value }),
      },
      parse: value => value,
    });
    if (res?.isError) {
      statusNote = 'Could not open file in side pane (open it manually at ' + filePath + ').';
      render();
    }
  } catch {
    statusNote = 'Side-pane file viewer is not available on this surface.';
    render();
  }
}

async function sendToChat(message) {
  if (!message || !canSendMessage()) return;
  try {
    await app.sendMessage({ role: 'user', content: [{ type: 'text', text: message }] });
  } catch (error) {
    statusNote = 'Saved, but could not send message to chat: ' + (error?.message ?? error);
  }
}

async function refresh({ clearError = true } = {}) {
  if (!canCallTools()) return;
  try {
    const args = {};
    if (selectedWorkspace) args.workspace = selectedWorkspace;
    const res = await app.callServerTool({ name: 'board_state', arguments: args });
    if (res?.isError) { statusError = errorFromResult(res); render(); return; }
    board = res?.structuredContent?.board ?? board;
    if (!selectedWorkspace && board?.project?.workspace) selectedWorkspace = board.project.workspace;
    if (clearError) statusError = '';
    render();
  } catch (error) {
    statusError = 'Refresh failed: ' + (error?.message ?? error);
    render();
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (!canCallTools() || document.hidden) return;
  pollTimer = setTimeout(async () => {
    await refresh();
    schedulePoll();
  }, 5000);
}

async function decideTask(task, decision, note = '') {
  if (busy || !canCallTools()) return;
  busy = true;
  statusError = '';
  try {
    const args = { id: task.id, version: task.version, decision, ...(note ? { note } : {}) };
    const res = await app.callServerTool({ name: 'task_decision', arguments: args });
    if (res?.isError) { statusError = errorFromResult(res); return; }
    if (res?.structuredContent?.message) await sendToChat(res.structuredContent.message);
    await refresh();
  } finally {
    busy = false;
    render();
  }
}

async function deleteTask(task) {
  if (busy || !canCallTools()) return;
  busy = true;
  statusError = '';
  try {
    const res = await app.callServerTool({ name: 'board_delete_task', arguments: { id: task.id } });
    if (res?.isError) { statusError = errorFromResult(res); return; }
    await refresh();
  } finally {
    busy = false;
    render();
  }
}

async function decideProposal(proposal, decision, note = '') {
  if (busy || !canCallTools()) return;
  busy = true;
  statusError = '';
  try {
    const args = { id: proposal.id, version: proposal.version, decision, ...(note ? { note } : {}) };
    const res = await app.callServerTool({ name: 'project_decision', arguments: args });
    if (res?.isError) { statusError = errorFromResult(res); return; }
    if (res?.structuredContent?.message) await sendToChat(res.structuredContent.message);
    await refresh();
  } finally {
    busy = false;
    render();
  }
}

async function updateConfig(patch) {
  if (busy || !canCallTools()) return;
  busy = true;
  statusError = '';
  statusNote = '';
  try {
    const res = await app.callServerTool({ name: 'board_set_config', arguments: patch });
    if (res?.isError) {
      statusError = errorFromResult(res);
      await refresh({ clearError: false });
      return;
    }
    if (board) board.config = res?.structuredContent?.config ?? { ...board.config, ...patch };
    statusNote = 'Settings saved.';
  } finally {
    busy = false;
    render();
  }
}

function phaseChip(phase, mode) {
  if (phase === 'pending') return h('span', { class: 'db-chip db-chip-wait', text: mode === 'adjust' ? 'Adjustment' : 'Pending' });
  if (phase === 'confirmed' || phase === 'done') return h('span', { class: 'db-chip db-chip-done', text: phase === 'done' ? 'Done' : 'Confirmed' });
  if (phase === 'paused') return h('span', { class: 'db-chip db-chip-warn', text: 'Paused' });
  if (phase === 'dropped') return h('span', { class: 'db-chip db-chip-danger', text: 'Dropped' });
  return h('span', { class: 'db-chip db-chip-muted', text: phase });
}

function renderTaskCard(task) {
  const items = task.items ?? [];
  const checks = items.filter(item => item.section === 'goal' || item.section === 'acceptance');
  const doneCount = checks.filter(item => item.done === true).length;
  const pct = checks.length ? Math.round((doneCount / checks.length) * 100) : 0;
  const noteInput = task.phase === 'pending'
    ? h('textarea', { class: 'db-textarea', placeholder: 'Optional note (required for Request changes)' })
    : null;

  const card = h('div', { class: 'db-card', 'data-task-id': task.id },
    h('div', { class: 'db-card-head' },
      h('div', {},
        h('h3', { class: 'db-card-title', text: task.title || 'Untitled task' }),
        h('p', { class: 'db-card-sub', text: `${task.id} · v${task.version}${task.conversationId ? ' · ' + task.conversationId.slice(0, 8) : ''}` }),
      ),
      phaseChip(task.phase, task.mode),
    ),
    task.requiresHostShutdown ? h('div', { class: 'db-error', text: 'Requires restarting the active host — request changes instead.' }) : null,
    task.pauseReason ? h('div', { class: 'db-alert', text: 'Paused: ' + task.pauseReason }) : null,
    checks.length > 0 ? h('div', { class: 'db-meter' },
      h('div', { class: 'db-meter-track' }, h('div', { class: 'db-meter-fill', style: { width: pct + '%' } })),
      h('span', { text: `${doneCount}/${checks.length}` }),
    ) : null,
    Array.isArray(task.changes) && task.changes.length > 0 ? h('div', { class: 'db-items' },
      ...task.changes.map(row => {
        if (row.op === 'add') return h('div', { class: 'db-diff-add', text: `+ ${row.id} ${row.after ?? ''}` });
        if (row.op === 'edit') return h('div', { class: 'db-diff-edit' }, `~ ${row.id}: `, h('del', { class: 'db-diff-del', text: row.before ?? '' }), ' → ', row.after ?? '');
        if (row.op === 'remove') return h('div', { class: 'db-diff-remove' }, `− ${row.id}: `, h('del', { class: 'db-diff-del', text: row.before ?? '' }));
        return h('div', { class: 'db-diff-remove', text: 'Give up task' + (row.because ? ' — ' + row.because : '') });
      }),
    ) : null,
    items.length > 0 && !(task.phase === 'pending' && task.mode === 'adjust') ? h('div', { class: 'db-items' },
      ...items.slice(0, 8).map(item => h('div', { class: 'db-item' + (item.done ? ' db-item-done' : '') },
        h('span', { class: 'db-item-id', text: item.id }),
        h('span', { class: 'db-item-text', text: item.text + (item.done ? ' ✓' : '') }),
      )),
      items.length > 8 ? h('div', { class: 'db-card-sub', text: `+${items.length - 8} more item(s)` }) : null,
    ) : null,
    noteInput,
    h('div', { class: 'db-actions' },
      task.phase === 'pending' && !task.requiresHostShutdown
        ? h('button', { type: 'button', class: 'db-btn db-btn-primary', disabled: busy, onclick: () => decideTask(task, 'confirm', noteInput?.value?.trim() ?? ''), text: task.mode === 'adjust' ? (task.drop ? 'Confirm drop' : 'Apply') : 'Confirm' })
        : null,
      task.phase === 'pending' && !task.drop
        ? h('button', { type: 'button', class: 'db-btn', disabled: busy, onclick: () => {
          const note = noteInput?.value?.trim() ?? '';
          if (!note) { statusError = 'Enter a note before requesting changes.'; render(); return; }
          decideTask(task, 'revise', note);
        }, text: 'Request changes' })
        : null,
      task.phase === 'pending' && task.mode === 'adjust'
        ? h('button', { type: 'button', class: 'db-btn', disabled: busy, onclick: () => decideTask(task, 'reject', noteInput?.value?.trim() ?? ''), text: 'Reject' })
        : null,
      task.phase === 'pending' && task.mode !== 'adjust'
        ? h('button', { type: 'button', class: 'db-btn db-btn-danger', disabled: busy, onclick: () => decideTask(task, 'cancel', noteInput?.value?.trim() ?? ''), text: 'Cancel' })
        : null,
      task.phase !== 'pending'
        ? h('button', { type: 'button', class: 'db-btn db-btn-ghost', disabled: busy, onclick: () => deleteTask(task), text: 'Remove' })
        : null,
    ),
  );
  return card;
}

function renderTasksTab() {
  const all = board?.tasks ?? [];
  const filtered = all.filter(task => {
    if (taskFilter === 'active') return ['draft', 'pending', 'confirmed', 'paused'].includes(task.phase);
    if (taskFilter === 'done') return ['done', 'dropped'].includes(task.phase);
    return true;
  });
  const filters = h('div', { class: 'db-toolbar' },
    h('div', { class: 'db-filters' },
      ...[['active', 'Active'], ['done', 'History'], ['all', 'All']].map(([key, label]) =>
        h('button', { type: 'button', class: 'db-pill' + (taskFilter === key ? ' is-active' : ''), onclick: () => { taskFilter = key; render(); }, text: label }),
      ),
    ),
  );
  if (filtered.length === 0) {
    return h('div', { class: 'db-main' }, filters, h('div', { class: 'db-empty', text: 'No tasks in this view.' }));
  }
  return h('div', { class: 'db-main' }, filters, ...filtered.map(renderTaskCard));
}

function renderProjectTab() {
  const workspaces = board?.workspaces ?? [];
  const proj = board?.project;
  const wsInput = h('input', { class: 'db-input', type: 'text', placeholder: 'Absolute workspace path…', value: selectedWorkspace });
  const select = workspaces.length > 0
    ? h('select', { class: 'db-select', onchange: e => { selectedWorkspace = e.target.value; refresh(); } },
        ...workspaces.map(ws => h('option', { value: ws, ...(ws === selectedWorkspace ? { selected: true } : {}), text: ws })),
      )
    : null;
  const controls = h('div', { class: 'db-ws-row' },
    select || wsInput,
    h('button', { type: 'button', class: 'db-btn', onclick: () => { selectedWorkspace = (select ? select.value : wsInput.value).trim(); refresh(); }, text: 'Load' }),
    proj?.exists && proj?.path
      ? h('button', { type: 'button', class: 'db-btn', onclick: () => openFileInPane(proj.path), text: 'Open file' })
      : null,
  );
  const children = [controls];
  if (!proj) {
    children.push(h('div', { class: 'db-empty', text: 'No workspace loaded yet. Enter an absolute workspace path above.' }));
    return h('div', { class: 'db-main' }, ...children);
  }
  if (proj.error) children.push(h('div', { class: 'db-error', text: proj.error }));
  if (proj.setup) {
    children.push(h('div', { class: 'db-alert', text: `Setup: ${proj.setup.status}${proj.setup.summary ? ' — ' + proj.setup.summary : ''}` }));
  }
  for (const proposal of proj.proposals ?? []) {
    const noteInput = h('textarea', { class: 'db-textarea', placeholder: 'Note (required for Request changes)' });
    children.push(h('div', { class: 'db-card' },
      h('div', { class: 'db-card-head' },
        h('div', {},
          h('h3', { class: 'db-card-title', text: proposal.title }),
          h('p', { class: 'db-card-sub', text: `${proposal.id} · ${proposal.category}` }),
        ),
        h('span', { class: 'db-chip db-chip-wait', text: 'Pending approval' }),
      ),
      h('div', { class: 'db-items' },
        ...(proposal.rows ?? []).map(row => {
          if (row.op === 'add') return h('div', { class: 'db-diff-add', text: `+ ${row.after ?? ''}` });
          if (row.op === 'edit') return h('div', { class: 'db-diff-edit' }, `~ ${row.id}: `, h('del', { class: 'db-diff-del', text: row.before ?? '' }), ' → ', row.after ?? '');
          if (row.op === 'remove') return h('div', { class: 'db-diff-remove' }, `− ${row.id}: `, h('del', { class: 'db-diff-del', text: row.before ?? '' }));
          return h('div', { class: 'db-card-sub', text: `· ${row.id}` });
        }),
      ),
      noteInput,
      h('div', { class: 'db-actions' },
        h('button', { type: 'button', class: 'db-btn db-btn-primary', disabled: busy, onclick: () => decideProposal(proposal, 'approve', noteInput.value.trim()), text: 'Approve' }),
        h('button', { type: 'button', class: 'db-btn', disabled: busy, onclick: () => {
          const note = noteInput.value.trim();
          if (!note) { statusError = 'Enter a note before requesting changes.'; render(); return; }
          decideProposal(proposal, 'revise', note);
        }, text: 'Request changes' }),
        h('button', { type: 'button', class: 'db-btn db-btn-danger', disabled: busy, onclick: () => decideProposal(proposal, 'reject', noteInput.value.trim()), text: 'Reject' }),
      ),
    ));
  }
  if ((proj.cards ?? []).length === 0) {
    children.push(h('div', { class: 'db-empty', text: proj.exists ? 'PROJECT-CARDS.md has no cards.' : 'No PROJECT-CARDS.md in this workspace yet.' }));
  } else {
    for (const card of proj.cards) {
      children.push(h('div', { class: 'db-card' },
        h('div', { class: 'db-card-head' },
          h('div', {},
            h('h3', { class: 'db-card-title', text: card.title }),
            h('p', { class: 'db-card-sub', text: `${card.id} · ${card.kind}${card.category ? ' · ' + card.category : ''} · rev ${card.rev}` }),
          ),
          h('span', { class: 'db-chip db-chip-muted', text: `${card.items.length} item(s)` }),
        ),
        h('div', { class: 'db-items' },
          ...card.items.slice(0, 12).map(item => h('div', { class: 'db-item' },
            h('span', { class: 'db-item-id', text: item.id }),
            h('span', { class: 'db-item-text', text: item.text }),
          )),
          card.items.length > 12 ? h('div', { class: 'db-card-sub', text: `+${card.items.length - 12} more item(s)` }) : null,
        ),
      ));
    }
  }
  return h('div', { class: 'db-main' }, ...children);
}

function renderCardsTab() {
  const cards = board?.cards ?? [];
  if (cards.length === 0) return h('div', { class: 'db-main' }, h('div', { class: 'db-empty', text: 'No conversation cards yet.' }));
  return h('div', { class: 'db-main' }, ...cards.map(snap =>
    h('div', { class: 'db-card' },
      h('div', { class: 'db-card-head' },
        h('div', {},
          h('h3', { class: 'db-card-title', text: snap.card?.title || snap.id }),
          h('p', { class: 'db-card-sub', text: `${snap.id} · rev ${snap.rev} · ${snap.kind}${snap.conversationId ? ' · ' + snap.conversationId.slice(0, 8) : ''}` }),
        ),
        snap.phase === 'open' && snap.waiting
          ? h('span', { class: 'db-chip db-chip-wait', text: 'Waiting' })
          : h('span', { class: 'db-chip db-chip-muted', text: snap.phase }),
      ),
      snap.card?.subtitle ? h('div', { class: 'db-card-sub', text: snap.card.subtitle }) : null,
    ),
  ));
}

function renderSettingsTab() {
  const cfg = board?.config ?? { strictGate: false, injectProjectCards: true, injectTaskState: true };
  return h('div', { class: 'db-main' },
    h('div', { class: 'db-setting-row' },
      h('div', {},
        h('div', { class: 'db-setting-title', text: 'Strict pre-draft gate (PreToolUse)' }),
        h('div', { class: 'db-setting-desc', text: 'Block mutating tools (file edits, shell, subagents) even before a task card draft exists. When off, gating only activates while a task is draft/pending/paused or a card is waiting.' }),
      ),
      h('input', { type: 'checkbox', class: 'db-switch', checked: cfg.strictGate === true, onchange: e => updateConfig({ strictGate: e.target.checked }) }),
    ),
    h('div', { class: 'db-setting-row' },
      h('div', {},
        h('div', { class: 'db-setting-title', text: 'Auto-inject active task state (PreInvocation)' }),
        h('div', { class: 'db-setting-desc', text: 'Inject the current conversation task card summary at the start of each user turn.' }),
      ),
      h('input', { type: 'checkbox', class: 'db-switch', checked: cfg.injectTaskState !== false, onchange: e => updateConfig({ injectTaskState: e.target.checked }) }),
    ),
    h('div', { class: 'db-setting-row' },
      h('div', {},
        h('div', { class: 'db-setting-title', text: 'Auto-inject PROJECT-CARDS.md (PreInvocation)' }),
        h('div', { class: 'db-setting-desc', text: 'Inject project setting rules (R*) and record counts from the active workspace on each user turn.' }),
      ),
      h('input', { type: 'checkbox', class: 'db-switch', checked: cfg.injectProjectCards !== false, onchange: e => updateConfig({ injectProjectCards: e.target.checked }) }),
    ),
  );
}

function render() {
  const tasks = board?.tasks ?? [];
  const activeCount = tasks.filter(t => ['draft', 'pending', 'confirmed', 'paused'].includes(t.phase)).length;
  const pendingProps = board?.project?.proposals?.length ?? 0;
  const waitingCards = (board?.cards ?? []).filter(c => c.phase === 'open' && c.waiting).length;

  const tabs = [
    ['tasks', 'Tasks', activeCount],
    ['project', 'Project', pendingProps],
    ['cards', 'Cards', waitingCards],
    ['settings', 'Settings', 0],
  ];

  const body = !board
    ? h('div', { class: 'db-main' }, h('div', { class: 'db-empty', text: 'Loading Deep PTC Board…' }))
    : activeTab === 'tasks' ? renderTasksTab()
    : activeTab === 'project' ? renderProjectTab()
    : activeTab === 'cards' ? renderCardsTab()
    : renderSettingsTab();

  const shell = h('div', { class: 'db-shell' },
    h('header', { class: 'db-header' },
      h('div', { class: 'db-brand' },
        h('h1', { class: 'db-title', text: 'Deep PTC Board' }),
        h('span', { class: 'db-badge', text: 'v0.4.0' }),
      ),
      h('button', { type: 'button', class: 'db-btn db-btn-small', onclick: refresh, text: 'Refresh' }),
    ),
    h('nav', { class: 'db-tabs', role: 'tablist' },
      ...tabs.map(([key, label, count]) =>
        h('button', {
          type: 'button', role: 'tab', 'aria-selected': activeTab === key ? 'true' : 'false',
          class: 'db-tab' + (activeTab === key ? ' is-active' : ''),
          onclick: () => { activeTab = key; statusNote = ''; render(); },
        }, label, count > 0 ? h('span', { class: 'db-tab-count', text: String(count) }) : null),
      ),
    ),
    board?.persistence && !board.persistence.ok
      ? h('div', {
          class: 'db-error',
          role: 'alert',
          'data-dp-persist-warning': 'true',
          style: { margin: '8px 14px 0' },
          text: `Storage is not writable (${board.persistence.code ? board.persistence.code + ': ' : ''}${board.persistence.error || 'write failed'}). Changes may not persist across restarts. Path: ${board.persistence.dataDir || '(unknown)'} — check folder permissions or antivirus exclusions.`,
        })
      : null,
    statusError ? h('div', { class: 'db-error', style: { margin: '8px 14px 0' }, text: statusError }) : null,
    statusNote ? h('div', { class: 'db-alert', style: { margin: '8px 14px 0' }, text: statusNote }) : null,
    body,
    h('footer', { class: 'db-footer' },
      h('span', { text: board?.activeConversationId ? 'Conv: ' + board.activeConversationId.slice(0, 12) : 'All conversations' }),
      h('span', { text: canSendMessage() ? 'Live' : 'Read-only chat bridge' }),
    ),
  );
  root.replaceChildren(shell);
}

function applyHostContext(ctx) {
  if (!ctx) return;
  try {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  } catch (error) {
    console.error('[deep-ptc board] theme error', error);
  }
}

app.ontoolresult = result => {
  const sc = result?.structuredContent;
  if (sc?.board) {
    board = sc.board;
    if (sc.initialTab) activeTab = sc.initialTab;
    if (!selectedWorkspace && board.project?.workspace) selectedWorkspace = board.project.workspace;
    render();
    schedulePoll();
  }
};
app.onhostcontextchanged = applyHostContext;
app.onerror = error => console.error('[deep-ptc board]', error);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(pollTimer);
  else schedulePoll();
});

render();
app.connect().then(() => {
  hostConnected = true;
  applyHostContext(app.getHostContext());
  if (!board) refresh();
  schedulePoll();
}).catch(error => {
  console.error('[deep-ptc board] connect failed', error);
  statusError = 'Could not connect to Antigravity host.';
  render();
});
