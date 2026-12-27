// Shared helpers for reading/writing Deep PTC hook context and gate configuration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOOK_CONTEXT_FILE = 'hook-context.json';
export const HOOK_CONFIG_FILE = 'hook-config.json';
export const DEFAULT_CONFIG = { strictGate: false, injectProjectCards: true, injectTaskState: true };

export function defaultDataDir() {
  const raw = process.env.PLUGIN_DATA || process.env.DEEP_PTC_DATA_DIR;
  if (raw && !raw.includes('${')) return path.resolve(raw);
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'deep-ptc');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    console.error('[deep-ptc] write failed (' + path.basename(file) + '): ' + error.message);
  }
}

export function readHookConfig(dataDir) {
  if (!dataDir) return { ...DEFAULT_CONFIG };
  const parsed = readJson(path.join(dataDir, HOOK_CONFIG_FILE), null);
  if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_CONFIG };
  return {
    strictGate: parsed.strictGate === true,
    injectProjectCards: parsed.injectProjectCards !== false,
    injectTaskState: parsed.injectTaskState !== false,
  };
}

export function writeHookConfig(dataDir, patch = {}) {
  const current = readHookConfig(dataDir);
  const next = {
    strictGate: typeof patch.strictGate === 'boolean' ? patch.strictGate : current.strictGate,
    injectProjectCards: typeof patch.injectProjectCards === 'boolean' ? patch.injectProjectCards : current.injectProjectCards,
    injectTaskState: typeof patch.injectTaskState === 'boolean' ? patch.injectTaskState : current.injectTaskState,
  };
  if (dataDir) writeJsonAtomic(path.join(dataDir, HOOK_CONFIG_FILE), next);
  return next;
}

export function readHookContext(dataDir) {
  if (!dataDir) return { lastConversationId: null, conversations: {} };
  const parsed = readJson(path.join(dataDir, HOOK_CONTEXT_FILE), null);
  if (!parsed || typeof parsed !== 'object') return { lastConversationId: null, conversations: {} };
  return {
    lastConversationId: typeof parsed.lastConversationId === 'string' ? parsed.lastConversationId : null,
    conversations: parsed.conversations && typeof parsed.conversations === 'object' ? parsed.conversations : {},
  };
}

export function recordHookContext(dataDir, { conversationId, workspacePaths, cwd, lastUserInput } = {}) {
  if (!dataDir || !conversationId) return null;
  const ctx = readHookContext(dataDir);
  const ws = Array.isArray(workspacePaths)
    ? workspacePaths.filter(item => typeof item === 'string' && item.trim() !== '')
    : [];
  ctx.lastConversationId = conversationId;
  ctx.conversations[conversationId] = {
    conversationId,
    workspacePaths: ws,
    ...(typeof cwd === 'string' && cwd ? { cwd } : {}),
    ...(typeof lastUserInput === 'string' ? { lastUserInput: lastUserInput.slice(0, 400) } : {}),
    updatedAt: Date.now(),
  };
  // Keep only the 50 most recent conversations to keep the file tiny.
  const entries = Object.entries(ctx.conversations);
  if (entries.length > 50) {
    entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    ctx.conversations = Object.fromEntries(entries.slice(0, 50));
  }
  writeJsonAtomic(path.join(dataDir, HOOK_CONTEXT_FILE), ctx);
  return ctx.conversations[conversationId];
}

export function resolveConversationWorkspace(dataDir, conversationId) {
  if (!dataDir || !conversationId) return undefined;
  const ctx = readHookContext(dataDir);
  const row = ctx.conversations[conversationId];
  return row?.workspacePaths?.[0] || row?.cwd || undefined;
}
