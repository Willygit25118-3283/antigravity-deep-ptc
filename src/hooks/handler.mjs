// Deep PTC lifecycle hook handler for Google Antigravity (hooks.json).
// Supports:
//   - pre-tool-use:  hard PreToolUse gate while a task is draft/pending/paused or a card is waiting
//   - pre-invocation: injects active task state & PROJECT-CARDS.md summary on invocationNum === 0
// All stdout output uses strict camelCase protojson matching Antigravity's hook contract.
import fs from 'node:fs';
import path from 'node:path';
import { defaultDataDir, readHookConfig, recordHookContext } from '../server/hook-state.mjs';
import { PROJECT_FILE, parseDoc, itemLine, ordered } from '../server/project-cards.mjs';

const MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'delete_file',
  'run_command',
  'invoke_subagent',
  'send_message',
  'schedule',
  'swarm',
  'run_workflow',
]);

const DEEP_PTC_SERVER = 'deep-ptc_cards';

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readStdin() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const READ_ONLY_COMMANDS = new Set([
  'get-childitem', 'gci', 'dir', 'ls',
  'get-content', 'gc', 'cat', 'type',
  'get-item', 'gi', 'get-itemproperty', 'gp',
  'get-location', 'gl', 'pwd',
  'get-filehash', 'get-command', 'gcm', 'get-help',
  'test-path', 'resolve-path',
  'select-string', 'sls',
  'get-date', 'get-process', 'gps',
  'stat', 'head', 'tail', 'wc', 'grep', 'rg', 'findstr',
  'which', 'where', 'whoami', 'hostname', 'echo', 'write-output',
]);

const PIPE_FILTER_COMMANDS = new Set([
  'select-object', 'select',
  'measure-object', 'measure',
  'format-table', 'ft',
  'format-list', 'fl',
  'sort-object', 'sort',
  'out-string',
  'select-string', 'sls',
  'head', 'tail', 'wc', 'grep', 'rg', 'findstr', 'write-output',
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'status', 'diff', 'log', 'show', 'rev-parse', 'describe',
  'ls-files', 'ls-tree', 'cat-file', 'check-ignore',
  'version', '--version', '--help', 'help',
]);

const VERSION_ONLY_COMMANDS = new Set([
  'node', 'npm', 'npx', 'python', 'python3', 'py', 'pwsh', 'powershell', 'git-lfs',
]);

const FORBIDDEN_READ_ONLY_FLAGS = /^(?:-outfile|--output|-o|--ext-diff|--exec|--exec-path|--upload-pack|--receive-pack|--pager|--git-dir|--work-tree|--pre)$/iu;
const FORBIDDEN_READ_ONLY_FLAG_PREFIX = /^(?:--output=|-outfile:|--ext-diff=|--exec=|--exec-path=|--upload-pack=|--receive-pack=|--pager=|--git-dir=|--work-tree=|--pre=)/iu;

function tokenizePipeSegments(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Fail closed on control chars, redirection, command chaining, substitutions, script blocks, or PowerShell escapes/vars.
  if (/[\r\n`$><&;{}]/u.test(trimmed)) return null;
  const segments = [];
  let tokens = [];
  let buf = '';
  let quote = null;
  let inToken = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '(' || ch === ')') return null;
    if (ch === '|') {
      if (inToken) { tokens.push(buf); buf = ''; inToken = false; }
      if (!tokens.length) return null;
      segments.push(tokens);
      tokens = [];
      continue;
    }
    if (/\s/u.test(ch)) {
      if (inToken) { tokens.push(buf); buf = ''; inToken = false; }
      continue;
    }
    buf += ch;
    inToken = true;
  }
  if (quote) return null;
  if (inToken) tokens.push(buf);
  if (!tokens.length) return null;
  segments.push(tokens);
  return segments;
}

function isReadOnlyGit(args) {
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === '--no-pager') { i += 1; continue; }
    if (arg === '-C') {
      if (i + 1 >= args.length || !args[i + 1]) return false;
      i += 2;
      continue;
    }
    if (arg === '-c' || arg.startsWith('-c')) return false;
    break;
  }
  const sub = args[i];
  if (!sub) return false;
  const rest = args.slice(i + 1);
  if (rest.some(tok => FORBIDDEN_READ_ONLY_FLAGS.test(tok) || FORBIDDEN_READ_ONLY_FLAG_PREFIX.test(tok))) return false;
  const subLower = sub.toLowerCase();
  if (GIT_READ_ONLY_SUBCOMMANDS.has(subLower)) return true;
  if (subLower === 'branch') {
    const hasMutating = rest.some(tok => /^(-[dDmMcCf]|--delete|--move|--copy|--create-reflog|--edit-description|--set-upstream-to|--unset-upstream|--force)/u.test(tok));
    if (hasMutating) return false;
    const isList = rest.some(tok => tok === '-l' || tok === '--list');
    const hasPositional = rest.some(tok => !tok.startsWith('-'));
    return !hasPositional || isList;
  }
  if (subLower === 'tag') {
    if (rest.length === 0) return true;
    const hasMutating = rest.some(tok => /^(-[dasumFf]|--delete|--annotate|--sign|--message|--file|--force)/u.test(tok));
    if (hasMutating) return false;
    return rest.some(tok => tok === '-l' || tok === '--list' || tok === '-v' || tok === '--verify');
  }
  if (subLower === 'remote') {
    if (rest.length === 0) return true;
    const first = rest[0].toLowerCase();
    return first === '-v' || first === '--verbose' || first === 'show' || first === 'get-url';
  }
  if (subLower === 'config') {
    const hasMutating = rest.some(tok => /^(--unset|--unset-all|--add|--replace-all|--edit|-e|--rename-section|--remove-section|--global|--system)$/iu.test(tok));
    if (hasMutating) return false;
    return rest.some(tok => /^(--get|--get-all|--get-regexp|--list|-l)$/iu.test(tok));
  }
  return false;
}

function isReadOnlySegment(tokens, isPiped) {
  const rawExe = tokens[0];
  if (!rawExe || /[\\/]/u.test(rawExe)) return false;
  const exe = rawExe.toLowerCase().replace(/\.(exe|cmd|bat)$/u, '');
  const args = tokens.slice(1);
  if (args.some(tok => FORBIDDEN_READ_ONLY_FLAGS.test(tok) || FORBIDDEN_READ_ONLY_FLAG_PREFIX.test(tok))) return false;
  if (exe === 'git') return !isPiped && isReadOnlyGit(args);
  if (exe === 'agy') {
    if (isPiped) return false;
    if (args.length === 1 && /^(-v|--version|-h|--help|version)$/iu.test(args[0])) return true;
    if (args.length >= 2 && args[0].toLowerCase() === 'plugin' && /^(list|validate)$/iu.test(args[1])) return true;
    return false;
  }
  if (VERSION_ONLY_COMMANDS.has(exe)) {
    return !isPiped && args.length === 1 && /^(-v|--version|-h|--help)$/iu.test(args[0]);
  }
  if (isPiped) return PIPE_FILTER_COMMANDS.has(exe);
  return READ_ONLY_COMMANDS.has(exe);
}

export function isReadOnlyCommand(commandLine) {
  const segments = tokenizePipeSegments(commandLine);
  if (!segments) return false;
  return segments.every((tokens, index) => isReadOnlySegment(tokens, index > 0));
}

function isMutatingToolCall(toolCall) {
  const name = String(toolCall?.name ?? '').toLowerCase();
  if (!name) return false;
  if (name === 'run_command') {
    const cmd = toolCall?.args?.CommandLine ?? toolCall?.args?.commandLine ?? toolCall?.args?.command ?? '';
    return !isReadOnlyCommand(cmd);
  }
  if (name === 'call_mcp_tool') {
    const serverName = String(toolCall?.args?.ServerName ?? toolCall?.args?.serverName ?? '');
    if (serverName === DEEP_PTC_SERVER) return false;
    return false; // Let MCP server permissions govern external MCP tools unless strict.
  }
  if (name.startsWith('mcp_deep-ptc') || name.startsWith('deep-ptc_')) return false;
  return MUTATING_TOOLS.has(name);
}

function matchesConversation(item, conversationId) {
  if (!item) return false;
  if (!conversationId) return true;
  if (typeof item.conversationId === 'string' && item.conversationId !== '') {
    return item.conversationId === conversationId;
  }
  // Unscoped legacy records only gate when no other scoped record exists — wait, do NOT let an old
  // unscoped record from another chat accidentally block a fresh conversation in PreToolUse!
  return false;
}

function activeTaskFor(tasksData, conversationId) {
  const tasks = tasksData?.tasks && typeof tasksData.tasks === 'object' ? Object.values(tasksData.tasks) : [];
  const active = tasks.filter(task =>
    ['draft', 'pending', 'confirmed', 'paused'].includes(task?.phase) && matchesConversation(task, conversationId),
  );
  if (active.length === 0) return undefined;
  active.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return active[0];
}

function waitingCardsFor(cardsData, conversationId) {
  const cards = cardsData?.cards && typeof cardsData.cards === 'object' ? Object.values(cardsData.cards) : [];
  return cards.filter(card => {
    if (card?.phase !== 'open') return false;
    const waits = card.kind === 'question' || (card.body?.actions?.length ?? 0) > 0;
    return waits && matchesConversation(card, conversationId);
  });
}

function waitingProjectsFor(projectsData, workspace) {
  if (!workspace || !projectsData?.workspaces?.[workspace]) return [];
  const list = projectsData.workspaces[workspace].proposals ?? [];
  return list.filter(row => row?.phase === 'pending');
}

function handlePreToolUse(input, dataDir) {
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId : '';
  const workspacePaths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  recordHookContext(dataDir, {
    conversationId,
    workspacePaths,
    cwd: input.cwd,
    lastUserInput: input.lastUserInput,
  });

  if (!isMutatingToolCall(input.toolCall)) {
    return { decision: 'allow' };
  }

  const config = readHookConfig(dataDir);
  const cardsData = readJsonSafe(path.join(dataDir, 'cards.json'));
  const tasksData = readJsonSafe(path.join(dataDir, 'tasks.json'));
  const projectsData = readJsonSafe(path.join(dataDir, 'projects.json'));

  const waitingCards = waitingCardsFor(cardsData, conversationId);
  if (waitingCards.length > 0) {
    const first = waitingCards[0];
    return {
      decision: 'deny',
      reason: `Deep PTC gate: card ${first.id} («${first.body?.title ?? 'Waiting card'}») is waiting for the user's response. End your turn and wait for the [Card answer] or [Card button] receipt before using ${input.toolCall?.name}.`,
    };
  }

  const workspace = workspacePaths[0];
  const pendingProposals = waitingProjectsFor(projectsData, workspace);
  if (pendingProposals.length > 0) {
    const first = pendingProposals[0];
    return {
      decision: 'deny',
      reason: `Deep PTC gate: project setting proposal ${first.id} («${first.title}») is waiting for user approval. End your turn and wait for the [Card answer] receipt before using ${input.toolCall?.name}.`,
    };
  }

  const task = activeTaskFor(tasksData, conversationId);
  if (task) {
    if (task.phase === 'pending') {
      return {
        decision: 'deny',
        reason: `Deep PTC gate: task card ${task.id} («${task.proposal?.title || task.title || 'Task card'}») is pending user confirmation. End your turn and wait for confirmation before using ${input.toolCall?.name}.`,
      };
    }
    if (task.phase === 'paused') {
      return {
        decision: 'deny',
        reason: `Deep PTC gate: task ${task.id} is paused (${task.pauseReason || 'user asked to wait'}). Wait for the user to write again and call task_manage action=resume before using ${input.toolCall?.name}.`,
      };
    }
    if (task.phase === 'draft') {
      return {
        decision: 'deny',
        reason: `Deep PTC gate: task ${task.id} is still an unconfirmed draft. Post it with task action=propose and wait for user confirmation before using ${input.toolCall?.name}.`,
      };
    }
    // confirmed -> allowed
    return { decision: 'allow' };
  }

  if (config.strictGate) {
    return {
      decision: 'deny',
      reason: `Deep PTC strict gate: no confirmed task card for this conversation yet. Draft one with task_manage action=file, propose it with task action=propose, and wait for the user's click before using ${input.toolCall?.name}.`,
    };
  }

  return { decision: 'allow' };
}

function summarizeTask(task) {
  const p = task.proposal;
  const items = task.phase === 'pending' && p?.items ? p.items : (task.items ?? []);
  const checks = items.filter(item => item.section === 'goal' || item.section === 'acceptance');
  const doneCount = checks.filter(item => item.done === true).length;
  const title = p?.title || task.title || 'Untitled task';
  const version = p?.version ?? task.version ?? 0;
  const lines = [
    `[Deep PTC active task] ${task.id} (${task.phase}, v${version}) «${title}» — checks ${doneCount}/${checks.length}`,
  ];
  if (task.phase === 'pending') {
    lines.push('WAIT: this task card is awaiting user confirmation. Do not edit files, run commands, or delegate.');
  } else if (task.phase === 'paused') {
    lines.push(`PAUSED: ${task.pauseReason || 'user asked to wait'}. Wait for the user, then call task_manage action=resume.`);
  } else if (task.phase === 'draft') {
    lines.push('DRAFT: finish filing items and call task action=propose before doing work.');
  }
  if (task.pendingFeedback) {
    const fb = task.pendingFeedback;
    const parts = [];
    if (fb.note) parts.push(fb.note);
    for (const [id, note] of Object.entries(fb.itemNotes ?? {})) parts.push(`${id}: ${note}`);
    if (parts.length > 0) lines.push('Unresolved revision feedback: ' + parts.join(' | '));
  }
  for (const item of items.slice(0, 12)) {
    const status = (item.section === 'goal' || item.section === 'acceptance') ? (item.done ? ' [done]' : ' [open]') : '';
    lines.push(`- ${item.id} (${item.section})${status}: ${item.text}`);
  }
  if (items.length > 12) lines.push(`... (+${items.length - 12} more item(s); call task_manage action=read id=${task.id})`);
  return lines.join('\n');
}

function summarizeProject(workspace, projectsData) {
  if (!workspace) return '';
  const file = path.join(workspace, PROJECT_FILE);
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const { doc } = parseDoc(source);
  if (!doc.cards.length) return '';
  const lines = [`[Deep PTC PROJECT-CARDS.md] ${workspace}`];
  const settings = ordered(doc.cards).filter(card => card.kind === 'setting');
  let charBudget = 1800;
  for (const card of settings) {
    const header = `### ${card.title} (${card.id}, ${card.category ?? 'other'}, rev ${card.rev})`;
    if (charBudget < header.length) break;
    lines.push(header);
    charBudget -= header.length;
    for (const item of card.items) {
      const row = itemLine(card, item);
      if (charBudget - row.length < 0) { lines.push('... (truncated)'); break; }
      lines.push(row);
      charBudget -= row.length;
    }
  }
  const counts = doc.cards.filter(card => card.kind !== 'setting').map(card => `${card.id}: ${card.items.length}`);
  if (counts.length) lines.push('Records: ' + counts.join(', ') + ' (call project_manage action=read card=<id> for details).');
  const pending = waitingProjectsFor(projectsData, workspace);
  if (pending.length) lines.push('Pending setting proposals: ' + pending.map(row => `${row.id} «${row.title}»`).join(', '));
  return lines.join('\n');
}

function handlePreInvocation(input, dataDir) {
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId : '';
  const workspacePaths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  recordHookContext(dataDir, {
    conversationId,
    workspacePaths,
    cwd: input.cwd,
    lastUserInput: input.lastUserInput,
  });

  // Only inject once per user turn to keep context compact and preserve prefix cache.
  if (Number.isInteger(input.invocationNum) && input.invocationNum > 0) {
    return {};
  }

  const config = readHookConfig(dataDir);
  const parts = [];
  const cardsData = readJsonSafe(path.join(dataDir, 'cards.json'));
  const tasksData = readJsonSafe(path.join(dataDir, 'tasks.json'));
  const projectsData = readJsonSafe(path.join(dataDir, 'projects.json'));

  const waitingCards = waitingCardsFor(cardsData, conversationId);
  if (waitingCards.length > 0) {
    parts.push('[Deep PTC waiting cards] ' + waitingCards.map(c => `${c.id} «${c.body?.title ?? ''}»`).join(', ') + '. Wait for user response before proceeding.');
  }

  if (config.injectTaskState) {
    const task = activeTaskFor(tasksData, conversationId);
    if (task) parts.push(summarizeTask(task));
  }

  if (config.injectProjectCards) {
    const projectSummary = summarizeProject(workspacePaths[0], projectsData);
    if (projectSummary) parts.push(projectSummary);
  }

  if (!parts.length) return {};
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: parts.join('\n\n'),
        },
      },
    ],
  };
}

export function runHook(event, input, dataDir = defaultDataDir()) {
  if (event === 'pre-tool-use') return handlePreToolUse(input, dataDir);
  if (event === 'pre-invocation') return handlePreInvocation(input, dataDir);
  return {};
}

// Run as CLI when executed directly by Antigravity's hook runner.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain || process.argv.includes('--cli')) {
  try {
    const event = process.argv[2] || '';
    const input = readStdin();
    const out = runHook(event, input, defaultDataDir());
    process.stdout.write(JSON.stringify(out));
  } catch {
    // Always fail open cleanly on unexpected errors.
    process.stdout.write(process.argv[2] === 'pre-tool-use' ? '{"decision":"allow"}' : '{}');
  }
}
