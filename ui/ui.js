// SPDX-License-Identifier: GPL-3.0-or-later
// ui/ui.js: the display for icebreaker's Node engine. It computes nothing: it listens to the
// engine's event stream (GET /events), draws what arrives, and asks for things with small POSTs.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.
'use strict';

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = (n) => Math.round(n).toLocaleString('en-US');
function bytes(n) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + units[i];
}
const post = (path, body = {}) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (res) => { if (!res.ok) problem((await res.json()).error); });
function problem(text) { $('status').textContent = text; }
function canvas(id) {                          // a canvas sized for sharp lines on any screen
  const c = $(id), ratio = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  c.width = Math.round(w * ratio); c.height = Math.round(h * ratio);
  const g = c.getContext('2d'); g.scale(ratio, ratio); g.clearRect(0, 0, w, h);
  return { g, w, h };
}
const MONO = '11px ui-monospace, Menlo, Consolas, monospace';

let machine = null, settings = null, shorKey = 143, rhythmKey = 15;
const figures = {};                            // the last numbers behind each picture, to redraw on a theme change

// ── the worked sheets ──
function sheetReset(exp) { $('work-' + exp).textContent = ''; }
function stepAdd({ exp, id, label, text, kind }) {
  const item = document.createElement('li'), box = document.createElement('div'), k = document.createElement('span'), f = document.createElement('span');
  k.className = 'k'; k.textContent = label; f.className = 'f' + (kind ? ' ' + kind : ''); f.textContent = text; f.dataset.step = id;
  box.append(k, f); item.append(box); $('work-' + exp).append(item);
}
function stepUpdate({ exp, id, text, kind }) {
  const f = $('work-' + exp).querySelector(`[data-step="${id}"]`);
  if (f) { f.textContent = text; f.className = 'f' + (kind ? ' ' + kind : ''); }
}

// ── the crack bar ──
function drawStages({ done = -1, values = {} } = {}) {
  figures.stage = { done, values };
  const bar = $('stages'); bar.textContent = '';
  (machine ? machine.stages : []).forEach(([name, what], i) => {
    const cell = document.createElement('div'), small = document.createElement('small'), value = document.createElement('b');
    cell.className = 'c ' + (i < done ? 'lock' : i === done ? 'next' : i >= 2 && i <= 4 ? 'free' : 'want');
    small.textContent = name; value.textContent = values[name] !== undefined ? values[name] : what;
    cell.append(small, value); bar.append(cell);
  });
}

// ── the pictures ──
const draw = {
  rhythm({ N, r, values }) {
    const { g, w, h } = canvas('rhythm'), step = w / values.length, colours = [css('--accent'), css('--ok')];
    g.font = MONO; g.textAlign = 'center';
    values.forEach((v, x) => {
      const bar = (v / N) * (h - 34);
      g.fillStyle = colours[Math.floor(x / r) % 2];
      g.fillRect(x * step + 1, h - 18 - bar, Math.max(step - 2, 1), bar);
      if (step > 15) { g.fillStyle = css('--fg'); g.fillText(v, x * step + step / 2, h - 22 - bar); }
    });
    g.fillStyle = css('--dim');
    for (let x = 0; x < values.length; x += r) g.fillText('x=' + x, x * step + step / 2, h - 4);
  },
  race({ rows }) {
    const { g, w, h } = canvas('race');
    if (!rows.length) return;
    const left = 56, base = h - 22, logMax = Math.log2(Math.max(...rows.map((r) => r.ms), 1)) + 1, logMin = -3, step = (w - left - 8) / 9;
    g.font = MONO;
    for (let e = -3; e <= logMax; e += 2) {
      const y = base - ((e - logMin) / (logMax - logMin)) * (base - 12);
      g.strokeStyle = css('--rule'); g.beginPath(); g.moveTo(left, y); g.lineTo(w, y); g.stroke();
      g.fillStyle = css('--dim'); g.textAlign = 'right'; g.fillText((2 ** e >= 1 ? 2 ** e : (2 ** e).toFixed(2)) + ' ms', left - 6, y + 4);
    }
    rows.forEach((r, i) => {
      const y = base - ((Math.log2(Math.max(r.ms, 0.125)) - logMin) / (logMax - logMin)) * (base - 12);
      g.fillStyle = css('--hi'); g.fillRect(left + i * step + 3, y, step - 6, base - y);
      g.fillStyle = css('--dim'); g.textAlign = 'center'; g.fillText(r.bits + '-bit', left + i * step + step / 2, h - 6);
    });
  },
  comb({ first, spacing, shown, Q }) {
    const { g, w, h } = canvas('comb'), step = w / shown;
    g.fillStyle = css('--rule'); g.fillRect(0, h - 14, w, 1);
    g.fillStyle = css('--ok');
    for (let x = first; x < shown; x += spacing) g.fillRect(x * step, 6, Math.max(step - 1, 2), h - 20);
    g.fillStyle = css('--dim'); g.font = MONO;
    g.textAlign = 'left'; g.fillText('x = 0', 0, h - 2); g.textAlign = 'right'; g.fillText('x = ' + fmt(shown) + ' of ' + fmt(Q), w, h - 2);
  },
  spectrum(figure) { spectrum('spectrum', figure); },
  zoom(figure) { spectrum('spectrum-zoom', figure); },
  lattice({ n, dots, mark }) {
    const { g, w, h } = canvas('lattice'), cell = Math.min(w, h) / n;
    g.fillStyle = css('--accent');
    for (const [c, d] of dots) g.fillRect(c * cell, (n - 1 - d) * cell, Math.max(cell, 1.6), Math.max(cell, 1.6));
    g.fillStyle = css('--hi'); g.beginPath(); g.arc(mark[0] * cell + cell / 2, (n - 1 - mark[1]) * cell + cell / 2, 5, 0, 2 * Math.PI); g.fill();
  },
};
function spectrum(id, { columns, from, to, mark }) {
  const { g, w, h } = canvas(id), peak = Math.max(...columns, 1e-12), step = w / columns.length;
  g.fillStyle = css('--accent');
  columns.forEach((v, c) => { const bar = (v / peak) * (h - 16); if (bar > 0.3) g.fillRect(c * step, h - 14 - bar, Math.max(step, 1), bar); });
  g.fillStyle = css('--rule'); g.fillRect(0, h - 14, w, 1);
  if (mark >= from && mark < to) {
    const x = ((mark - from) / (to - from)) * w;
    g.fillStyle = css('--hi'); g.fillRect(x - 1, 0, 2, h - 14);
    g.font = MONO; g.textAlign = x > w - 90 ? 'right' : 'left'; g.fillText('measured', x + (x > w - 90 ? -5 : 5), 11);
  }
}
function figure(f) { figures[f.name] = f; draw[f.name](f); }

// ── the work, live ──
function live({ threads, rate, tried, pass, memory, ceiling }) {
  $('stRate').textContent = threads.length ? fmt(rate) : '—';
  $('stThreads').textContent = pass ? '1' : threads.filter((t) => t.on).length;
  $('stPass').textContent = pass ? `${pass.pass} / ${pass.of}` : '—';
  $('stTried').textContent = tried ? fmt(tried) : '—';
  $('memBar').style.width = Math.min(100, 100 * memory / ceiling) + '%';
  $('memText').textContent = memory ? `${bytes(memory)} of your ${bytes(ceiling)} ceiling` : '0 of your ceiling in use';
  if (!threads.length && $('actCores').children.length && !pass) { for (const fill of $('actCores').querySelectorAll('i')) fill.style.height = '0'; return; }
  if (!threads.length) return;
  const cores = $('actCores'), body = $('actTable');
  if (cores.children.length !== threads.length) {
    cores.textContent = ''; body.textContent = '';
    threads.forEach((_, i) => {
      const slot = document.createElement('span'); slot.append(document.createElement('i')); cores.append(slot);
      const row = document.createElement('tr'); for (let c = 0; c < 5; c++) row.append(document.createElement('td'));
      row.cells[0].textContent = 'thread ' + (i + 1); body.append(row);
    });
  }
  threads.forEach((t, i) => {
    cores.children[i].firstChild.style.height = t.on ? Math.round(t.worked * 100) + '%' : '0';
    const row = body.rows[i];
    row.cells[1].textContent = `${fmt(t.from)} … ${fmt(t.to)}` + (t.hit ? `   hit: ${t.hit}` : '   no divisor');
    row.cells[2].textContent = fmt(t.steps); row.cells[3].textContent = fmt(t.rate) + ' / s';
    row.cells[4].textContent = t.on ? Math.round(t.worked * 100) + '% of the time' : 'finished';
  });
}
function status({ text, running }) {
  $('status').textContent = text; $('stop').disabled = !running;
  $('linkText').textContent = running ? text : 'idle: nothing is running';
  $('linkDot').className = 'dot' + (running ? ' live' : ''); $('gDot').className = 'dot' + (running ? ' live' : '');
  $('gState').textContent = running ? 'working' : 'idle';
}

// ── limits, keys, tables ──
function showSettings(next) {
  settings = next;
  const steps = machine.memorySteps;
  $('ctl-threads').max = machine.cores; $('ctl-threads').value = settings.threads;
  $('ctl-share').value = settings.share;
  $('ctl-mem').max = steps.length - 1; $('ctl-mem').value = Math.max(0, steps.indexOf(settings.memoryMB));
  $('o-threads').textContent = `${settings.threads} of ${machine.cores}`;
  $('o-share').textContent = settings.share + '%';
  $('o-mem').textContent = bytes(settings.memoryMB * 2 ** 20);
  $('railLimits').textContent = `${settings.threads} thread${settings.threads > 1 ? 's' : ''} at ${settings.share}% · ${bytes(settings.memoryMB * 2 ** 20)}`;
  showKeys();
}
function showKeys() {
  const ceiling = settings.memoryMB * 2 ** 20;
  for (const b of document.querySelectorAll('[data-key]')) {
    const key = machine.shorKeys.find((k) => k.N === Number(b.dataset.key));
    b.setAttribute('aria-pressed', String(key.N === shorKey)); b.classList.toggle('over', key.memory > ceiling);
  }
  const key = machine.shorKeys.find((k) => k.N === shorKey);
  $('key-note').textContent = `${key.N} needs ${key.qubits} qubits: ${fmt(2 ** key.qubits)} complex numbers, about ${bytes(key.memory)} of memory. ` +
    (key.memory > ceiling ? `That is over your ${bytes(ceiling)} ceiling, so it will not run.` : `That is within your ${bytes(ceiling)} ceiling.`);
  for (const b of document.querySelectorAll('[data-rhythm]')) b.setAttribute('aria-pressed', String(Number(b.dataset.rhythm) === rhythmKey));
}
function median(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : 0;
}
function showMeasured(log) {
  const body = $('log'); body.textContent = '';
  const row = (cells) => { const tr = document.createElement('tr'); cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); }); body.appendChild(tr); };
  const divides = log.filter((e) => e.kind === 'divide'), ffts = log.filter((e) => e.kind === 'fft');
  for (const threads of [...new Set(divides.map((e) => e.threads))].sort((a, b) => a - b)) {
    const mine = divides.filter((e) => e.threads === threads);
    row([`trial division, ${threads} thread${threads > 1 ? 's' : ''}`, fmt(median(mine.map((e) => e.rate))) + ' divisions a second while working', mine.length + (mine.length > 1 ? ' keys' : ' key')]);
  }
  for (const t of [...new Set(ffts.map((e) => e.t))].sort((a, b) => a - b)) {
    const mine = ffts.filter((e) => e.t === t);
    row([`transform, ${t} qubits`, `processor ${median(mine.map((e) => e.cpuMs)).toFixed(0)} ms`, mine.length + (mine.length > 1 ? ' runs' : ' run')]);
  }
  if (!body.children.length) row(['Nothing measured yet', 'Run experiment 2 or 3', '']);
}
function firstState(state) {
  machine = state;
  $('railCpu').textContent = `${state.cores} thread${state.cores > 1 ? 's' : ''}`;
  $('railMem').textContent = bytes(state.totalMemory);
  $('railNode').textContent = `Node.js ${state.node} · ${state.platform}`;
  const button = (parent, attr, value, text) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'; b.dataset[attr] = value; b.textContent = text; parent.append(b); return b; };
  if (!document.querySelector('[data-rhythm]')) {
    for (const N of state.rhythmKeys) button($('rhythm-keys'), 'rhythm', N, N).addEventListener('click', () => { rhythmKey = N; showKeys(); post('/run/rhythm', { N }); });
    const again = document.createElement('button'); again.type = 'button'; again.textContent = 'Another base'; again.addEventListener('click', () => post('/run/rhythm', { N: rhythmKey })); $('rhythm-keys').append(again);
    for (const key of state.shorKeys) button($('shor-keys'), 'key', key.N, key.N).addEventListener('click', () => { shorKey = key.N; showKeys(); });
    const run = document.createElement('button'); run.type = 'button'; run.id = 'shor-run'; run.textContent = 'Run the quantum attack'; run.addEventListener('click', () => post('/run/shor', { N: shorKey })); $('shor-keys').append(run);
    post('/run/rhythm', { N: rhythmKey });
  }
  const ladder = $('ladder'); ladder.textContent = '';
  for (const r of state.wall) { const tr = document.createElement('tr'); for (const c of [r.qubits + ' qubits', r.memory, r.what]) { const td = document.createElement('td'); td.textContent = c; tr.append(td); } ladder.append(tr); }
  showSettings(state.settings); showMeasured(state.measured); drawStages();
  status({ text: state.running ? 'An experiment is running…' : 'Idle. Nothing is running.', running: state.running });
}

// ── start ──
document.addEventListener('DOMContentLoaded', () => {
  // every worked sheet can be copied as plain text
  document.querySelectorAll('ol.calc').forEach((list) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'ghost copywork'; button.textContent = 'Copy this working';
    button.addEventListener('click', async () => {
      const text = [...list.querySelectorAll('li:not(.dim)')].map((li, i) => `${i + 1}. ${li.querySelector('.k').textContent.toUpperCase()}\n${li.querySelector('.f').textContent.replace(/^/gm, '   ')}`).join('\n');
      if (!text) return;
      try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; } catch { button.textContent = 'Copying is blocked here: select the text instead'; }
      setTimeout(() => { button.textContent = 'Copy this working'; }, 1600);
    });
    (list.closest('.wkgrid') || list).after(button);       // below the sheet and its picture, not between them
  });

  const stream = new EventSource('/events');
  const on = (name, handler) => stream.addEventListener(name, (e) => handler(JSON.parse(e.data)));
  on('state', firstState); on('settings', showSettings);
  on('sheet', ({ exp }) => sheetReset(exp)); on('step', stepAdd); on('update', stepUpdate);
  on('stage', drawStages); on('figure', figure); on('live', live); on('status', status);
  on('measured', showMeasured); on('problem', ({ text }) => problem(text));
  stream.onerror = () => { $('linkText').textContent = 'the engine is not answering: is the Node process still running?'; $('linkDot').className = 'dot'; };

  $('race-run').addEventListener('click', () => post('/run/slow'));
  $('curve-run').addEventListener('click', () => post('/run/curve'));
  $('stop').addEventListener('click', () => post('/stop'));
  $('ctl-threads').addEventListener('input', (e) => post('/limits', { threads: Number(e.target.value) }));
  $('ctl-share').addEventListener('input', (e) => post('/limits', { share: Number(e.target.value) }));
  $('ctl-mem').addEventListener('input', (e) => post('/limits', { memoryMB: machine.memorySteps[Number(e.target.value)] }));
  $('ctl-reset').addEventListener('click', () => post('/limits', machine.defaults));

  const menus = [...document.querySelectorAll('.gmenu')], closeMenus = () => menus.forEach((m) => { m.classList.remove('open'); m.querySelector('.gtop').setAttribute('aria-expanded', 'false'); });
  menus.forEach((menu) => {
    const top = menu.querySelector('.gtop');
    top.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.classList.contains('open'); closeMenus(); if (!open) { menu.classList.add('open'); top.setAttribute('aria-expanded', 'true'); } });
    top.addEventListener('mouseenter', () => { if (menus.some((m) => m.classList.contains('open')) && !menu.classList.contains('open')) { closeMenus(); menu.classList.add('open'); top.setAttribute('aria-expanded', 'true'); } });
  });
  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
  document.querySelectorAll('[data-act]').forEach((item) => item.addEventListener('click', () => { const target = $(item.dataset.act); target.scrollIntoView({ block: 'center' }); target.click(); }));
  const showTheme = () => { $('gThemeName').textContent = window.SGTheme.current(); };
  document.querySelectorAll('[data-theme-set]').forEach((item) => item.addEventListener('click', () => {
    window.SGTheme.set(item.dataset.themeSet); showTheme();
    for (const name of Object.keys(draw)) if (figures[name]) draw[name](figures[name]);
    if (figures.stage) drawStages(figures.stage);
  }));
  showTheme();
  const tick = () => { $('gClock').textContent = new Date().toTimeString().slice(0, 5); };
  tick(); setInterval(tick, 20000);
});
