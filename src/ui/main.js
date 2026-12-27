// Deep PTC card view: one self-contained script bundled into card.html by scripts/build.mjs.
// Uses the official MCP Apps SDK for the iframe handshake; all model-provided text is rendered as text.

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  applyHostFonts,
} from '@modelcontextprotocol/ext-apps';

const root = document.getElementById('root');
const app = new App({ name: 'Deep PTC Cards', version: '0.4.0' }, {});

let current = null;
let myId = null;
let myRev = null;
let myKind = 'card'; // card | task | project
let mode = 'loading'; // loading | card | superseded | closed | unavailable
let busy = false;
let hostConnected = false;
let pollTimer = null;
let pollFailures = 0;
const MAX_POLL_FAILURES = 5;
let lastKey = '';
let pendingMessage = null;
let notice = '';
let errorText = '';

function canCallTools() { return hostConnected && Boolean(app.getHostCapabilities()?.serverTools); }
function canSendMessage() { return hostConnected && Boolean(app.getHostCapabilities()?.message); }
function isReadOnly() { return hostConnected && !canCallTools(); }
function isUnknownIdResult(result) {
  const text = errorFromResult(result);
  return /^Unknown (?:card|task|project)/iu.test(text.trim());
}
function nextPollDelay() {
  return Math.min(30000, 4000 * (2 ** pollFailures));
}
function scheduleActivePoll(delay = 4000) {
  if (myKind === 'task') scheduleTaskPoll(delay);
  else if (myKind === 'project') scheduleProjectPoll(delay);
  else schedulePoll(delay);
}

// ---- DOM helpers ---------------------------------------------------------------------------------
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

const SVG_NS = 'http://www.w3.org/2000/svg';
function s(tag, props, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

// Static icon markup only; user/model text never goes through innerHTML.
const ICON_MARKUP = {
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.6" r=".9" fill="currentColor" stroke="none"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 20h16"/><path d="M7 16V9"/><path d="M12 16V5"/><path d="M17 16v-4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.6 2.6L16 9.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4l8.5 15h-17z"/><path d="M12 10v4"/><circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none"/></svg>',
  task: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="M4 6l1.2 1.2L7 5"/><path d="M4 12l1.2 1.2L7 11"/><path d="M4 18l1.2 1.2L7 17"/></svg>',
  server: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="4" y="4" width="16" height="7" rx="1.5"/><rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M8 7.5h.01"/><path d="M8 16.5h.01"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.6L20 10.8l-5.8 2.2L12 18.6l-2.2-5.6L4 10.8l5.8-2.2z"/><path d="M18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 6h12"/><path d="M8 12h12"/><path d="M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/></svg>',
  flow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="5" rx="1.2"/><rect x="14" y="15" width="7" height="5" rx="1.2"/><rect x="14" y="4" width="7" height="5" rx="1.2"/><path d="M10 6.5h4"/><path d="M17.5 9v6"/><path d="M6.5 9v5.5a3 3 0 003 3H14"/></svg>',
};
function icon(name) {
  const span = h('span', { class: 'dp-icon', 'aria-hidden': 'true' });
  span.innerHTML = ICON_MARKUP[name] ?? ICON_MARKUP.info;
  return span;
}

function toneClass(tone) { return tone && tone !== 'neutral' ? ' dp-tone-' + tone : ''; }

// ---- Block rendering -----------------------------------------------------------------------------
function blockTitle(block) {
  return block.title ? h('div', { class: 'dp-caption', text: block.title }) : null;
}

function renderStats(block) {
  return h('div', { class: 'dp-stats' }, block.items.map(item => h('div', { class: 'dp-stat' + toneClass(item.tone) },
    h('div', { class: 'dp-stat-label', text: item.label }),
    h('div', { class: 'dp-stat-value', text: item.value }),
    item.delta ? h('div', { class: 'dp-stat-delta' + (item.trend ? ' dp-trend-' + item.trend : ''), text: (item.trend === 'up' ? '▲ ' : item.trend === 'down' ? '▼ ' : item.trend === 'flat' ? '→ ' : '') + item.delta }) : null,
    item.hint ? h('div', { class: 'dp-stat-hint', text: item.hint }) : null,
  )));
}

function renderRows(block) {
  return h('div', { class: 'dp-rows' }, block.items.map(item => h('div', { class: 'dp-row' },
    h('span', { class: 'dp-row-label', text: item.label }),
    h('span', { class: 'dp-row-value', text: item.value ?? '' }),
  )));
}

function renderProgress(block) {
  return h('div', { class: 'dp-progress' }, block.items.map(item => {
    const max = item.max ?? 100;
    const pct = Math.max(0, Math.min(100, (item.value / max) * 100));
    return h('div', { class: 'dp-meter' + toneClass(item.tone) },
      h('div', { class: 'dp-meter-head' }, h('span', { class: 'dp-meter-label', text: item.label }), h('span', { class: 'dp-meter-value', text: `${item.value} / ${max}` })),
      h('div', { class: 'dp-meter-track' }, h('div', { class: 'dp-meter-fill', style: { width: pct + '%' } })),
    );
  }));
}

function renderBars(block) {
  const max = Math.max(...block.items.map(item => item.value), 0) || 1;
  return h('div', { class: 'dp-chart-block' }, blockTitle(block), h('div', { class: 'dp-bars' }, block.items.map(item => h('div', { class: 'dp-bar-row' + toneClass(item.tone) },
    h('span', { class: 'dp-bar-label', text: item.label }),
    h('div', { class: 'dp-bar-track' }, h('div', { class: 'dp-bar-fill', style: { width: Math.max(1, (item.value / max) * 100) + '%' } })),
    h('span', { class: 'dp-bar-value', text: `${item.value}${block.unit ?? ''}` }),
  ))));
}

function formatNum(value) {
  if (!Number.isFinite(value)) return String(value);
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

function renderLine(block) {
  const W = 320;
  const H = block.labels ? 108 : 92;
  const padL = 6;
  const padR = 6;
  const padT = 16;
  const padB = block.labels ? 22 : 14;
  const values = block.points;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const x = i => padL + (i / (values.length - 1)) * (W - padL - padR);
  const y = v => padT + (1 - (v - min) / range) * (H - padT - padB);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'dp-line', role: 'img', 'aria-label': (block.title ?? 'line chart') + (block.unit ? ' (' + block.unit + ')' : '') });
  svg.append(s('line', { x1: padL, y1: padT, x2: W - padR, y2: padT, class: 'dp-grid' }));
  svg.append(s('line', { x1: padL, y1: H - padB, x2: W - padR, y2: H - padB, class: 'dp-grid' }));
  svg.append(s('text', { x: padL, y: padT - 4, class: 'dp-axis-label' }, formatNum(max) + (block.unit ?? '')));
  svg.append(s('text', { x: padL, y: H - padB - 3, class: 'dp-axis-label' }, formatNum(min) + (block.unit ?? '')));
  const area = 'M ' + x(0) + ' ' + (H - padB) + ' L ' + values.map((v, i) => x(i) + ' ' + y(v)).join(' L ') + ' L ' + x(values.length - 1) + ' ' + (H - padB) + ' Z';
  svg.append(s('path', { d: area, class: 'dp-line-area' }));
  svg.append(s('polyline', { points: values.map((v, i) => x(i) + ',' + y(v)).join(' '), class: 'dp-line-path', fill: 'none' }));
  const tip = h('div', { class: 'dp-line-tip', hidden: true });
  values.forEach((v, i) => {
    const label = block.labels?.[i] ? block.labels[i] + ': ' : '#' + (i + 1) + ': ';
    const dot = s('circle', { cx: x(i), cy: y(v), r: 2.6, class: 'dp-line-dot' });
    dot.append(s('title', {}, label + formatNum(v) + (block.unit ?? '')));
    dot.addEventListener('mouseenter', () => { tip.textContent = label + formatNum(v) + (block.unit ?? ''); tip.hidden = false; });
    dot.addEventListener('mouseleave', () => { tip.hidden = true; });
    svg.append(dot);
  });
  if (block.labels) {
    const step = Math.max(1, Math.ceil(block.labels.length / 6));
    block.labels.forEach((label, i) => {
      if (i % step !== 0 && i !== block.labels.length - 1) return;
      svg.append(s('text', { x: x(i), y: H - 5, class: 'dp-axis-label', 'text-anchor': i === 0 ? 'start' : i === block.labels.length - 1 ? 'end' : 'middle' }, label));
    });
  }
  const caption = [block.title, block.unit ? '(' + block.unit + ')' : null].filter(Boolean).join(' ');
  return h('div', { class: 'dp-chart-block' },
    caption || tip ? h('div', { class: 'dp-chart-head' }, caption ? h('div', { class: 'dp-caption', text: caption }) : h('span', {}), tip) : null,
    svg,
  );
}

function renderDonut(block) {
  const total = block.items.reduce((sum, item) => sum + item.value, 0) || 1;
  const R = 42;
  const C = 2 * Math.PI * R;
  const size = 108;
  const svg = s('svg', { viewBox: `0 0 ${size} ${size}`, class: 'dp-donut', role: 'img', 'aria-label': block.title ?? 'donut chart' });
  svg.append(s('circle', { cx: 54, cy: 54, r: R, class: 'dp-donut-track', fill: 'none' }));
  let offset = 0;
  block.items.forEach((item, i) => {
    const length = (item.value / total) * C;
    const seg = s('circle', { cx: 54, cy: 54, r: R, class: 'dp-donut-seg dp-c' + (i % 5), fill: 'none', 'stroke-dasharray': length + ' ' + (C - length), 'stroke-dashoffset': String(-offset), transform: 'rotate(-90 54 54)' });
    const pct = Math.round((item.value / total) * 100);
    seg.append(s('title', {}, `${item.label}: ${formatNum(item.value)}${block.unit ?? ''} (${pct}%)`));
    svg.append(seg);
    offset += length;
  });
  svg.append(s('text', { x: 54, y: 51, class: 'dp-donut-total', 'text-anchor': 'middle' }, formatNum(total) + (block.unit ?? '')));
  svg.append(s('text', { x: 54, y: 65, class: 'dp-donut-sub', 'text-anchor': 'middle' }, 'total'));
  const legend = h('div', { class: 'dp-legend' }, block.items.map((item, i) => {
    const pct = Math.round((item.value / total) * 100);
    return h('div', { class: 'dp-legend-item' },
      h('span', { class: 'dp-swatch dp-c' + (i % 5) }),
      h('span', { class: 'dp-legend-label', text: item.label }),
      h('span', { class: 'dp-legend-value', text: `${formatNum(item.value)}${block.unit ?? ''} (${pct}%)` }),
    );
  }));
  return h('div', { class: 'dp-chart-block' }, blockTitle(block), h('div', { class: 'dp-donut-wrap' }, svg, legend));
}

function renderSteps(block) {
  return h('div', { class: 'dp-steps' }, block.items.map(item => h('div', { class: 'dp-step dp-step-' + item.state },
    h('span', { class: 'dp-step-mark', 'aria-hidden': 'true' }),
    h('span', { class: 'dp-step-label', text: item.label }),
    item.value ? h('span', { class: 'dp-step-value', text: item.value }) : null,
  )));
}

function renderTable(block) {
  let sortCol = -1;
  let sortDir = 1;
  let query = '';
  const tbody = h('tbody', {});
  const ths = block.columns.map((col, idx) => {
    const btn = h('button', { type: 'button', class: 'dp-th-sort', text: col });
    btn.addEventListener('click', () => {
      if (sortCol === idx) sortDir = -sortDir;
      else { sortCol = idx; sortDir = 1; }
      update();
    });
    return h('th', {}, btn);
  });
  const update = () => {
    const q = query.trim().toLowerCase();
    let rows = block.rows.filter(row => !q || row.some(cell => String(cell).toLowerCase().includes(q)));
    if (sortCol >= 0) {
      rows = rows.slice().sort((a, b) => {
        const av = a[sortCol] ?? '';
        const bv = b[sortCol] ?? '';
        const an = Number(av);
        const bn = Number(bv);
        if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * sortDir;
        return String(av).localeCompare(String(bv)) * sortDir;
      });
    }
    ths.forEach((th, idx) => {
      const btn = th.firstChild;
      btn.textContent = block.columns[idx] + (idx === sortCol ? (sortDir === 1 ? ' ↑' : ' ↓') : '');
      th.setAttribute('aria-sort', idx === sortCol ? (sortDir === 1 ? 'ascending' : 'descending') : 'none');
    });
    tbody.replaceChildren(...rows.map(row => h('tr', {}, row.map(cell => h('td', { text: cell })))));
  };
  const wrap = h('div', { class: 'dp-table-container' });
  if (block.rows.length > 3) {
    const search = h('input', { type: 'search', class: 'dp-table-filter', placeholder: 'Filter rows…', 'aria-label': 'Filter table rows' });
    search.addEventListener('input', () => { query = search.value; update(); });
    wrap.append(search);
  }
  const table = h('table', { class: 'dp-table' }, h('thead', {}, h('tr', {}, ths)), tbody);
  update();
  wrap.append(h('div', { class: 'dp-table-wrap' }, table));
  return wrap;
}

function renderTags(block) {
  return h('div', { class: 'dp-tags' }, block.items.map(item => h('span', { class: 'dp-tag' + toneClass(item.tone), text: item.label })));
}

function renderCallout(block) {
  return h('div', { class: 'dp-callout' + toneClass(block.tone) }, h('p', { class: 'dp-text', text: block.text }));
}

function renderExplorer(block) {
  const views = block.views;
  const panel = h('div', { class: 'dp-explorer-views' });
  const nodes = views.map((view, i) => {
    const node = h('div', { class: 'dp-explorer-view', role: 'tabpanel', 'aria-label': view.label }, view.blocks.map(child => renderBlock(child, false)));
    if (i > 0) node.hidden = true;
    panel.append(node);
    return node;
  });
  const head = h('div', { class: 'dp-explorer-head' });
  if (block.title) head.append(h('span', { class: 'dp-caption', text: block.title }));
  let activate;
  if (block.mode === 'slider') {
    const label = h('span', { class: 'dp-explorer-label', text: `1 / ${views.length} · ${views[0].label}` });
    const range = h('input', { type: 'range', class: 'dp-explorer-range', min: 0, max: views.length - 1, step: 1, value: 0, 'aria-label': block.title ?? 'views' });
    activate = index => { nodes.forEach((node, i) => { node.hidden = i !== index; }); label.textContent = `${index + 1} / ${views.length} · ${views[index].label}`; };
    range.addEventListener('input', () => activate(Number(range.value)));
    head.append(range, label);
  } else {
    const tabs = h('div', { class: 'dp-tabs', role: 'tablist' });
    const buttons = views.map((view, i) => {
      const button = h('button', { type: 'button', class: 'dp-tab' + (i === 0 ? ' is-active' : ''), role: 'tab', 'aria-selected': i === 0 ? 'true' : 'false', tabindex: i === 0 ? '0' : '-1', text: view.label });
      button.addEventListener('click', () => activate(i));
      button.addEventListener('keydown', event => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          const next = (i + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length;
          activate(next);
          buttons[next].focus();
        }
      });
      tabs.append(button);
      return button;
    });
    activate = index => {
      nodes.forEach((node, i) => { node.hidden = i !== index; });
      buttons.forEach((button, i) => {
        button.classList.toggle('is-active', i === index);
        button.setAttribute('aria-selected', i === index ? 'true' : 'false');
        button.setAttribute('tabindex', i === index ? '0' : '-1');
      });
    };
    head.append(tabs);
  }
  return h('div', { class: 'dp-explorer' }, head, panel);
}

function renderChoice(block, interactive) {
  const initial = block.value === undefined ? [] : Array.isArray(block.value) ? block.value : [block.value];
  const type = block.multiple ? 'checkbox' : 'radio';
  const field = h('fieldset', { class: 'dp-choice', 'data-dp-input-name': block.name });
  if (block.label) field.append(h('legend', { class: 'dp-choice-label', text: block.label }));
  for (const option of block.options) {
    const input = h('input', { type, name: 'dp-in-' + block.name, value: option.value, 'data-option': '1', ...(initial.includes(option.value) ? { checked: true } : {}), ...(interactive ? {} : { disabled: true }) });
    field.append(h('label', { class: 'dp-option' }, input, h('span', { class: 'dp-option-body' },
      h('span', { class: 'dp-option-label', text: option.label }),
      option.hint ? h('span', { class: 'dp-option-hint', text: option.hint }) : null,
    )));
  }
  if (!block.multiple) {
    const otherRadio = h('input', { type: 'radio', name: 'dp-in-' + block.name, 'data-choice-other-radio': '1', ...(interactive ? {} : { disabled: true }) });
    const otherText = h('input', { type: 'text', class: 'dp-other-input', 'data-choice-other-text': '1', placeholder: 'Other…', 'aria-label': 'Other value for ' + (block.label ?? block.name), ...(interactive ? {} : { disabled: true }) });
    otherText.addEventListener('input', () => { if (otherText.value.trim() !== '') otherRadio.checked = true; });
    field.append(h('div', { class: 'dp-option dp-q-other' }, h('label', { class: 'dp-other-toggle' }, otherRadio, h('span', { text: 'Other' })), otherText));
  }
  return field;
}

function renderField(block, interactive) {
  const input = h('input', { type: block.kind, class: 'dp-input', 'data-field': '1', 'aria-label': block.label, ...(block.value !== undefined ? { value: String(block.value) } : {}), ...(block.min !== undefined ? { min: String(block.min) } : {}), ...(block.max !== undefined ? { max: String(block.max) } : {}), ...(block.step !== undefined ? { step: String(block.step) } : {}), ...(interactive ? {} : { disabled: true }) });
  return h('label', { class: 'dp-field', 'data-dp-input-name': block.name },
    h('span', { class: 'dp-field-label', text: block.label }),
    h('span', { class: 'dp-field-control' }, input, block.unit ? h('span', { class: 'dp-field-unit', text: block.unit }) : null),
  );
}

function renderBlock(block, interactive) {
  switch (block.type) {
    case 'stats': return renderStats(block);
    case 'rows': return renderRows(block);
    case 'progress': return renderProgress(block);
    case 'bars': return renderBars(block);
    case 'line': return renderLine(block);
    case 'donut': return renderDonut(block);
    case 'steps': return renderSteps(block);
    case 'table': return renderTable(block);
    case 'tags': return renderTags(block);
    case 'text': return h('p', { class: 'dp-text', text: block.text });
    case 'callout': return renderCallout(block);
    case 'explorer': return renderExplorer(block);
    case 'choice': return renderChoice(block, interactive);
    case 'field': return renderField(block, interactive);
    default: return null;
  }
}

function renderBlocks(container, card, settled) {
  const interactive = !settled && !isReadOnly() && Array.isArray(card.actions) && card.actions.length > 0;
  for (const block of card.blocks ?? []) {
    const node = renderBlock(block, interactive);
    if (node) container.append(node);
  }
}

// ---- Question rendering --------------------------------------------------------------------------
function answerTextFor(question, answer) {
  if (answer === undefined || answer === '' || (Array.isArray(answer) && answer.length === 0)) return '(skipped)';
  if (typeof answer === 'object' && !Array.isArray(answer)) {
    const custom = '“' + (answer.custom ?? '') + '”';
    if (Array.isArray(answer.values) && answer.values.length > 0) {
      const labels = answer.values.map(value => question.options.find(option => option.value === value)?.label ?? value).join(', ');
      return labels + ', ' + custom;
    }
    return custom;
  }
  if (question.type === 'text') return '“' + answer + '”';
  const values = Array.isArray(answer) ? answer : [answer];
  return values.map(value => question.options.find(option => option.value === value)?.label ?? value).join(', ');
}

function renderQuestions(container, snap, settled) {
  const card = snap.card;
  const readOnly = settled || isReadOnly();
  (card.questions ?? []).forEach((question, index) => {
    const box = h('div', { class: 'dp-question', 'data-qid': question.id });
    const showGroup = question.group === 'goal' || question.group === 'requirement';
    box.append(h('div', { class: 'dp-q-prompt' },
      h('span', { class: 'dp-q-num', text: String(index + 1) }),
      h('span', { class: 'dp-q-text', text: question.prompt }),
      showGroup ? h('span', { class: 'dp-q-group', text: question.group }) : null,
      question.optional === true ? h('span', { class: 'dp-q-flag', text: 'optional' }) : null,
    ));
    if (settled) {
      box.append(h('div', { class: 'dp-answer' }, h('span', { class: 'dp-answer-dot', 'aria-hidden': 'true' }), h('span', { class: 'dp-answer-text', text: answerTextFor(question, snap.answers?.[question.id]) })));
      container.append(box);
      return;
    }
    if (question.type === 'text') {
      box.append(h('textarea', { class: 'dp-textarea', rows: 2, 'data-text-answer': '1', placeholder: question.placeholder ?? 'Type your answer…', 'aria-label': question.prompt, ...(readOnly ? { disabled: true } : {}) }));
    } else {
      const options = h('div', { class: 'dp-q-options' });
      const recommended = question.recommended === undefined ? [] : Array.isArray(question.recommended) ? question.recommended : [question.recommended];
      for (const option of question.options) {
        const isRecommended = recommended.includes(option.value);
        const input = h('input', { type: question.type === 'single' ? 'radio' : 'checkbox', name: 'dp-q-' + question.id, value: option.value, 'data-option': '1', ...(isRecommended ? { checked: true } : {}), ...(readOnly ? { disabled: true } : {}) });
        options.append(h('label', { class: 'dp-option dp-q-option' }, input, h('span', { class: 'dp-option-body' },
          h('span', { class: 'dp-option-label' }, option.label, isRecommended ? h('span', { class: 'dp-chip dp-chip-rec', text: 'Recommended' }) : null),
          option.hint ? h('span', { class: 'dp-option-hint', text: option.hint }) : null,
          option.effect === 'pause' ? h('span', { class: 'dp-option-hint', text: 'Choosing this waits for you.' }) : null,
        )));
      }
      const otherControl = h('input', { type: question.type === 'single' ? 'radio' : 'checkbox', name: 'dp-q-' + question.id, ...(question.type === 'single' ? { 'data-custom-radio': '1' } : { 'data-custom-check': '1' }), ...(readOnly ? { disabled: true } : {}) });
      const otherText = h('input', { type: 'text', class: 'dp-other-input', 'data-custom-text': '1', placeholder: 'Other…', 'aria-label': 'Other answer for: ' + question.prompt, ...(readOnly ? { disabled: true } : {}) });
      otherText.addEventListener('input', () => { if (otherText.value.trim() !== '') otherControl.checked = true; });
      options.append(h('div', { class: 'dp-option dp-q-other' }, h('label', { class: 'dp-other-toggle' }, otherControl, h('span', { text: 'Other' })), otherText));
      box.append(options);
    }
    container.append(box);
  });
}

// ---- Values from the card DOM --------------------------------------------------------------------
function readQuestionAnswers(card) {
  const answers = {};
  for (const question of card.questions ?? []) {
    const container = root.querySelector('.dp-question[data-qid="' + CSS.escape(question.id) + '"]');
    if (!container) {
      if (question.optional !== true) return { error: 'Please answer: ' + question.prompt };
      continue;
    }
    if (question.type === 'text') {
      const value = (container.querySelector('[data-text-answer]')?.value ?? '').trim();
      if (value) answers[question.id] = value.slice(0, 1000);
      else if (question.optional !== true) return { error: 'Please answer: ' + question.prompt };
      continue;
    }
    const customChosen = question.type === 'single'
      ? Boolean(container.querySelector('[data-custom-radio]:checked'))
      : Boolean(container.querySelector('[data-custom-check]:checked'));
    const customText = (container.querySelector('[data-custom-text]')?.value ?? '').trim();
    const picked = Array.from(container.querySelectorAll('input[data-option]:checked')).map(input => input.value);
    if (customChosen && customText) {
      answers[question.id] = question.type === 'multi' && picked.length > 0
        ? { values: picked, custom: customText.slice(0, 1000) }
        : { custom: customText.slice(0, 1000) };
      continue;
    }
    if (picked.length > 0) { answers[question.id] = question.type === 'single' ? picked[0] : picked; continue; }
    if (customChosen) return { error: 'Please type your answer for: ' + question.prompt };
    if (question.optional !== true) return { error: 'Please answer: ' + question.prompt };
  }
  return { answers };
}

function readActionValues(card) {
  const values = {};
  for (const block of card.blocks ?? []) {
    if (block.type !== 'choice' && block.type !== 'field') continue;
    const container = root.querySelector('[data-dp-input-name="' + CSS.escape(block.name) + '"]');
    if (!container) continue;
    if (block.type === 'field') {
      const input = container.querySelector('input');
      if (input) values[block.name] = input.value;
      continue;
    }
    if (!block.multiple) {
      const otherChosen = Boolean(container.querySelector('[data-choice-other-radio]:checked'));
      const otherText = (container.querySelector('[data-choice-other-text]')?.value ?? '').trim();
      if (otherChosen && otherText) { values[block.name] = otherText.slice(0, 300); continue; }
    }
    const picked = Array.from(container.querySelectorAll('input[data-option]:checked')).map(input => input.value);
    values[block.name] = block.multiple ? picked : (picked[0] ?? '');
  }
  return values;
}

// ---- Card status, results, errors and notices ----------------------------------------------------
function statusChip(snap) {
  if (snap.kind === 'question') {
    return snap.phase === 'open'
      ? h('span', { class: 'dp-chip dp-chip-wait', text: 'Waiting for you' })
      : h('span', { class: 'dp-chip dp-chip-done', text: 'Answered' });
  }
  if (snap.phase === 'answered') return h('span', { class: 'dp-chip dp-chip-done', text: 'Sent' });
  if (snap.waiting) return h('span', { class: 'dp-chip dp-chip-wait', text: 'Waiting for you' });
  return null;
}

function renderResult(result) {
  const parts = [];
  if (result.label) parts.push('Sent: ' + result.label);
  for (const [name, value] of Object.entries(result.values ?? {})) parts.push(name + ' = ' + (Array.isArray(value) ? value.join(', ') : value));
  return h('div', { class: 'dp-result' }, h('span', { class: 'dp-answer-dot', 'aria-hidden': 'true' }), h('span', { class: 'dp-result-text', text: parts.join(' · ') }));
}

function syncError() {
  const node = root.querySelector('[data-dp-error]');
  if (!node) return;
  node.textContent = errorText;
  node.hidden = errorText === '';
}
function showError(message) {
  errorText = message;
  syncError();
}

function renderNotice() {
  const node = root.querySelector('[data-dp-notice]');
  if (!node) return;
  node.replaceChildren();
  const isWaiting = current && (current.phase === 'open' || current.phase === 'pending');
  const shown = notice || (isWaiting && isReadOnly() ? 'This card is read-only here (the host did not provide a live tool bridge).' : '');
  if (shown) {
    node.append(h('div', { class: 'dp-notice-text', text: shown }));
    if (notice && pendingMessage && canSendMessage()) node.append(h('button', { type: 'button', class: 'dp-btn dp-btn-primary dp-btn-small', 'data-dp-action': 'retry', onclick: retrySend, text: 'Retry sending' }));
  }
  node.hidden = shown === '';
}

// ---- Task cards ----------------------------------------------------------------------------------
function taskKey(snap) {
  return JSON.stringify([snap.id, snap.version, snap.phase, snap.mode ?? null, snap.changes ?? null, snap.completion ?? null, snap.pauseReason ?? null, snap.updatedAt ?? null]);
}

function taskPhaseName(snap) {
  if (snap.phase === 'pending') return snap.mode === 'adjust' ? 'Proposed change' : snap.mode === 'keep' ? 'Reconfirmation' : 'Pending confirmation';
  if (snap.phase === 'draft') return 'Draft';
  if (snap.phase === 'confirmed') return 'Confirmed';
  if (snap.phase === 'paused') return 'Paused';
  if (snap.phase === 'done') return 'Completed';
  if (snap.phase === 'dropped') return 'Dropped';
  return snap.phase ?? '';
}

function taskTone(snap) {
  if (snap.phase === 'done' || snap.phase === 'confirmed') return 'success';
  if (snap.phase === 'dropped') return 'danger';
  if (snap.phase === 'paused') return 'warn';
  return 'info';
}

function taskStatusChip(snap) {
  const cls = (snap.phase === 'pending' || snap.phase === 'paused') ? ' dp-chip-wait' : (snap.phase === 'confirmed' || snap.phase === 'done') ? ' dp-chip-done' : snap.phase === 'dropped' ? ' dp-chip-danger' : ' dp-chip-draft';
  return h('span', { class: 'dp-chip' + cls, text: taskPhaseName(snap) });
}

function renderTaskItem(item, { editableNote = false, feedback = '' } = {}) {
  const verifiable = item.section === 'goal' || item.section === 'acceptance';
  const done = verifiable && item.done === true;
  const noteWrap = editableNote ? h('div', { class: 'dp-item-note-wrap', hidden: true }) : null;
  const noteInput = editableNote ? h('input', { type: 'text', class: 'dp-item-note-input', 'data-dp-item-note': item.id, placeholder: `Feedback for ${item.id}…`, 'aria-label': `Feedback for ${item.id}` }) : null;
  if (noteWrap && noteInput) noteWrap.append(noteInput);
  const toggleBtn = editableNote ? h('button', {
    type: 'button', class: 'dp-item-note-btn', title: 'Add feedback on ' + item.id, text: 'Note',
    onclick: () => { noteWrap.hidden = !noteWrap.hidden; if (!noteWrap.hidden) noteInput.focus(); },
  }) : null;
  return h('div', { class: 'dp-task-item' + (done ? ' dp-task-done' : '') },
    h('span', { class: 'dp-task-id', text: item.id }),
    h('div', { class: 'dp-task-item-body' },
      h('div', { class: 'dp-task-text' }, item.text,
        done ? h('span', { class: 'dp-task-badge', text: 'done' }) : null,
        item.inferred ? h('span', { class: 'dp-task-inferred', text: 'inferred' }) : null,
        toggleBtn,
      ),
      item.evidence ? h('div', { class: 'dp-task-evidence', text: 'Evidence: ' + item.evidence }) : null,
      item.quote ? h('div', { class: 'dp-task-quote', text: '“' + item.quote + '”' }) : null,
      feedback ? h('div', { class: 'dp-task-feedback', text: 'Feedback: ' + feedback }) : null,
      noteWrap,
    ),
  );
}

function renderTaskChange(change, index, { selectable = false } = {}) {
  if (!change || typeof change !== 'object') return null;
  const because = change.because ? h('span', { class: 'dp-change-because', text: ' — ' + change.because }) : null;
  let body;
  if (change.op === 'add') body = h('span', { class: 'dp-change dp-change-add' }, '+ ' + change.id + ' ', h('ins', { class: 'dp-ins', text: change.after ?? '' }), because);
  else if (change.op === 'edit') body = h('span', { class: 'dp-change dp-change-edit' }, '~ ' + change.id + ': ', h('del', { class: 'dp-del', text: change.before ?? '' }), ' → ', h('ins', { class: 'dp-ins', text: change.after ?? '' }), because);
  else if (change.op === 'remove') body = h('span', { class: 'dp-change dp-change-remove' }, '− ' + change.id + ': ', h('del', { class: 'dp-del', text: change.before ?? '' }), because);
  else if (change.op === 'drop') body = h('span', { class: 'dp-change dp-change-drop' }, 'Give up this task', because);
  else return null;
  if (!selectable || change.op === 'drop') return h('div', { class: 'dp-change-row' }, body);
  const check = h('input', { type: 'checkbox', 'data-dp-adjust-row': String(index), checked: true, 'aria-label': `Apply change ${change.id || index + 1}` });
  return h('label', { class: 'dp-change-row dp-change-selectable' }, check, body);
}

function renderTaskChanges(snap) {
  if (!Array.isArray(snap.changes) || snap.changes.length === 0) return null;
  const selectable = snap.phase === 'pending' && snap.mode === 'adjust' && snap.drop !== true && !isReadOnly();
  return h('div', { class: 'dp-task-changes' },
    h('div', { class: 'dp-task-section-title', text: selectable ? 'Proposed changes (uncheck any row to skip)' : 'Proposed changes' }),
    ...snap.changes.map((change, index) => renderTaskChange(change, index, { selectable })),
  );
}

function renderTask(snap) {
  errorText = '';
  const cardEl = h('section', { class: 'dp-card dp-tone-' + taskTone(snap) + ' dp-task', 'data-kind': 'task', 'data-phase': snap.phase, 'data-mode': snap.mode ?? '', 'aria-label': snap.title ?? 'Deep PTC task card' });
  cardEl.append(h('header', { class: 'dp-head' },
    icon('task'),
    h('div', { class: 'dp-headings' },
      h('h2', { class: 'dp-title', text: snap.title ?? 'Task card' }),
      h('p', { class: 'dp-subtitle', text: 'Task card · v' + snap.version }),
    ),
    taskStatusChip(snap),
  ));
  const body = h('div', { class: 'dp-body' });
  if (snap.requiresHostShutdown) {
    body.append(h('div', { class: 'dp-callout dp-tone-danger' }, h('p', { class: 'dp-text', text: 'This task requires closing or restarting the active Antigravity host and cannot be confirmed directly. Request changes so the agent prepares the update without restarting your host.' })));
  }
  if (snap.note) body.append(h('p', { class: 'dp-text', text: snap.note }));
  if (snap.reason) body.append(h('div', { class: 'dp-callout' + (snap.blocked ? ' dp-tone-warn' : '') }, h('p', { class: 'dp-text', text: snap.reason })));
  if (snap.blocked) body.append(h('div', { class: 'dp-callout dp-tone-warn' }, h('p', { class: 'dp-text', text: 'The agent cannot meet part of this task as written.' })));
  if (snap.pendingFeedback?.note) {
    body.append(h('div', { class: 'dp-callout dp-tone-warn' }, h('p', { class: 'dp-text', text: 'Pending feedback: ' + snap.pendingFeedback.note })));
  }
  const checks = (snap.items ?? []).filter(item => item.section === 'goal' || item.section === 'acceptance');
  if (checks.length > 0 && ['confirmed', 'paused', 'done'].includes(snap.phase)) {
    const doneCount = checks.filter(item => item.done === true).length;
    const pct = Math.round((doneCount / checks.length) * 100);
    body.append(h('div', { class: 'dp-meter dp-tone-success' },
      h('div', { class: 'dp-meter-head' }, h('span', { class: 'dp-meter-label', text: 'Progress' }), h('span', { class: 'dp-meter-value', text: `${doneCount} / ${checks.length}` })),
      h('div', { class: 'dp-meter-track' }, h('div', { class: 'dp-meter-fill', style: { width: pct + '%' } })),
    ));
  }
  const changes = renderTaskChanges(snap);
  if (changes) body.append(changes);
  const editableNote = snap.phase === 'pending' && snap.mode !== 'adjust' && snap.drop !== true && !isReadOnly();
  const buildSections = () => [['goal', 'Goals'], ['constraint', 'Constraints'], ['acceptance', 'Acceptance checks'], ['context', 'Context']].map(([section, title]) => {
    const items = (snap.items ?? []).filter(item => item.section === section);
    if (items.length === 0) return null;
    return h('div', { class: 'dp-task-section' },
      h('div', { class: 'dp-task-section-title', text: title }),
      ...items.map(item => renderTaskItem(item, { editableNote, feedback: snap.pendingFeedback?.itemNotes?.[item.id] ?? '' })),
    );
  }).filter(Boolean);
  if (snap.phase === 'pending' && snap.mode === 'adjust' && snap.drop !== true) {
    const sections = buildSections();
    if (sections.length) body.append(h('details', { class: 'dp-task-preview' }, h('summary', { text: 'Preview full task after changes' }), ...sections));
  } else {
    body.append(...buildSections());
  }
  if (snap.completion) {
    body.append(h('div', { class: 'dp-task-completion' },
      h('div', { class: 'dp-task-section-title', text: 'Completed' }),
      snap.completion.summary ? h('p', { class: 'dp-text', text: snap.completion.summary }) : null,
    ));
  }
  if (snap.pauseReason) body.append(h('div', { class: 'dp-callout dp-tone-warn' }, h('p', { class: 'dp-text', text: 'Paused: ' + snap.pauseReason })));
  cardEl.append(body);
  if (snap.phase === 'pending') {
    const adjust = snap.mode === 'adjust';
    const drop = snap.drop === true;
    const placeholder = drop ? 'Optional note' : adjust ? 'Describe the change you want (needed for Request changes)' : 'Optional note (needed for Request changes)';
    cardEl.append(h('textarea', { class: 'dp-textarea', rows: 2, 'data-dp-task-note': '1', placeholder, 'aria-label': 'Message for the agent about this task card', ...(isReadOnly() ? { disabled: true } : {}) }));
  }
  const footer = h('footer', { class: 'dp-foot' });
  footer.append(h('span', { class: 'dp-id', text: 'deep-ptc task · ' + snap.id + ' · v' + snap.version }));
  if (snap.phase === 'pending') {
    const adjust = snap.mode === 'adjust';
    const drop = snap.drop === true;
    const ro = isReadOnly() ? { disabled: true } : {};
    const confirmDisabled = (isReadOnly() || snap.requiresHostShutdown === true) ? { disabled: true } : {};
    const actions = h('div', { class: 'dp-actions' });
    if (adjust && drop) {
      actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-danger', 'data-dp-action': 'task-confirm', onclick: () => decideTask('confirm'), text: 'Confirm giving up', ...confirmDisabled }));
      actions.append(h('button', { type: 'button', class: 'dp-btn', 'data-dp-action': 'task-reject', onclick: () => decideTask('reject'), text: 'Keep the task', ...ro }));
    } else if (adjust) {
      actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-primary', 'data-dp-action': 'task-confirm', onclick: () => decideTask('confirm'), text: 'Apply changes', ...confirmDisabled }));
      actions.append(h('button', { type: 'button', class: 'dp-btn', 'data-dp-action': 'task-revise', onclick: () => decideTask('revise'), text: 'Request changes', ...ro }));
      actions.append(h('button', { type: 'button', class: 'dp-btn', 'data-dp-action': 'task-reject', onclick: () => decideTask('reject'), text: 'Reject change', ...ro }));
    } else {
      actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-primary', 'data-dp-action': 'task-confirm', onclick: () => decideTask('confirm'), text: 'Confirm task', ...confirmDisabled }));
      actions.append(h('button', { type: 'button', class: 'dp-btn', 'data-dp-action': 'task-revise', onclick: () => decideTask('revise'), text: 'Request changes', ...ro }));
      actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-danger', 'data-dp-action': 'task-cancel', onclick: () => decideTask('cancel'), text: 'Cancel task', ...ro }));
    }
    footer.append(actions);
  }
  cardEl.append(footer);
  cardEl.append(h('div', { class: 'dp-error', role: 'alert', 'data-dp-error': '1' }));
  cardEl.append(h('div', { class: 'dp-notice', role: 'status', 'data-dp-notice': '1' }));
  root.replaceChildren(cardEl);
  syncError();
  renderNotice();
}

async function decideTask(decision) {
  if (busy || !current || myKind !== 'task' || current.phase !== 'pending') return;
  const input = root.querySelector('[data-dp-task-note]');
  const note = (input?.value ?? '').trim();
  const itemNotes = {};
  for (const field of root.querySelectorAll('[data-dp-item-note]')) {
    const val = (field.value ?? '').trim();
    if (val) itemNotes[field.getAttribute('data-dp-item-note')] = val;
  }
  const hasItemNotes = Object.keys(itemNotes).length > 0;
  if (decision === 'revise' && !note && !hasItemNotes) { showError('Describe what should change.'); return; }
  const args = { id: current.id, version: current.version, decision };
  if (note) args.note = note;
  if (hasItemNotes) args.itemNotes = itemNotes;
  if (decision === 'confirm' && current.mode === 'adjust' && current.drop !== true) {
    const rowChecks = Array.from(root.querySelectorAll('[data-dp-adjust-row]'));
    if (rowChecks.length > 0) {
      const acceptedIndices = rowChecks.filter(cb => cb.checked).map(cb => Number(cb.getAttribute('data-dp-adjust-row')));
      if (acceptedIndices.length === 0) { showError('Select at least one change to apply, or click Reject change.'); return; }
      if (acceptedIndices.length < rowChecks.length) args.acceptedIndices = acceptedIndices;
    }
  }
  showError('');
  setBusy(true);
  try {
    const result = await app.callServerTool({ name: 'task_decision', arguments: args });
    if (!result || result.isError) { showError(errorFromResult(result) || 'The decision could not be saved.'); return; }
    const payload = result.structuredContent ?? {};
    if (payload.task) adoptTaskSnapshot(payload.task);
    if (payload.message) await deliver(payload.message);
  } catch (error) {
    showError('Could not save the decision: ' + (error?.message ?? error));
  } finally {
    setBusy(false);
  }
}

function adoptTaskSnapshot(snap) {
  if (!snap || snap.id !== myId) return;
  lastKey = taskKey(snap);
  current = snap;
  myRev = snap.version;
  mode = 'card';
  render();
  if (snap.phase !== 'pending') stopPoll();
}

function scheduleTaskPoll(delay = 4000) {
  if (!canCallTools() || !myId || myKind !== 'task' || mode !== 'card' || !current || current.phase !== 'pending' || document.hidden) return;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const result = await app.callServerTool({ name: 'get_task', arguments: { id: myId } });
      if (result?.isError) {
        if (isUnknownIdResult(result)) { stopPoll(); return; }
        pollFailures += 1;
        if (pollFailures <= MAX_POLL_FAILURES) scheduleTaskPoll(nextPollDelay());
        return;
      }
      pollFailures = 0;
      const snap = result?.structuredContent?.task;
      if (snap) applyTaskPolled(snap);
    } catch {
      pollFailures += 1;
      if (pollFailures <= MAX_POLL_FAILURES) scheduleTaskPoll(nextPollDelay());
      return;
    }
    scheduleTaskPoll();
  }, delay);
}

function applyTaskPolled(snap) {
  if (!myId || snap.id !== myId || myKind !== 'task') return;
  if (snap.phase === 'pending') {
    if (snap.version !== myRev) { mode = 'superseded'; current = snap; render(); stopPoll(); return; }
    if (taskKey(snap) === lastKey) return;
    lastKey = taskKey(snap);
    current = snap;
    if (mode === 'card') render();
    return;
  }
  if (snap.version > myRev) { mode = 'superseded'; current = snap; render(); stopPoll(); return; }
  lastKey = taskKey(snap);
  current = snap;
  myRev = snap.version;
  mode = 'card';
  render();
  stopPoll();
}

function receiveTaskInitial(snap) {
  myKind = 'task';
  myId = snap.id;
  myRev = snap.version;
  current = snap;
  mode = 'card';
  pollFailures = 0;
  lastKey = taskKey(snap);
  render();
  if (snap.phase === 'pending') scheduleTaskPoll(0);
}

// ---- Project card proposals and records ----------------------------------------------------------
function projectKey(snap) {
  return JSON.stringify([snap.id, snap.version ?? null, snap.phase, snap.mode, snap.updatedAt ?? null, snap.changes ?? null, snap.result ?? null, snap.rows ?? null]);
}

function projectItemStatus(card, item) {
  if (card.kind === 'tasks') return item.status === 'dropped' ? 'dropped' : 'done';
  if (card.kind === 'requirements') return item.status === 'superseded' && item.by ? 'superseded by ' + item.by : (item.status ?? 'active');
  return '';
}

function projectChip(snap) {
  if (snap.mode === 'proposal') {
    if (snap.phase === 'pending') return h('span', { class: 'dp-chip dp-chip-wait', text: 'Waiting for you' });
    if (snap.phase === 'approved') return h('span', { class: 'dp-chip dp-chip-done', text: 'Approved' });
    if (snap.phase === 'returned') return h('span', { class: 'dp-chip dp-chip-draft', text: 'Changes requested' });
    if (snap.phase === 'rejected') return h('span', { class: 'dp-chip dp-chip-danger', text: 'Rejected' });
    if (snap.phase === 'superseded') return h('span', { class: 'dp-chip dp-chip-draft', text: 'Replaced' });
    return h('span', { class: 'dp-chip dp-chip-draft', text: snap.phase ?? '' });
  }
  if (snap.mode === 'setup') return h('span', { class: 'dp-chip dp-chip-done', text: 'Setup · ' + (snap.setup?.status ?? 'recorded') });
  if (snap.mode === 'record') return h('span', { class: 'dp-chip dp-chip-done', text: 'Recorded' });
  return h('span', { class: 'dp-chip dp-chip-draft', text: 'Project cards' });
}

function renderProjectItem(card, item) {
  const state = projectItemStatus(card, item);
  return h('div', { class: 'dp-task-item' },
    h('span', { class: 'dp-task-id', text: item.id }),
    h('div', { class: 'dp-task-item-body' },
      h('div', { class: 'dp-task-text' }, item.text,
        state ? h('span', { class: 'dp-task-inferred', text: state }) : null,
      ),
    ),
  );
}

function renderProjectCardBlock(card, { limit = 30 } = {}) {
  const items = card.items ?? [];
  const shown = items.slice(0, limit);
  const meta = card.id + ' · ' + card.kind + (card.kind === 'setting' ? ' · ' + (card.category ?? 'other') : '') + ' · rev ' + card.rev;
  return h('div', { class: 'dp-project-block', 'data-project-card': card.id },
    h('div', { class: 'dp-task-section-title' },
      h('span', { text: card.title + ' ' }),
      h('span', { class: 'dp-task-inferred', text: meta }),
    ),
    ...shown.map(item => renderProjectItem(card, item)),
    items.length > shown.length ? h('div', { class: 'dp-task-inferred', text: '+' + (items.length - shown.length) + ' more item(s)' }) : null,
  );
}

function renderProjectRow(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.op === 'add') return h('div', { class: 'dp-change dp-change-add' }, '+ ' + (row.id ? row.id + ' ' : ''), h('ins', { class: 'dp-ins', text: row.after ?? '' }));
  if (row.op === 'edit') return h('div', { class: 'dp-change dp-change-edit' }, '~ ' + row.id + ': ', h('del', { class: 'dp-del', text: row.before ?? '' }), ' → ', h('ins', { class: 'dp-ins', text: row.after ?? '' }));
  if (row.op === 'remove') return h('div', { class: 'dp-change dp-change-remove' }, '− ' + row.id + ': ', h('del', { class: 'dp-del', text: row.before ?? '' }));
  return h('div', { class: 'dp-change dp-change-keep', text: '· ' + row.id + ': ' + (row.text ?? row.after ?? '') });
}

function renderProject(snap) {
  errorText = '';
  const tone = snap.mode === 'proposal'
    ? (snap.phase === 'approved' ? 'success' : snap.phase === 'rejected' ? 'danger' : 'info')
    : snap.mode === 'setup' ? (snap.setup?.status === 'deferred' ? 'warn' : 'info') : 'info';
  const subtitle = snap.mode === 'proposal'
    ? (snap.proposalMode === 'new' ? 'New setting card' : 'Change to setting card ' + snap.cardId) + ' · ' + (snap.category ?? 'other')
    : snap.mode === 'record' ? (snap.subtitle ?? 'Record card')
    : snap.mode === 'setup' ? (snap.subtitle ?? 'Project setup')
    : (snap.subtitle ?? 'PROJECT-CARDS.md');
  const cardEl = h('section', { class: 'dp-card dp-tone-' + tone + ' dp-project', 'data-kind': 'project', 'data-mode': snap.mode, 'data-phase': snap.phase, 'aria-label': snap.title ?? 'Deep PTC project card' });
  cardEl.append(h('header', { class: 'dp-head' },
    icon(snap.mode === 'record' ? 'check' : 'list'),
    h('div', { class: 'dp-headings' },
      h('h2', { class: 'dp-title', text: snap.title ?? 'Project cards' }),
      h('p', { class: 'dp-subtitle', text: subtitle }),
    ),
    projectChip(snap),
  ));
  const body = h('div', { class: 'dp-body' });
  if (snap.mode === 'proposal') {
    if (snap.reason) body.append(h('div', { class: 'dp-callout' }, h('p', { class: 'dp-text', text: snap.reason })));
    if (snap.previousTitle && snap.previousTitle !== snap.title) body.append(h('p', { class: 'dp-text', text: 'Title: ' + snap.previousTitle + ' → ' + snap.title }));
    if (snap.previousCategory && snap.previousCategory !== snap.category) body.append(h('p', { class: 'dp-text', text: 'Category: ' + snap.previousCategory + ' → ' + snap.category }));
    if (Array.isArray(snap.rows) && snap.rows.length > 0) {
      body.append(h('div', { class: 'dp-task-changes' },
        h('div', { class: 'dp-task-section-title', text: 'Proposed setting' }),
        ...snap.rows.map(renderProjectRow),
      ));
    }
    if (snap.phase === 'approved' && snap.result) {
      body.append(h('div', { class: 'dp-task-completion' },
        h('div', { class: 'dp-task-section-title', text: 'Applied' }),
        h('p', { class: 'dp-text', text: snap.result.cardId + ' · rev ' + snap.result.rev + ' · changes ' + (snap.result.changes ?? 'none') }),
      ));
    } else if (snap.phase === 'returned') {
      body.append(h('div', { class: 'dp-callout' }, h('p', { class: 'dp-text', text: 'Sent back to the agent' + (snap.result?.note ? ': ' + snap.result.note : '') + '. PROJECT-CARDS.md is unchanged.' })));
    } else if (snap.phase === 'rejected') {
      body.append(h('div', { class: 'dp-callout' }, h('p', { class: 'dp-text', text: 'Rejected; PROJECT-CARDS.md is unchanged.' })));
    } else if (snap.phase === 'superseded') {
      body.append(h('div', { class: 'dp-callout' }, h('p', { class: 'dp-text', text: 'A newer proposal replaced this one. Use the latest project card in the conversation.' })));
    }
  } else if (snap.mode === 'overview') {
    if (snap.setup) body.append(h('p', { class: 'dp-text', text: 'Setup: ' + snap.setup.status + (snap.setup.summary ? ' — ' + snap.setup.summary : '') }));
    if (Array.isArray(snap.proposals) && snap.proposals.length > 0) body.append(h('div', { class: 'dp-callout' }, h('p', { class: 'dp-text', text: 'Pending proposals: ' + snap.proposals.map(row => row.id + ' «' + row.title + '»').join(', ') })));
    if (Array.isArray(snap.cards) && snap.cards.length > 0) {
      for (const card of snap.cards) {
        if (card.kind === 'setting' || snap.single) body.append(renderProjectCardBlock(card, { limit: snap.single ? 200 : 50 }));
        else body.append(h('div', { class: 'dp-project-block', 'data-project-card': card.id },
          h('div', { class: 'dp-task-section-title', text: card.title + ' (' + card.id + ')' }),
          h('p', { class: 'dp-text', text: card.items.length + ' item(s) · rev ' + card.rev + ' · read with project_cards action=read card=' + card.id }),
        ));
      }
    } else body.append(h('p', { class: 'dp-text', text: 'No project cards yet.' }));
    if (snap.warnings?.length) body.append(h('div', { class: 'dp-callout dp-tone-warn' }, h('p', { class: 'dp-text', text: 'Warnings: ' + snap.warnings.join('; ') })));
  } else if (snap.mode === 'record') {
    body.append(h('p', { class: 'dp-text', text: snap.changes === 'none' ? 'No item changes.' : 'Changes: ' + snap.changes }));
    if (snap.card) body.append(renderProjectCardBlock(snap.card, { limit: 20 }));
  } else if (snap.mode === 'setup') {
    if (snap.setup) body.append(h('p', { class: 'dp-text', text: 'Setup status: ' + snap.setup.status + (snap.setup.summary ? ' — ' + snap.setup.summary : '') }));
  }
  cardEl.append(body);
  if (snap.mode === 'proposal' && snap.phase === 'pending') {
    cardEl.append(h('textarea', { class: 'dp-textarea', rows: 2, 'data-dp-project-note': '1', placeholder: 'Describe the change you want (needed for Request changes)', 'aria-label': 'Message for the agent about this project proposal', ...(isReadOnly() ? { disabled: true } : {}) }));
  }
  const footer = h('footer', { class: 'dp-foot' });
  footer.append(h('span', { class: 'dp-id', text: 'deep-ptc project · ' + snap.id + (snap.version ? ' · v' + snap.version : '') }));
  if (snap.mode === 'proposal' && snap.phase === 'pending') {
    const ro = isReadOnly() ? { disabled: true } : {};
    const actions = h('div', { class: 'dp-actions' });
    actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-primary', 'data-dp-action': 'project-approve', onclick: () => decideProject('approve'), text: 'Approve', ...ro }));
    actions.append(h('button', { type: 'button', class: 'dp-btn', 'data-dp-action': 'project-revise', onclick: () => decideProject('revise'), text: 'Request changes', ...ro }));
    actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-danger', 'data-dp-action': 'project-reject', onclick: () => decideProject('reject'), text: 'Reject', ...ro }));
    footer.append(actions);
  }
  cardEl.append(footer);
  cardEl.append(h('div', { class: 'dp-error', role: 'alert', 'data-dp-error': '1' }));
  cardEl.append(h('div', { class: 'dp-notice', role: 'status', 'data-dp-notice': '1' }));
  root.replaceChildren(cardEl);
  syncError();
  renderNotice();
}

async function decideProject(decision) {
  if (busy || !current || myKind !== 'project' || current.mode !== 'proposal' || current.phase !== 'pending') return;
  const input = root.querySelector('[data-dp-project-note]');
  const note = (input?.value ?? '').trim();
  if (decision === 'revise' && !note) { showError('Describe what should change.'); return; }
  showError('');
  setBusy(true);
  try {
    const args = { id: current.id, version: current.version, decision };
    if (note) args.note = note;
    const result = await app.callServerTool({ name: 'project_decision', arguments: args });
    if (!result || result.isError) { showError(errorFromResult(result) || 'The decision could not be saved.'); return; }
    const payload = result.structuredContent ?? {};
    if (payload.project) adoptProjectSnapshot(payload.project);
    if (payload.message) await deliver(payload.message);
  } catch (error) {
    showError('Could not save the decision: ' + (error?.message ?? error));
  } finally {
    setBusy(false);
  }
}

function adoptProjectSnapshot(snap) {
  if (!snap || snap.id !== myId) return;
  lastKey = projectKey(snap);
  current = snap;
  myRev = snap.version ?? 0;
  mode = 'card';
  render();
  if (snap.phase !== 'pending') stopPoll();
}

function scheduleProjectPoll(delay = 4000) {
  if (!canCallTools() || !myId || myKind !== 'project' || mode !== 'card' || !current || current.phase !== 'pending' || document.hidden) return;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const result = await app.callServerTool({ name: 'get_project', arguments: { id: myId } });
      if (result?.isError) {
        if (isUnknownIdResult(result)) { stopPoll(); return; }
        pollFailures += 1;
        if (pollFailures <= MAX_POLL_FAILURES) scheduleProjectPoll(nextPollDelay());
        return;
      }
      pollFailures = 0;
      const snap = result?.structuredContent?.project;
      if (snap) applyProjectPolled(snap);
    } catch {
      pollFailures += 1;
      if (pollFailures <= MAX_POLL_FAILURES) scheduleProjectPoll(nextPollDelay());
      return;
    }
    scheduleProjectPoll();
  }, delay);
}

function applyProjectPolled(snap) {
  if (!myId || snap.id !== myId || myKind !== 'project') return;
  if (snap.phase === 'pending') {
    if (projectKey(snap) === lastKey) return;
    lastKey = projectKey(snap);
    current = snap;
    if (mode === 'card') render();
    return;
  }
  lastKey = projectKey(snap);
  current = snap;
  render();
  stopPoll();
}

function receiveProjectInitial(snap) {
  myKind = 'project';
  myId = snap.id;
  myRev = snap.version ?? 0;
  current = snap;
  mode = 'card';
  pollFailures = 0;
  lastKey = projectKey(snap);
  render();
  if (snap.mode === 'proposal' && snap.phase === 'pending') scheduleProjectPoll(0);
}

// ---- Main render ---------------------------------------------------------------------------------
function render() {
  if (mode === 'loading') {
    root.replaceChildren(h('div', { class: 'dp-shell' }, h('div', { class: 'dp-loading', text: 'Loading card…' })));
    return;
  }
  if (mode === 'unavailable') {
    root.replaceChildren(h('div', { class: 'dp-shell' }, h('div', { class: 'dp-stub', text: 'This Deep PTC card needs the Antigravity App to connect.' })));
    return;
  }
  if (mode === 'superseded' || mode === 'closed') {
    const what = myKind === 'task' ? 'task card' : myKind === 'project' ? 'project card' : 'card';
    const label = mode === 'closed' ? 'This ' + what + ' was closed.' : 'This ' + what + ' was replaced by a newer version. Use the latest ' + what + ' in the conversation.';
    const detail = current?.title || current?.card?.title || '';
    root.replaceChildren(h('div', { class: 'dp-shell' },
      h('details', { class: 'dp-stub' },
        h('summary', { text: label }),
        detail ? h('p', { class: 'dp-stub-detail', text: `${detail} (${myId ?? ''})` }) : null,
      ),
    ));
    return;
  }
  const snap = current;
  if (!snap) {
    root.replaceChildren(h('div', { class: 'dp-shell' }, h('div', { class: 'dp-loading', text: 'Loading card…' })));
    return;
  }
  if (myKind === 'task') { renderTask(snap); return; }
  if (myKind === 'project') { renderProject(snap); return; }
  const card = snap.card ?? {};
  const settled = snap.phase !== 'open';
  errorText = '';
  const cardEl = h('section', { class: 'dp-card dp-tone-' + (card.tone ?? 'info'), 'data-kind': snap.kind, 'data-phase': snap.phase, 'aria-label': card.title ?? 'Deep PTC card' });
  const status = statusChip(snap);
  cardEl.append(h('header', { class: 'dp-head' },
    icon(card.icon ?? (snap.kind === 'question' ? 'info' : 'spark')),
    h('div', { class: 'dp-headings' },
      h('h2', { class: 'dp-title', text: card.title ?? '' }),
      card.subtitle ? h('p', { class: 'dp-subtitle', text: card.subtitle }) : null,
    ),
    status,
  ));
  const body = h('div', { class: 'dp-body' });
  if (snap.kind === 'question') renderQuestions(body, snap, settled);
  else renderBlocks(body, card, settled);
  cardEl.append(body);
  if (snap.kind === 'card' && settled && snap.result) cardEl.append(renderResult(snap.result));
  if (card.note) cardEl.append(h('p', { class: 'dp-note', text: card.note }));
  const footer = h('footer', { class: 'dp-foot' });
  footer.append(h('span', { class: 'dp-id', text: 'deep-ptc · ' + snap.id + ' · rev ' + snap.rev }));
  if (!settled) {
    const ro = isReadOnly() ? { disabled: true } : {};
    const actions = h('div', { class: 'dp-actions' });
    if (snap.kind === 'question') {
      actions.append(h('button', { type: 'button', class: 'dp-btn dp-btn-primary', 'data-dp-action': 'answer', onclick: submitAnswer, text: 'Send answer', ...ro }));
    } else if (Array.isArray(card.actions) && card.actions.length > 0) {
      for (const action of card.actions) {
        const style = action.style === 'primary' ? ' dp-btn-primary' : action.style === 'danger' ? ' dp-btn-danger' : '';
        actions.append(h('button', { type: 'button', class: 'dp-btn' + style, 'data-dp-action': 'card:' + action.id, onclick: () => pressCardAction(action), text: action.label ?? action.id, ...ro }));
      }
    }
    if (actions.childNodes.length > 0) footer.append(actions);
  }
  cardEl.append(footer);
  cardEl.append(h('div', { class: 'dp-error', role: 'alert', 'data-dp-error': '1' }));
  cardEl.append(h('div', { class: 'dp-notice', role: 'status', 'data-dp-notice': '1' }));
  root.replaceChildren(cardEl);
  syncError();
  renderNotice();
}

// ---- Actions -------------------------------------------------------------------------------------
function setBusy(flag) {
  busy = flag;
  const disable = flag || isReadOnly();
  for (const button of root.querySelectorAll('[data-dp-action]')) {
    if (disable) button.setAttribute('disabled', '');
    else button.removeAttribute('disabled');
  }
}

function errorFromResult(result) {
  if (!result) return 'No response from the card server.';
  const texts = (result.content ?? []).filter(item => item?.type === 'text').map(item => item.text).filter(Boolean);
  return texts.join('\n') || result.structuredContent?.error || '';
}

async function deliver(message) {
  pendingMessage = null;
  notice = '';
  if (hostConnected && !canSendMessage()) {
    pendingMessage = message;
    notice = 'Your response was saved, but this host cannot send it back to the conversation automatically. Tell the agent in chat that you responded.';
    renderNotice();
    return;
  }
  try {
    const response = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: message }] });
    if (response?.isError) throw new Error('the host rejected the message');
  } catch (error) {
    pendingMessage = message;
    notice = 'Your answer was saved, but it could not be delivered to the conversation: ' + (error?.message ?? String(error)) + '.';
  }
  renderNotice();
}

async function retrySend() {
  if (busy || !pendingMessage) return;
  const message = pendingMessage;
  setBusy(true);
  await deliver(message);
  setBusy(false);
}

async function submitAnswer() {
  if (busy || !current || current.phase !== 'open' || current.kind !== 'question') return;
  const read = readQuestionAnswers(current.card);
  if (read.error) { showError(read.error); return; }
  showError('');
  setBusy(true);
  try {
    const result = await app.callServerTool({ name: 'submit_answer', arguments: { id: myId, rev: myRev, answers: read.answers } });
    if (!result || result.isError) { showError(errorFromResult(result) || 'The answer could not be saved.'); return; }
    const payload = result.structuredContent ?? {};
    if (payload.card) adoptSnapshot(payload.card);
    if (!payload.duplicate && payload.message) await deliver(payload.message);
  } catch (error) {
    showError('Could not save the answer: ' + (error?.message ?? error));
  } finally {
    setBusy(false);
  }
}

async function pressCardAction(action) {
  if (busy || !current || current.phase !== 'open' || current.kind !== 'card') return;
  showError('');
  setBusy(true);
  try {
    const result = await app.callServerTool({ name: 'card_action', arguments: { id: myId, rev: myRev, actionId: action.id, values: readActionValues(current.card) } });
    if (!result || result.isError) { showError(errorFromResult(result) || 'The choice could not be saved.'); return; }
    const payload = result.structuredContent ?? {};
    if (payload.card) adoptSnapshot(payload.card);
    if (!payload.duplicate && payload.message) await deliver(payload.message);
  } catch (error) {
    showError('Could not save the choice: ' + (error?.message ?? error));
  } finally {
    setBusy(false);
  }
}

// ---- Snapshot flow and polling -------------------------------------------------------------------
function keyOf(snap) {
  return JSON.stringify([snap.id, snap.rev, snap.phase, snap.answers ?? null, snap.result ?? null, snap.updatedAt]);
}

function stopPoll() {
  clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll(delay = 4000) {
  if (!canCallTools() || !myId || myKind !== 'card' || mode !== 'card' || !current || current.phase !== 'open' || document.hidden) return;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const result = await app.callServerTool({ name: 'get_card', arguments: { id: myId } });
      if (result?.isError) {
        if (isUnknownIdResult(result)) { stopPoll(); return; }
        pollFailures += 1;
        if (pollFailures <= MAX_POLL_FAILURES) schedulePoll(nextPollDelay());
        return;
      }
      pollFailures = 0;
      const snap = result?.structuredContent?.card;
      if (snap) applyPolled(snap);
    } catch {
      pollFailures += 1;
      if (pollFailures <= MAX_POLL_FAILURES) schedulePoll(nextPollDelay());
      return;
    }
    schedulePoll();
  }, delay);
}

function applyPolled(snap) {
  if (!myId || snap.id !== myId) return;
  if (snap.rev > myRev) { mode = 'superseded'; current = snap; render(); stopPoll(); return; }
  if (snap.rev < myRev) return;
  if (snap.phase === 'dismissed') { mode = 'closed'; current = snap; render(); stopPoll(); return; }
  if (keyOf(snap) === lastKey) return;
  lastKey = keyOf(snap);
  current = snap;
  if (mode === 'card') render();
  if (snap.phase !== 'open') stopPoll();
}

function adoptSnapshot(snap) {
  if (!snap || snap.id !== myId) return;
  lastKey = keyOf(snap);
  current = snap;
  mode = 'card';
  render();
  if (snap.phase !== 'open') stopPoll();
}

function receiveInitial(snap) {
  myKind = 'card';
  myId = snap.id;
  myRev = snap.rev;
  current = snap;
  mode = 'card';
  pollFailures = 0;
  lastKey = keyOf(snap);
  render();
  schedulePoll(0);
}

// ---- Host wiring ---------------------------------------------------------------------------------
function applyHostContext(ctx) {
  if (!ctx) return;
  try {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  } catch (error) {
    console.error('[deep-ptc card] host theme error', error);
  }
}

app.ontoolinput = () => { if (!current) render(); };
app.ontoolresult = result => {
  const cardSnap = result?.structuredContent?.card;
  if (cardSnap) { receiveInitial(cardSnap); return; }
  const projectSnap = result?.structuredContent?.project;
  if (projectSnap) { receiveProjectInitial(projectSnap); return; }
  const taskSnap = result?.structuredContent?.task;
  if (taskSnap) receiveTaskInitial(taskSnap);
};
app.ontoolcancelled = () => {
  if (!current) {
    stopPoll();
    mode = 'closed';
    render();
  }
};
app.onhostcontextchanged = applyHostContext;
app.onerror = error => console.error('[deep-ptc card]', error);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(pollTimer);
  else { pollFailures = 0; scheduleActivePoll(0); }
});

render();
app.connect().then(() => {
  hostConnected = true;
  applyHostContext(app.getHostContext());
  if (current) {
    if (isReadOnly()) render();
    else scheduleActivePoll(0);
  }
}).catch(error => {
  console.error('[deep-ptc card] connect failed', error);
  mode = 'unavailable';
  render();
});
