// Deep PTC cards for Google Antigravity: stdio entry point (bundled into plugin/server/index.mjs).
// Use createCardServer() from ./server.mjs for tests and other in-process hosts.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createCardServer, VERSION } from './server.mjs';

const argv = process.argv.slice(2);
function flag(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const rawDataDir = flag('--data-dir') ?? process.env.PLUGIN_DATA ?? process.env.DEEP_PTC_DATA_DIR;
// The host template ${PLUGIN_DATA} may arrive unexpanded in a local plugin; fall back to the
// conventional per-plugin data directory rather than running memory-only.
const dataDir = rawDataDir && !rawDataDir.includes('${')
  ? path.resolve(rawDataDir)
  : path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'deep-ptc');
const uiPath = path.resolve(flag('--ui') ?? process.env.DEEP_PTC_UI_HTML ?? path.join(here, '..', 'ui', 'card.html'));

const { server } = createCardServer({ dataDir, uiPath });
const transport = new StdioServerTransport();

server.connect(transport).then(() => {
  console.error(`[deep-ptc] cards server ${VERSION} ready (ui: ${uiPath}; data: ${dataDir ?? 'memory only'})`);
}).catch((error) => {
  console.error('[deep-ptc] server failed: ' + (error?.stack ?? error));
  process.exit(1);
});
