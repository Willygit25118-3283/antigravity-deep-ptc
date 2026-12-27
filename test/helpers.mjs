// Test harness: connect an in-memory MCP client to a card server (no child processes).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createCardServer } from '../src/server/server.mjs';

export const UI_URI = 'ui://deep-ptc/card.html';
const tmpRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tmp');

export async function makeTempDir(prefix = 'case-') {
  await fs.mkdir(tmpRoot, { recursive: true });
  return fs.mkdtemp(path.join(tmpRoot, prefix));
}

export async function connect({ ui = true, dataDir, uiPath } = {}) {
  const dir = dataDir ?? await makeTempDir();
  const htmlPath = uiPath ?? path.join(dir, 'ui.html');
  if (!uiPath) await fs.writeFile(htmlPath, '<!doctype html><html><body>stub card</body></html>', 'utf8');
  const { server, store } = createCardServer({ dataDir: dir, uiPath: htmlPath });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'deep-ptc-test', version: '1.0.0' }, {
    capabilities: ui ? { extensions: { 'io.modelcontextprotocol/ui': {} } } : {},
  });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client, server, store, dataDir: dir, uiPath: htmlPath,
    async close() {
      try { await client.close(); } catch { /* already closed */ }
      try { await server.close(); } catch { /* already closed */ }
    },
    async cleanup() { await fs.rm(dir, { recursive: true, force: true }); },
  };
}
