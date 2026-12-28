// UI test: drive the built card HTML in real Chrome through the official MCP Apps host bridge.
// Chrome is launched with inherited/ignored stdio and connected over CDP (no piped child processes).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';
import { connect, makeTempDir } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_HTML = path.join(root, 'plugin', 'ui', 'card.html');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const HOST_PAGE = [
  '<!doctype html><html><head><meta charset="utf-8"><title>Deep PTC test host</title>',
  '<style>html,body{margin:0;padding:24px;background:#14161a} iframe{display:block;width:760px;height:640px;border:0;background:transparent}</style>',
  '</head><body>',
  '<script>',
  'window.addEventListener("message", function (event) {',
  '  var frame = document.getElementById("app");',
  '  if (!frame || event.source !== frame.contentWindow) return;',
  '  if (typeof window.__dpToHost === "function") window.__dpToHost(event.data);',
  '});',
  '</script>',
  '<iframe id="app" sandbox="allow-scripts allow-forms"></iframe>',
  '</body></html>',
].join('\n');

let httpServer;
let baseUrl;
let browserInfo;
let uiFailures = 0;

async function launchBrowser() {
  if (process.env.DP_CHROME_CDP) {
    const browser = await chromium.connectOverCDP(process.env.DP_CHROME_CDP);
    return { browser, child: null, tmp: null, external: true };
  }
  const candidates = [
    process.env.DP_CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  const exe = candidates.find(candidate => fs.existsSync(candidate));
  if (!exe) return null;
  const tmp = await makeTempDir('chrome-');
  const port = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  const logPath = path.join(tmp, 'chrome.log');
  const log = fs.openSync(logPath, 'a');
  const child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--no-sandbox', '--disable-crash-reporter',
    '--remote-debugging-port=' + port, '--user-data-dir=' + tmp, 'about:blank',
  ], { stdio: ['ignore', log, log] });
  child.unref();
  try { fs.closeSync(log); } catch { /* ignore */ }
  let ready = null;
  for (let i = 0; i < 150 && !ready; i++) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/version');
      if (response.ok) ready = await response.json();
    } catch { /* not ready yet */ }
    if (!ready) await delay(100);
  }
  if (!ready) {
    let logText = '';
    try { logText = await fsp.readFile(logPath, 'utf8'); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    throw new Error('Chrome did not expose a DevTools endpoint' + (child.exitCode !== null ? ' (exit ' + child.exitCode + ')' : '') + ': ' + logText.slice(0, 1200));
  }
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  return { browser, child, tmp, external: false, port };
}

before(async () => {
  assert.ok(fs.existsSync(UI_HTML), 'plugin/ui/card.html is missing; run npm run build first');
  httpServer = http.createServer(async (req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(HOST_PAGE); return; }
    if (url === '/card.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(await fsp.readFile(UI_HTML, 'utf8')); return; }
    if (url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404); res.end('not found');
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + httpServer.address().port;
  browserInfo = await launchBrowser();
});

after(async () => {
  if (browserInfo?.child?.pid) {
    try { spawnSync('taskkill', ['/PID', String(browserInfo.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 }); } catch { /* ignore */ }
  }
  if (browserInfo?.browser && !browserInfo.external) {
    try { await Promise.race([browserInfo.browser.close().catch(() => {}), delay(1500)]); } catch { /* ignore */ }
  }
  if (browserInfo?.tmp) { try { await fsp.rm(browserInfo.tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
  if (httpServer) {
    try { httpServer.closeAllConnections?.(); } catch { /* ignore */ }
    await new Promise(resolve => httpServer.close(resolve));
  }
  if (browserInfo?.external) {
    // connectOverCDP has no disconnect-only API. Leave the externally started browser running,
    // but exit after the test lines have been reported instead of hanging on the CDP socket.
    setTimeout(() => process.exit((process.exitCode ?? 0) || (uiFailures > 0 ? 1 : 0)), 250);
  }
});

const textOf = result => (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
const messageText = params => (params.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');

class PageTransport {
  constructor(page) {
    this.page = page;
    this.onmessage = undefined;
    this.onclose = undefined;
    this.onerror = undefined;
  }
  async start() {}
  async send(message) {
    await this.page.evaluate(msg => {
      const frame = document.getElementById('app');
      if (frame && frame.contentWindow) frame.contentWindow.postMessage(msg, '*');
    }, message);
  }
  async close() {}
}

async function waitForFrame(page) {
  for (let i = 0; i < 100; i++) {
    const frame = page.frames().find(candidate => candidate.url().includes('/card.html'));
    if (frame) return frame;
    await delay(100);
  }
  throw new Error('card iframe did not load');
}

async function waitFor(condition, timeout, label) {
  const start = Date.now();
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for ' + label);
    await delay(50);
  }
}

async function openHost(ctx, tool, args) {
  assert.ok(browserInfo?.browser, 'no local Chrome or Edge found for UI tests');
  const result = await ctx.client.callTool({ name: tool, arguments: args });
  assert.ok(!result.isError, textOf(result));
  const context = browserInfo.browser.contexts()[0] ?? await browserInfo.browser.newContext();
  const page = await context.newPage();
  const events = { messages: [], errors: [] };
  page.on('pageerror', error => events.errors.push('pageerror: ' + error.message));
  page.on('console', msg => { if (msg.type() === 'error') events.errors.push('console: ' + msg.text()); });
  const transport = new PageTransport(page);
  await page.exposeFunction('__dpToHost', message => {
    try { transport.onmessage?.(message); } catch (error) { events.errors.push('bridge: ' + error.message); }
  });
  await page.goto(baseUrl + '/');
  const bridge = new AppBridge(ctx.client, { name: 'Deep PTC Test Host', version: '1.0.0' }, {
    openLinks: {},
    serverTools: {},
    serverResources: {},
    logging: {},
    message: { text: {} },
    updateModelContext: { text: {} },
  }, {
    hostContext: {
      theme: 'dark',
      platform: 'web',
      locale: 'en-US',
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: { maxHeight: 800 },
      styles: {
        variables: {
          '--color-background-primary': '#1c1e22',
          '--color-background-secondary': '#24272c',
          '--color-background-tertiary': '#2c3036',
          '--color-text-primary': '#eceef2',
          '--color-text-secondary': '#a8afba',
          '--color-text-tertiary': '#808896',
          '--color-border-primary': '#363a42',
          '--color-border-secondary': '#2c3037',
          '--color-text-info': '#7ea6ff',
          '--color-text-success': '#62c78f',
          '--color-text-warning': '#e0a54a',
          '--color-text-danger': '#ef8484',
          '--font-sans': "'Segoe UI', system-ui, sans-serif",
        },
      },
    },
  });
  bridge.onmessage = async params => { events.messages.push(params); return {}; };
  bridge.onopenlink = async () => ({});
  bridge.onupdatemodelcontext = async () => ({});
  bridge.onsizechange = () => {};
  bridge.onloggingmessage = () => {};
  const initialized = new Promise((resolve, reject) => {
    bridge.oninitialized = () => resolve();
    const timer = setTimeout(() => reject(new Error('card view did not initialize')), 10000);
    timer.unref?.();
  });
  await bridge.connect(transport);
  await page.evaluate(() => { document.getElementById('app').src = '/card.html'; });
  await initialized;
  await bridge.sendToolInput({ arguments: args });
  await bridge.sendToolResult(result);
  const frame = await waitForFrame(page);
  await frame.locator('.dp-card').waitFor({ timeout: 8000 });
  return {
    page, frame, bridge, events, result,
    async close() {
      try { await Promise.race([bridge.close(), delay(1200)]); } catch { /* ignore */ }
      try { await Promise.race([page.close(), delay(1200)]); } catch { /* ignore */ }
    },
  };
}

function uiTest(name, fn) {
  test(name, { timeout: 45000 }, async t => {
    if (!browserInfo?.browser) { t.skip('No local Chrome or Edge found; set DP_CHROME_PATH or DP_CHROME_CDP'); return; }
    try { await fn(t); }
    catch (error) { uiFailures += 1; console.error('TEST FAILURE [' + name + ']: ' + (error?.stack ?? error)); throw error; }
  });
}

uiTest('question card renders, waits, and sends a DSH-shaped answer message', async t => {
  const ctx = await connect();
  let host;
  try {
    host = await openHost(ctx, 'ask_user', {
      title: 'Choose a plan',
      subtitle: 'Needed before the build',
      questions: [
        { id: 'plan', prompt: 'Which plan?', type: 'single', options: [
          { value: 'canary', label: 'Canary first', hint: 'Safest' },
          { value: 'full', label: 'Full rollout' },
        ], recommended: 'canary' },
        { id: 'many', prompt: 'Which checks?', type: 'multi', options: [
          { value: 'unit', label: 'Unit tests' }, { value: 'e2e', label: 'E2E tests' },
        ], recommended: ['unit'] },
        { id: 'notes', prompt: 'Anything to mention?', type: 'text', optional: true },
      ],
    });
    const { frame, events } = host;
    assert.equal(await frame.locator('.dp-title').textContent(), 'Choose a plan');
    assert.equal(await frame.locator('.dp-subtitle').textContent(), 'Needed before the build');
    assert.match(await frame.locator('.dp-chip-wait').textContent(), /Waiting for you/);
    assert.equal(await frame.locator('.dp-question[data-qid="plan"] input[data-option][value="canary"]').isChecked(), true);
    assert.equal(await frame.locator('.dp-question[data-qid="many"] input[data-option][value="unit"]').isChecked(), true);
    await frame.locator('.dp-question[data-qid="plan"] input[data-option][value="full"]').check();
    await frame.locator('.dp-question[data-qid="many"] input[data-option][value="unit"]').uncheck();
    await frame.locator('.dp-question[data-qid="many"] input[data-option][value="e2e"]').check();
    await frame.locator('.dp-question[data-qid="notes"] [data-text-answer]').fill('Ship after lunch');
    await frame.getByRole('button', { name: 'Send answer' }).click();
    const message = await waitFor(() => events.messages[0], 6000, 'answer message');
    const text = messageText(message);
    const lines = text.split('\n');
    assert.equal(lines[0], '[Card answer: question-1 «Choose a plan»]');
    assert.ok(lines[1].startsWith('[Deep PTC result] '));
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.event, 'answered');
    assert.deepEqual(receipt.answers, { plan: 'full', many: ['e2e'], notes: 'Ship after lunch' });
    assert.match(text, /plan = full «Full rollout»/);
    assert.match(text, /many = \[e2e\] «E2E tests»/);
    assert.match(text, /notes = «Ship after lunch»/);
    assert.match(text, /These answers settle the card/);
    await frame.locator('.dp-chip-done').waitFor({ timeout: 4000 });
    assert.equal(await frame.getByRole('button', { name: 'Send answer' }).count(), 0);
    const answers = await frame.locator('.dp-answer-text').allTextContents();
    assert.deepEqual(answers, ['Full rollout', 'E2E tests', '“Ship after lunch”']);
    const stored = await ctx.client.callTool({ name: 'get_card', arguments: { id: 'question-1' } });
    assert.equal(stored.structuredContent.card.phase, 'answered');
    assert.deepEqual(events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('display card does not wait; action card sends a button receipt', async t => {
  const ctx = await connect();
  let display;
  let action;
  try {
    display = await openHost(ctx, 'ui_card', {
      action: 'show', id: 'build', title: 'Build', subtitle: 'main', icon: 'check', tone: 'success',
      blocks: [
        { type: 'stats', items: [{ label: 'Tests', value: '128' }, { label: 'Duration', value: '42s', delta: '8s faster', trend: 'up' }] },
        { type: 'bars', title: 'Coverage', unit: '%', items: [{ label: 'core', value: 92, tone: 'success' }, { label: 'ui', value: 81 }] },
        { type: 'line', title: 'Duration', unit: 's', points: [48, 45, 42], labels: ['a', 'b', 'c'] },
        { type: 'table', columns: ['Suite', 'Passed'], rows: [['unit', '96'], ['integration', '32']] },
        { type: 'tags', items: [{ label: 'main' }, { label: 'clean', tone: 'success' }] },
      ],
      note: 'Run locally.',
    });
    const frame = display.frame;
    assert.equal(await frame.locator('.dp-title').textContent(), 'Build');
    assert.equal(await frame.locator('.dp-stat-value').first().textContent(), '128');
    assert.equal(await frame.locator('.dp-tag').count(), 2);
    assert.equal(await frame.locator('.dp-table tbody tr').count(), 2);
    assert.equal(await frame.locator('.dp-actions').count(), 0);
    await delay(400);
    assert.equal(display.events.messages.length, 0);
    assert.deepEqual(display.events.errors, []);

    action = await openHost(ctx, 'ui_card', {
      action: 'show', id: 'deploy', title: 'Deploy',
      blocks: [
        { type: 'choice', name: 'plan', label: 'Plan', options: [{ value: 'blue', label: 'Blue-green' }, { value: 'canary', label: 'Canary' }] },
        { type: 'field', name: 'count', label: 'Instances', kind: 'number', value: 2, min: 1, max: 10, step: 1 },
      ],
      actions: [
        { id: 'go', label: 'Deploy', style: 'primary', reply: 'Deploy {plan} x{count}' },
        { id: 'cancel', label: 'Cancel', reply: true },
      ],
    });
    const af = action.frame;
    assert.match(await af.locator('.dp-chip-wait').textContent(), /Waiting for you/);
    await af.locator('[data-dp-input-name="plan"] input[data-option][value="blue"]').check();
    await af.locator('[data-dp-input-name="count"] input').fill('3');
    await af.getByRole('button', { name: 'Deploy', exact: true }).click();
    const message = await waitFor(() => action.events.messages[0], 6000, 'button message');
    const text = messageText(message);
    const lines = text.split('\n');
    assert.equal(lines[0], '[Card button: deploy rev 1 «Deploy» → go «Deploy»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.event, 'action');
    assert.deepEqual(receipt.values, { plan: 'blue', count: '3' });
    assert.match(text, /Deploy blue x3/);
    assert.match(text, /count = «3»/);
    await af.locator('.dp-result-text').waitFor({ timeout: 4000 });
    assert.match(await af.locator('.dp-result-text').textContent(), /Sent: Deploy/);
    assert.equal(await af.getByRole('button', { name: 'Deploy', exact: true }).count(), 0);
    assert.deepEqual(action.events.errors, []);
  } finally {
    await display?.close();
    await action?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('a new revision locks the older inline card through polling', async t => {
  const ctx = await connect();
  let host;
  try {
    host = await openHost(ctx, 'ui_card', { action: 'show', id: 'live', title: 'Live', subtitle: 'v1', blocks: [{ type: 'text', text: 'first' }] });
    assert.equal(await host.frame.locator('.dp-subtitle').textContent(), 'v1');
    const second = await ctx.client.callTool({ name: 'ui_card', arguments: { action: 'show', id: 'live', title: 'Live', subtitle: 'v2', blocks: [{ type: 'text', text: 'second' }] } });
    assert.ok(!second.isError, textOf(second));
    assert.equal(second.structuredContent.card.rev, 2);
    await host.frame.locator('.dp-stub').waitFor({ timeout: 6000 });
    assert.match(await host.frame.locator('.dp-stub').textContent(), /replaced by a newer version/);
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('required question blocks empty submit and Other answers are sent as custom', async t => {
  const ctx = await connect();
  let host;
  try {
    host = await openHost(ctx, 'ask_user', {
      title: 'Pick one',
      questions: [
        { id: 'color', prompt: 'Which color?', options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }] },
        { id: 'why', prompt: 'Why?', type: 'text' },
      ],
    });
    const frame = host.frame;
    assert.equal(await frame.locator('input[data-option]:checked').count(), 0);
    await frame.getByRole('button', { name: 'Send answer' }).click();
    await frame.locator('[data-dp-error]').waitFor();
    assert.match(await frame.locator('[data-dp-error]').textContent(), /Please answer: Which color\?/);
    assert.equal(host.events.messages.length, 0);
    const other = frame.locator('.dp-question[data-qid="color"] [data-custom-text]');
    await other.fill('Green');
    assert.equal(await frame.locator('.dp-question[data-qid="color"] [data-custom-radio]').isChecked(), true);
    await frame.locator('.dp-question[data-qid="why"] [data-text-answer]').fill('It is calm');
    await frame.getByRole('button', { name: 'Send answer' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'custom answer message');
    const receipt = JSON.parse(messageText(message).split('\n')[1].slice('[Deep PTC result] '.length));
    assert.deepEqual(receipt.answers, { color: { custom: 'Green' }, why: 'It is calm' });
    assert.match(messageText(message), /color = «Green»/);
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});
uiTest('an answer submitted outside the card is picked up by polling', async t => {
  const ctx = await connect();
  let host;
  try {
    host = await openHost(ctx, 'ask_user', {
      title: 'External answer',
      questions: [{ id: 'ready', prompt: 'Ready?', type: 'single', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }],
    });
    const snapshot = host.result.structuredContent.card;
    const answered = await ctx.client.callTool({ name: 'submit_answer', arguments: { id: snapshot.id, rev: 1, answers: { ready: 'yes' } } });
    assert.ok(!answered.isError, textOf(answered));
    await host.frame.locator('.dp-chip-done').waitFor({ timeout: 8000 });
    assert.equal(await host.frame.getByRole('button', { name: 'Send answer' }).count(), 0);
    assert.deepEqual(await host.frame.locator('.dp-answer-text').allTextContents(), ['Yes']);
    assert.equal(host.events.messages.length, 0);
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('task card posts, waits, and confirms through the card', async t => {
  const ctx = await connect();
  let host;
  try {
    const filed = await ctx.client.callTool({ name: 'task', arguments: { action: 'file', title: 'Add dark mode', items: [
      { section: 'goal', text: 'Add a dark theme toggle' },
      { section: 'acceptance', text: 'The toggle works and the tests pass' },
    ] } });
    assert.ok(!filed.isError, textOf(filed));
    const id = filed.structuredContent.task.id;
    host = await openHost(ctx, 'task', { action: 'propose', id });
    const frame = host.frame;
    assert.equal(await frame.locator('.dp-title').textContent(), 'Add dark mode');
    assert.match(await frame.locator('.dp-chip-wait').textContent(), /Pending confirmation/);
    assert.equal(await frame.locator('.dp-task-item').count(), 2);
    await frame.getByRole('button', { name: 'Confirm task' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'task confirmation message');
    const lines = messageText(message).split('\n');
    assert.equal(lines[0], '[Card answer: task-confirm-1 «Add dark mode»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.kind, 'task-confirm');
    assert.equal(receipt.event, 'confirmed');
    assert.equal(receipt.taskVersion, 1);
    await frame.locator('.dp-chip-done').waitFor({ timeout: 4000 });
    assert.equal(await frame.getByRole('button', { name: 'Confirm task' }).count(), 0);
    const state = await ctx.client.callTool({ name: 'get_task', arguments: { id } });
    assert.equal(state.structuredContent.task.phase, 'confirmed');
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('task card sends a revise decision with the user note', async t => {
  const ctx = await connect();
  let host;
  try {
    const filed = await ctx.client.callTool({ name: 'task', arguments: { action: 'file', title: 'Revise me', items: [
      { section: 'goal', text: 'Export the report' },
      { section: 'acceptance', text: 'The report downloads as CSV' },
    ] } });
    assert.ok(!filed.isError, textOf(filed));
    const id = filed.structuredContent.task.id;
    host = await openHost(ctx, 'task', { action: 'propose', id });
    const frame = host.frame;
    await frame.locator('[data-dp-task-note]').fill('Add a constraint about saved preferences');
    await frame.getByRole('button', { name: 'Request changes' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'task revise message');
    const lines = messageText(message).split('\n');
    assert.equal(lines[0], '[Card answer: task-confirm-1 «Revise me»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.event, 'revise');
    assert.equal(receipt.answers.note, 'Add a constraint about saved preferences');
    await frame.locator('.dp-chip-draft').waitFor({ timeout: 4000 });
    assert.equal(await frame.getByRole('button', { name: 'Confirm task' }).count(), 0);
    const state = await ctx.client.callTool({ name: 'get_task', arguments: { id } });
    assert.equal(state.structuredContent.task.phase, 'draft');
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('task adjustment card shows changes and applies them', async t => {
  const ctx = await connect();
  let host;
  try {
    const filed = await ctx.client.callTool({ name: 'task', arguments: { action: 'file', title: 'Sort the list', items: [
      { section: 'goal', text: 'Sort items alphabetically' },
      { section: 'acceptance', text: 'Items are sorted on every page' },
    ] } });
    assert.ok(!filed.isError, textOf(filed));
    const id = filed.structuredContent.task.id;
    const proposed = await ctx.client.callTool({ name: 'task', arguments: { action: 'propose', id } });
    assert.ok(!proposed.isError, textOf(proposed));
    const confirmed = await ctx.client.callTool({ name: 'task_decision', arguments: { id, version: 1, decision: 'confirm' } });
    assert.ok(!confirmed.isError, textOf(confirmed));
    host = await openHost(ctx, 'task', { action: 'adjust', id, rows: [
      { op: 'edit', id: 'G1', text: 'Sort items alphabetically by title' },
      { op: 'add', section: 'constraint', text: 'Do not change item ids' },
    ] });
    const frame = host.frame;
    assert.match(await frame.locator('.dp-task-changes').textContent(), /Proposed changes/);
    assert.ok(await frame.locator('.dp-change').count() >= 2);
    await frame.getByRole('button', { name: 'Apply changes' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'task adjustment message');
    const lines = messageText(message).split('\n');
    assert.equal(lines[0], '[Card answer: task-adjust-2 «Sort the list»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.kind, 'task-adjust');
    assert.equal(receipt.event, 'confirmed');
    assert.equal(receipt.taskVersion, 2);
    await frame.locator('.dp-chip-done').waitFor({ timeout: 4000 });
    const state = await ctx.client.callTool({ name: 'get_task', arguments: { id } });
    assert.equal(state.structuredContent.task.version, 2);
    assert.equal(state.structuredContent.task.items.find(item => item.id === 'G1').text, 'Sort items alphabetically by title');
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('project proposal card posts, waits, and approves through the card', async t => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  let host;
  try {
    host = await openHost(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Stack', category: 'stack', reason: 'Record the project stack', items: [
      { text: 'Use Node.js 20 or newer' },
      { text: 'Keep the plugin dependency-free' },
    ] });
    const frame = host.frame;
    assert.equal(await frame.locator('.dp-title').textContent(), 'Stack');
    assert.match(await frame.locator('.dp-chip-wait').textContent(), /Waiting for you/);
    assert.equal(await frame.locator('.dp-project[data-mode="proposal"]').count(), 1);
    assert.equal(await frame.locator('.dp-change-add').count(), 2);
    assert.ok(await frame.locator('.dp-change-keep').count() === 0);
    await frame.getByRole('button', { name: 'Approve' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'project approval message');
    const lines = messageText(message).split('\n');
    assert.equal(lines[0], '[Card answer: project-proposal-1 «Stack»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.kind, 'project-proposal');
    assert.equal(receipt.event, 'approved');
    assert.equal(receipt.card, 'stack');
    assert.equal(receipt.cardRev, 1);
    await frame.locator('.dp-chip-done').waitFor({ timeout: 4000 });
    assert.equal(await frame.getByRole('button', { name: 'Approve' }).count(), 0);
    const state = await ctx.client.callTool({ name: 'project_cards', arguments: { action: 'read', workspace: ws, card: 'stack' } });
    assert.equal(state.structuredContent.card.rev, 1);
    assert.equal(state.structuredContent.card.items.length, 2);
    assert.ok(fs.existsSync(path.join(ws, 'PROJECT-CARDS.md')), 'PROJECT-CARDS.md was written');
    assert.deepEqual(host.events.errors, []);
  } finally {
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

uiTest('project proposal card sends a revise note and picks up an outside decision by polling', async t => {
  const ctx = await connect();
  const ws = await makeTempDir('project-ws-');
  let host;
  let second;
  try {
    host = await openHost(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Workflow', category: 'workflow', items: [
      { text: 'Run the tests before reporting' },
    ] });
    const frame = host.frame;
    await frame.locator('[data-dp-project-note]').fill('Also mention the docs update');
    await frame.getByRole('button', { name: 'Request changes' }).click();
    const message = await waitFor(() => host.events.messages[0], 6000, 'project revise message');
    const lines = messageText(message).split('\n');
    assert.equal(lines[0], '[Card answer: project-proposal-1 «Workflow»]');
    const receipt = JSON.parse(lines[1].slice('[Deep PTC result] '.length));
    assert.equal(receipt.event, 'revise');
    assert.equal(receipt.answers.note, 'Also mention the docs update');
    await frame.locator('.dp-chip-draft').waitFor({ timeout: 4000 });
    assert.equal(await frame.getByRole('button', { name: 'Approve' }).count(), 0);
    assert.equal(fs.existsSync(path.join(ws, 'PROJECT-CARDS.md')), false);

    second = await openHost(ctx, 'project_cards', { action: 'propose', workspace: ws, title: 'Workflow', category: 'workflow', items: [
      { text: 'Run the tests and update the docs before reporting' },
    ] });
    const snapshot = second.result.structuredContent.project;
    const decided = await ctx.client.callTool({ name: 'project_decision', arguments: { id: snapshot.id, version: 1, decision: 'approve' } });
    assert.ok(!decided.isError, textOf(decided));
    await second.frame.locator('.dp-chip-done').waitFor({ timeout: 8000 });
    assert.equal(await second.frame.getByRole('button', { name: 'Approve' }).count(), 0);
    assert.ok(fs.existsSync(path.join(ws, 'PROJECT-CARDS.md')));
    assert.deepEqual(second.events.errors, []);
  } finally {
    await second?.close();
    await host?.close();
    await ctx.close();
    await ctx.cleanup();
    await fs.promises.rm(ws, { recursive: true, force: true });
  }
});

uiTest('UI fixes: task external revise updates instead of superseded, multi+Other keeps picks, clear preselected multi choice', async t => {
  const ctx = await connect();
  let taskHost;
  let qHost;
  let cardHost;
  try {
    // 1. Task external revise drops version from 1 -> 0; polling must show Draft, not "replaced by a newer version".
    const filed = await ctx.client.callTool({ name: 'task', arguments: { action: 'file', title: 'External revise', items: [
      { section: 'goal', text: 'Goal one' }, { section: 'acceptance', text: 'Check one' },
    ] } });
    const tid = filed.structuredContent.task.id;
    taskHost = await openHost(ctx, 'task', { action: 'propose', id: tid });
    const revised = await ctx.client.callTool({ name: 'task_decision', arguments: { id: tid, version: 1, decision: 'revise', note: 'Need more detail' } });
    assert.ok(!revised.isError, textOf(revised));
    await taskHost.frame.locator('.dp-chip-draft').waitFor({ timeout: 8000 });
    assert.equal(await taskHost.frame.locator('.dp-stub').count(), 0);
    assert.deepEqual(taskHost.events.errors, []);

    // 2. Multi question via task action=ask preserves group and keeps checked preset options when "Other" is also filled.
    qHost = await openHost(ctx, 'task', {
      action: 'ask',
      title: 'Checks',
      questions: [{ id: 'checks', prompt: 'Which checks?', type: 'multi', group: 'requirement', options: [
        { value: 'unit', label: 'Unit' }, { value: 'e2e', label: 'E2E' },
      ] }],
    });
    assert.equal(await qHost.frame.locator('.dp-q-group').textContent(), 'requirement');
    await qHost.frame.locator('.dp-question[data-qid="checks"] input[data-option][value="unit"]').check();
    await qHost.frame.locator('.dp-question[data-qid="checks"] [data-custom-text]').fill('Smoke');
    await qHost.frame.getByRole('button', { name: 'Send answer' }).click();
    const qMsg = await waitFor(() => qHost.events.messages[0], 6000, 'multi+Other answer');
    const qReceipt = JSON.parse(messageText(qMsg).split('\n')[1].slice('[Deep PTC result] '.length));
    assert.deepEqual(qReceipt.answers.checks, { values: ['unit'], custom: 'Smoke' });
    await qHost.frame.locator('.dp-chip-done').waitFor({ timeout: 4000 });
    assert.match(await qHost.frame.locator('.dp-answer-text').textContent(), /Unit, “Smoke”/);
    assert.deepEqual(qHost.events.errors, []);

    // 3. Preselected multiple choice block can be cleared without falling back to initial value.
    cardHost = await openHost(ctx, 'ui_card', {
      action: 'show', id: 'multi-clear', title: 'Clear test',
      blocks: [{ type: 'choice', name: 'deps', label: 'Deps', multiple: true, value: ['a'], options: [
        { value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' },
      ] }],
      actions: [{ id: 'go', label: 'Submit', reply: true }],
    });
    const box = cardHost.frame.locator('[data-dp-input-name="deps"] input[data-option][value="a"]');
    assert.equal(await box.isChecked(), true);
    await box.uncheck();
    await cardHost.frame.getByRole('button', { name: 'Submit' }).click();
    const cMsg = await waitFor(() => cardHost.events.messages[0], 6000, 'cleared multi choice message');
    const cReceipt = JSON.parse(messageText(cMsg).split('\n')[1].slice('[Deep PTC result] '.length));
    assert.equal(cReceipt.values, undefined);
    assert.deepEqual(cardHost.events.errors, []);
  } finally {
    await taskHost?.close();
    await qHost?.close();
    await cardHost?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('batch 2/3 UI: per-item notes, selective adjust ticks, table filter/sort, donut %, and board view', async t => {
  const ctx = await connect();
  let taskHost;
  let adjHost;
  let dispHost;
  let boardHost;
  try {
    // 1. Per-item revision note on propose card.
    const filed = await ctx.client.callTool({ name: 'task_manage', arguments: { action: 'file', title: 'Per-item notes', items: [
      { section: 'goal', text: 'Ship v0.4' }, { section: 'acceptance', text: 'All tests pass' },
    ] } });
    const tid = filed.structuredContent.task.id;
    taskHost = await openHost(ctx, 'task', { action: 'propose', id: tid });
    await taskHost.frame.locator('.dp-item-note-btn').first().click();
    await taskHost.frame.locator('[data-dp-item-note="G1"]').fill('Add version check');
    await taskHost.frame.getByRole('button', { name: 'Request changes' }).click();
    const revMsg = await waitFor(() => taskHost.events.messages[0], 6000, 'item-note revise message');
    const revReceipt = JSON.parse(messageText(revMsg).split('\n')[1].slice('[Deep PTC result] '.length));
    assert.deepEqual(revReceipt.answers.notes, { G1: 'Add version check' });
    assert.deepEqual(taskHost.events.errors, []);

    // 2. Address feedback, confirm, then selectively apply 1 of 2 adjust rows.
    await ctx.client.callTool({ name: 'task_manage', arguments: { action: 'file', id: tid, items: [{ id: 'G1', text: 'Ship v0.4.0' }] } });
    await ctx.client.callTool({ name: 'task', arguments: { action: 'propose', id: tid } });
    await ctx.client.callTool({ name: 'task_decision', arguments: { id: tid, version: 1, decision: 'confirm' } });
    adjHost = await openHost(ctx, 'task', { action: 'adjust', id: tid, rows: [
      { op: 'edit', id: 'G1', text: 'Ship v0.5.0' },
      { op: 'add', section: 'context', text: 'Windows 11' },
    ] });
    assert.equal(await adjHost.frame.locator('details.dp-task-preview').count(), 1);
    await adjHost.frame.locator('[data-dp-adjust-row="0"]').uncheck();
    await adjHost.frame.getByRole('button', { name: 'Apply changes' }).click();
    const adjMsg = await waitFor(() => adjHost.events.messages[0], 6000, 'partial adjust message');
    const adjReceipt = JSON.parse(messageText(adjMsg).split('\n')[1].slice('[Deep PTC result] '.length));
    assert.deepEqual(adjReceipt.answers.skipped, ['G1']);
    await adjHost.frame.locator('.dp-meter').waitFor({ timeout: 4000 });
    assert.deepEqual(adjHost.events.errors, []);

    // 3. Table filter/sort, donut %, and line min/max labels.
    dispHost = await openHost(ctx, 'ui_card', {
      action: 'show', id: 'rich', title: 'Metrics',
      blocks: [
        { type: 'donut', items: [{ label: 'Pass', value: 3 }, { label: 'Fail', value: 1 }] },
        { type: 'table', columns: ['Name', 'Score'], rows: [['Beta', '10'], ['Alpha', '30'], ['Gamma', '20'], ['Delta', '5']] },
      ],
    });
    assert.match(await dispHost.frame.locator('.dp-legend').textContent(), /75%/);
    await dispHost.frame.locator('.dp-table-filter').fill('Alpha');
    assert.equal(await dispHost.frame.locator('.dp-table tbody tr').count(), 1);
    await dispHost.frame.locator('.dp-table-filter').fill('');
    await dispHost.frame.locator('.dp-th-sort').nth(1).click();
    assert.equal(await dispHost.frame.locator('.dp-table tbody tr').first().locator('td').first().textContent(), 'Delta');
    assert.deepEqual(dispHost.events.errors, []);

    // 4. Open board HTML in real Chrome through AppBridge.
    const boardHtml = path.join(root, 'plugin', 'ui', 'board.html');
    const res = await ctx.client.callTool({ name: 'open_board', arguments: {} });
    assert.ok(!res.isError, textOf(res));
    const oldRoute = httpServer.listeners('request')[0];
    httpServer.removeAllListeners('request');
    httpServer.on('request', async (req, resp) => {
      if ((req.url ?? '').split('?')[0] === '/card.html') {
        resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        resp.end(await fsp.readFile(boardHtml, 'utf8'));
        return;
      }
      oldRoute(req, resp);
    });
    try {
      const ctxBrowser = browserInfo.browser.contexts()[0] ?? await browserInfo.browser.newContext();
      const page = await ctxBrowser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const transport = new PageTransport(page);
      await page.exposeFunction('__dpToHost', message => transport.onmessage?.(message));
      await page.goto(baseUrl + '/');
      const bridge = new AppBridge(ctx.client, { name: 'Board Test Host', version: '1.0.0' }, {
        serverTools: {}, message: { text: {} },
      }, { hostContext: { theme: 'dark', platform: 'web', styles: { variables: {} } } });
      bridge.onmessage = async () => ({});
      const init = new Promise(resolve => { bridge.oninitialized = resolve; });
      await bridge.connect(transport);
      await page.evaluate(() => { document.getElementById('app').src = '/card.html'; });
      await init;
      await bridge.sendToolResult(res);
      const frame = await waitForFrame(page);
      await frame.locator('.db-shell').waitFor({ timeout: 5000 });
      assert.match(await frame.locator('.db-title').textContent(), /Deep PTC Board/);
      await frame.getByRole('tab', { name: 'Settings' }).click();
      await frame.locator('.db-switch').first().check();
      await waitFor(async () => {
        const st = await ctx.client.callTool({ name: 'board_state', arguments: {} });
        return st.structuredContent.board.config.strictGate === true;
      }, 4000, 'strictGate toggle saved');
      assert.deepEqual(errors, []);
      boardHost = { async close() { await bridge.close(); await page.close(); } };
    } finally {
      httpServer.removeAllListeners('request');
      httpServer.on('request', oldRoute);
    }
  } finally {
    await boardHost?.close();
    await dispHost?.close();
    await adjHost?.close();
    await taskHost?.close();
    await ctx.close();
    await ctx.cleanup();
  }
});

uiTest('board shows persistence warning banner and surfaces config save error', async t => {
  const tmpDir = await makeTempDir('board-persist-');
  const blockingFile = path.join(tmpDir, 'not-a-dir');
  fs.writeFileSync(blockingFile, 'blocker', 'utf8');
  const boardHtml = path.join(root, 'plugin', 'ui', 'board.html');
  const ctx = await connect({ dataDir: blockingFile, uiPath: path.join(root, 'plugin', 'ui', 'card.html') });
  let boardHost;
  const oldRoute = httpServer.listeners('request')[0];
  try {
    const res = await ctx.client.callTool({ name: 'open_board', arguments: {} });
    assert.ok(!res.isError, textOf(res));
    assert.equal(res.structuredContent.board.persistence.ok, false);
    httpServer.removeAllListeners('request');
    httpServer.on('request', async (req, resp) => {
      if ((req.url ?? '').split('?')[0] === '/card.html') {
        resp.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        resp.end(await fsp.readFile(boardHtml, 'utf8'));
        return;
      }
      oldRoute(req, resp);
    });
    const ctxBrowser = browserInfo.browser.contexts()[0] ?? await browserInfo.browser.newContext();
    const page = await ctxBrowser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const transport = new PageTransport(page);
    await page.exposeFunction('__dpToHost', message => transport.onmessage?.(message));
    await page.goto(baseUrl + '/');
    const bridge = new AppBridge(ctx.client, { name: 'Board Persist Host', version: '1.0.0' }, {
      serverTools: {}, message: { text: {} },
    }, { hostContext: { theme: 'dark', platform: 'web', styles: { variables: {} } } });
    bridge.onmessage = async () => ({});
    const init = new Promise(resolve => { bridge.oninitialized = resolve; });
    await bridge.connect(transport);
    await page.evaluate(() => { document.getElementById('app').src = '/card.html'; });
    await init;
    await bridge.sendToolResult(res);
    const frame = await waitForFrame(page);
    const banner = frame.locator('[data-dp-persist-warning]');
    await banner.waitFor({ timeout: 5000 });
    assert.match(await banner.textContent(), /Storage is not writable/);
    await frame.getByRole('tab', { name: 'Settings' }).click();
    await frame.locator('.db-switch').first().check();
    await frame.locator('.db-error').filter({ hasText: 'Could not save hook settings' }).waitFor({ timeout: 4000 });
    assert.equal(await frame.locator('.db-alert').count(), 0, 'does not falsely report Settings saved');
    assert.equal(await frame.locator('.db-switch').first().isChecked(), false, 'reverts switch on failed save');
    assert.deepEqual(errors, []);
    boardHost = { async close() { await bridge.close(); await page.close(); } };
  } finally {
    httpServer.removeAllListeners('request');
    httpServer.on('request', oldRoute);
    await boardHost?.close();
    await ctx.close();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
