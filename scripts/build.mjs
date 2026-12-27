// Build the installable plugin: bundle the MCP server, inline the card UI, and sync the workspace copy.
// esbuild is invoked through its CLI binary with inherited stdio so the build also works under
// sandboxes that block Node's piped-stdio child processes (the JS API cannot spawn its service there).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = file => path.join(root, 'src', file);
const plugin = path.join(root, 'plugin');
const artifacts = path.join(root, 'artifacts');

function esbuildBinary() {
  const pkg = '@esbuild/' + process.platform + '-' + process.arch;
  const dir = path.dirname(require.resolve(pkg + '/package.json'));
  return process.platform === 'win32' ? path.join(dir, 'esbuild.exe') : path.join(dir, 'bin', 'esbuild');
}

function runEsbuild(args) {
  const result = spawnSync(esbuildBinary(), args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('esbuild exited with code ' + result.status);
}

async function bundleUi(entry, cssFile, templateFile, outFile, tmpName) {
  const uiBundle = path.join(artifacts, tmpName);
  runEsbuild([
    src(entry),
    '--bundle', '--format=iife', '--platform=browser', '--target=chrome110',
    '--minify', '--legal-comments=none',
    '--outfile=' + uiBundle,
    '--log-level=warning',
  ]);
  const js = (await fs.readFile(uiBundle, 'utf8')).replace(/<\/script/gi, '<\\/script');
  const css = await fs.readFile(src(cssFile), 'utf8');
  const template = await fs.readFile(src(templateFile), 'utf8');
  const html = template.replace('/*__STYLE__*/', () => css).replace('/*__SCRIPT__*/', () => js);
  await fs.writeFile(path.join(plugin, 'ui', outFile), html, 'utf8');
  await fs.rm(uiBundle, { force: true });
  return html.length;
}

async function main() {
  await fs.mkdir(path.join(plugin, 'server'), { recursive: true });
  await fs.mkdir(path.join(plugin, 'ui'), { recursive: true });
  await fs.mkdir(path.join(plugin, 'hooks'), { recursive: true });
  await fs.mkdir(artifacts, { recursive: true });

  runEsbuild([
    src('server/index.mjs'),
    '--bundle', '--platform=node', '--format=esm', '--target=node20',
    '--outfile=' + path.join(plugin, 'server', 'index.mjs'),
    '--banner:js=// Built by scripts/build.mjs from src/server. Do not edit this copy.',
    '--log-level=warning',
  ]);

  runEsbuild([
    src('hooks/handler.mjs'),
    '--bundle', '--platform=node', '--format=esm', '--target=node20',
    '--outfile=' + path.join(plugin, 'hooks', 'handler.mjs'),
    '--banner:js=// Built by scripts/build.mjs from src/hooks. Do not edit this copy.',
    '--log-level=warning',
  ]);

  const cardLen = await bundleUi('ui/main.js', 'ui/style.css', 'ui/card.template.html', 'card.html', 'ui.js');
  const boardLen = await bundleUi('ui/board.js', 'ui/board.css', 'ui/board.template.html', 'board.html', 'board.js');
  await fs.rm(artifacts, { recursive: true, force: true });

  // Workspace-level discovery for testing in the Antigravity App: <workspace>/.agents/plugins/<folder>.
  const devCopy = path.join(root, '.agents', 'plugins', 'deep-ptc');
  await fs.rm(devCopy, { recursive: true, force: true });
  await fs.mkdir(path.dirname(devCopy), { recursive: true });
  await fs.cp(plugin, devCopy, { recursive: true });

  const serverSize = (await fs.stat(path.join(plugin, 'server', 'index.mjs'))).size;
  const hookSize = (await fs.stat(path.join(plugin, 'hooks', 'handler.mjs'))).size;
  console.log(`built server (${serverSize} bytes), hook (${hookSize} bytes), card UI (${cardLen} chars), board UI (${boardLen} chars); synced .agents/plugins/deep-ptc`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
