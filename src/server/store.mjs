// Durable card state: one JSON document in the plugin data directory (${PLUGIN_DATA}).
import fs from 'node:fs';
import path from 'node:path';

export class CardStore {
  constructor({ dataDir } = {}) {
    this.dataDir = dataDir ?? null;
    this.file = this.dataDir ? path.join(this.dataDir, 'cards.json') : null;
    this.state = { version: 1, seq: 0, cards: {} };
    this.lastPersistError = null;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && parsed.cards && typeof parsed.cards === 'object') {
        this.state = { version: 1, seq: Number.isSafeInteger(parsed.seq) ? parsed.seq : 0, cards: parsed.cards };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('[deep-ptc] cards load failed: ' + error.message);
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
        console.error('[deep-ptc] cards persist failed: ' + message);
      }
      this.lastPersistError = { key, file: path.basename(this.file), code, error: message, at: Date.now() };
      return { ok: false, code, error: message };
    }
  }

  nextDefaultId(kind) {
    let id;
    do {
      this.state.seq += 1;
      id = `${kind}-${this.state.seq}`;
    } while (this.state.cards[id] !== undefined);
    return id;
  }

  get(id) {
    return this.state.cards[id];
  }

  all() {
    return Object.values(this.state.cards);
  }

  post(kind, idOrUndefined, body, { conversationId } = {}) {
    let id = idOrUndefined;
    const existing = id !== undefined ? this.state.cards[id] : undefined;
    if (existing && existing.kind !== kind) {
      throw new Error(`Card id "${id}" is already used by a ${existing.kind === 'question' ? 'question' : 'card'} card`);
    }
    if (id === undefined) id = this.nextDefaultId(kind);
    const now = Date.now();
    const convId = typeof conversationId === 'string' && conversationId ? conversationId : existing?.conversationId;
    const card = {
      id,
      kind,
      rev: existing ? existing.rev + 1 : 1,
      phase: 'open',
      body,
      ...(convId ? { conversationId: convId } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.state.cards[id] = card;
    this.persist();
    return card;
  }

  findWaiting({ conversationId } = {}) {
    return this.all().filter(card => {
      if (card.phase !== 'open') return false;
      const waits = card.kind === 'question' || (card.body?.actions?.length ?? 0) > 0;
      if (!waits) return false;
      if (conversationId && card.conversationId && card.conversationId !== conversationId) return false;
      return true;
    }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  settleQuestion(id, rev, answers) {
    const card = this.state.cards[id];
    if (!card) throw new Error('Unknown card id');
    if (card.kind !== 'question') throw new Error('Not a question card');
    if (card.rev !== rev) return { stale: true, card };
    if (card.phase !== 'open') return { duplicate: true, card };
    card.phase = 'answered';
    card.answers = answers;
    card.updatedAt = Date.now();
    this.persist();
    return { card };
  }

  settleAction(id, rev, result) {
    const card = this.state.cards[id];
    if (!card) throw new Error('Unknown card id');
    if (card.kind !== 'card') throw new Error('Not a display card');
    if (card.rev !== rev) return { stale: true, card };
    if (card.phase !== 'open') return { duplicate: true, card };
    card.phase = 'answered';
    card.result = result;
    card.updatedAt = Date.now();
    this.persist();
    return { card };
  }

  dismiss(id) {
    const card = this.state.cards[id];
    if (!card) throw new Error('Unknown card id');
    if (card.kind === 'question' || (card.body?.actions?.length ?? 0) > 0) {
      throw new Error('This card waits for the user; only the user can close it. Post a new version with the same id to change it.');
    }
    if (card.phase === 'dismissed') return card;
    card.phase = 'dismissed';
    card.updatedAt = Date.now();
    this.persist();
    return card;
  }

  snapshot(card) {
    return {
      v: 1,
      kind: card.kind,
      id: card.id,
      rev: card.rev,
      phase: card.phase,
      waiting: card.kind === 'question' || (card.body?.actions?.length ?? 0) > 0,
      card: card.body,
      ...card.answers ? { answers: card.answers } : {},
      ...card.result ? { result: card.result } : {},
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      ...(card.conversationId ? { conversationId: card.conversationId } : {}),
    };
  }
}
