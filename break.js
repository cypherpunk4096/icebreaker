// SPDX-License-Identifier: GPL-3.0-or-later
// break.js: the page logic of https://cypherpunk.pythai.net/icebreaker/
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors.
//
// This program is free software: you can redistribute it and/or modify it under the terms of the
// GNU General Public License as published by the Free Software Foundation, either version 3 of the
// License, or (at your option) any later version. It is distributed WITHOUT ANY WARRANTY. See LICENSE.
//
// Everything this page runs is in three files you can read: index.html, break.js, worker.js.
// Nothing is minified, nothing is loaded from another site, nothing is sent anywhere.
'use strict';

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = (n) => Math.round(n).toLocaleString('en-US');

// ───────────────────────────── small number theory ─────────────────────────────
function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }
function modpow(base, exp, mod) {            // safe while mod < 2^26 (products stay below 2^53)
  let result = 1; base %= mod;
  while (exp > 0) { if (exp & 1) result = (result * base) % mod; base = (base * base) % mod; exp = Math.floor(exp / 2); }
  return result;
}
function modinv(a, m) {
  let [r0, r1, t0, t1] = [m, ((a % m) + m) % m, 0, 1];
  while (r1) { const q = Math.floor(r0 / r1); [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
  return ((t0 % m) + m) % m;
}
function isPrime(n) { if (n < 2 || n % 2 === 0) return n === 2; for (let d = 3; d * d <= n; d += 2) if (n % d === 0) return false; return true; }
function period(a, N) { let r = 1, v = a % N; while (v !== 1) { v = (v * a) % N; r++; } return r; }
function randomInt(lo, hi) { return lo + Math.floor(Math.random() * (hi - lo)); }
function bytes(n) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + units[i];
}
function canvas(id) {                          // a canvas sized for sharp lines on any screen
  const c = $(id), ratio = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  c.width = Math.round(w * ratio); c.height = Math.round(h * ratio);
  const g = c.getContext('2d'); g.scale(ratio, ratio); g.clearRect(0, 0, w, h);
  return { g, w, h };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function ask(worker, message, job) {           // one question, one answer; Stop rejects it
  return new Promise((resolve, reject) => {
    if (job && job.abort) { reject(new Error('stopped by you')); return; }   // Stop came while this thread was resting
    if (job) job.cancel.push(reject);
    worker.onmessage = (e) => { if (e.data.progress) { if (job && job.onProgress) job.onProgress(e.data); } else resolve(e.data); };
    worker.onerror = (e) => reject(new Error(e.message || 'worker failed'));
    worker.postMessage(message);
  });
}

// ───────────────────────────── show your work ─────────────────────────────
// Each experiment writes its steps into a numbered sheet: a label, then the arithmetic with the real
// numbers in it. sheet(id) clears the list and returns the function that adds a line; that function
// returns the line's element, so a running step can update itself in place.
function sheet(id) {
  const list = $(id); list.textContent = '';
  return (label, maths, kind) => {
    const item = document.createElement('li'), box = document.createElement('div');
    const k = document.createElement('span'), f = document.createElement('span');
    k.className = 'k'; k.textContent = label;
    f.className = 'f' + (kind ? ' ' + kind : ''); f.textContent = maths;
    box.append(k, f); item.append(box); list.append(item);
    return f;
  };
}
function euclid(a, b) {                        // the steps of Euclid's algorithm for gcd(a, b), written out
  const steps = [];
  while (b) { steps.push(`${a} = ${Math.floor(a / b)}×${b} + ${a % b}`); [a, b] = [b, a % b]; }
  return { gcd: a, text: steps.slice(0, 6).join(';  ') + (steps.length > 6 ? ';  …' : '') };
}
const sup = (n) => String(n).replace(/[0-9]/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]);

// ───────────────────────────── the controls: you set the limits ─────────────────────────────
// Every experiment reads these values, and nothing runs until you press its button. The choices are kept
// in this browser only (localStorage) so they are still yours on the next visit.
const CORES = Math.max(1, navigator.hardwareConcurrency || 1);
const DEVICE_GB = navigator.deviceMemory || null;      // rounded by the browser, at most 8; absent in Firefox and Safari
// the memory ceiling never offers more than half of what the device reports
const MEMORY_STEPS = [16, 32, 64, 128, 256, 512, 1024, 2048].filter((mb) => !DEVICE_GB || mb <= DEVICE_GB * 512);
const GPU_MODES = ['off', 'low-power', 'high-performance'];
const GPU_NAMES = { 'off': 'off', 'low-power': 'on, low power', 'high-performance': 'on, high performance' };
const DEFAULTS = {
  threads: Math.max(1, CORES - 1),                       // leave one thread for the rest of your machine
  cpuShare: 80,                                          // percent of the time each thread may work
  memoryMB: MEMORY_STEPS.includes(256) ? 256 : MEMORY_STEPS[MEMORY_STEPS.length - 1],
  gpu: 'low-power',
  gpuShare: 80,                                          // percent of the time the graphics card may work
};
const SETTINGS_KEY = 'icebreaker:settings', LOG_KEY = 'icebreaker:log';

function checked(raw) {                        // every stored value is checked; anything out of range becomes the default
  const o = raw && typeof raw === 'object' ? raw : {}, whole = (x) => (Number.isInteger(x) ? x : null);
  const inRange = (x, lo, hi, fallback) => (whole(x) !== null && x >= lo && x <= hi ? x : fallback);
  return {
    threads: inRange(o.threads, 1, CORES, DEFAULTS.threads),
    cpuShare: inRange(o.cpuShare, 10, 100, DEFAULTS.cpuShare),
    memoryMB: MEMORY_STEPS.includes(o.memoryMB) ? o.memoryMB : DEFAULTS.memoryMB,
    gpu: GPU_MODES.includes(o.gpu) ? o.gpu : DEFAULTS.gpu,
    gpuShare: inRange(o.gpuShare, 10, 100, DEFAULTS.gpuShare),
  };
}
let settings = (() => { try { return checked(JSON.parse(localStorage.getItem(SETTINGS_KEY))); } catch (e) { return checked(null); } })();
function setSettings(patch) {
  settings = checked({ ...settings, ...patch });
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* storage is off: the choice lasts for this visit */ }
  showSettings();
}
function showSettings() {
  $('ctl-threads').max = CORES; $('ctl-threads').value = settings.threads;
  $('ctl-cpu').value = settings.cpuShare;
  $('ctl-mem').max = MEMORY_STEPS.length - 1; $('ctl-mem').value = MEMORY_STEPS.indexOf(settings.memoryMB);
  $('ctl-gpu').value = GPU_MODES.indexOf(settings.gpu);
  $('ctl-gpushare').value = settings.gpuShare; $('ctl-gpushare').disabled = settings.gpu === 'off' || !navigator.gpu;
  $('ctl-gpu').disabled = !navigator.gpu;
  $('o-threads').textContent = `${settings.threads} of ${CORES}`;
  $('o-cpu').textContent = settings.cpuShare + '%';
  $('o-mem').textContent = bytes(settings.memoryMB * 2 ** 20);
  $('o-gpu').textContent = navigator.gpu ? GPU_NAMES[settings.gpu] : 'not offered by this browser';
  $('o-gpushare').textContent = settings.gpu === 'off' || !navigator.gpu ? 'n/a' : settings.gpuShare + '%';
  if (typeof setKey === 'function' && $('key-note').textContent) setKey(act3.N);   // the ceiling decides which keys fit
  $('railLimits').textContent = `${settings.threads} thread${settings.threads > 1 ? 's' : ''} at ${settings.cpuShare}% · ${bytes(settings.memoryMB * 2 ** 20)} · card ${navigator.gpu ? GPU_NAMES[settings.gpu] : 'n/a'}`;
}

// One job at a time, and Stop ends it at once: workers are terminated, the graphics device is destroyed.
let job = null;
function startJob(label) {
  if (job) return null;
  job = { abort: false, workers: [], cancel: [], device: null };
  $('stop').disabled = false; status(label);
  return job;
}
function endJob(text) { job = null; $('stop').disabled = true; status(text || 'Idle. Nothing is running.'); }
function stopAll() {
  if (!job) return;
  job.abort = true;
  job.workers.forEach((w) => w.terminate());
  if (job.device) job.device.destroy();
  job.cancel.forEach((reject) => reject(new Error('stopped by you')));
}
function status(text) {
  $('status').textContent = text;
  const idle = !job;
  $('linkText').textContent = idle ? 'idle: nothing is running' : text;
  $('linkDot').className = 'dot' + (idle ? '' : ' live'); $('gDot').className = 'dot' + (idle ? '' : ' live');
  $('gState').textContent = idle ? 'idle' : 'working';
}
// What this device measured, kept in this browser only (the last 50 runs) and never sent.
function readLog() { try { const l = JSON.parse(localStorage.getItem(LOG_KEY)); return Array.isArray(l) ? l.slice(-50) : []; } catch (e) { return []; } }
function record(entry) {
  const log = [...readLog(), entry].slice(-50);
  try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch (e) { /* storage is off */ }
  showLog(log);
}
function median(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : 0;
}
function showLog(log = readLog()) {
  const body = $('log'); body.textContent = '';
  const row = (cells) => { const tr = document.createElement('tr'); cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); }); body.appendChild(tr); };
  const divides = log.filter((e) => e.kind === 'divide'), ffts = log.filter((e) => e.kind === 'fft');
  for (const threads of [...new Set(divides.map((e) => e.threads))].sort((a, b) => a - b)) {
    const mine = divides.filter((e) => e.threads === threads);
    row([`trial division, ${threads} thread${threads > 1 ? 's' : ''}`, fmt(median(mine.map((e) => e.rate))) + ' divisions a second while working', mine.length + (mine.length > 1 ? ' keys' : ' key')]);
  }
  for (const t of [...new Set(ffts.map((e) => e.t))].sort((a, b) => a - b)) {
    const mine = ffts.filter((e) => e.t === t), gpu = median(mine.map((e) => e.gpuMs));
    row([`transform, ${t} qubits`, `processor ${median(mine.map((e) => e.cpuMs)).toFixed(0)} ms` + (gpu ? ` · graphics card ${gpu.toFixed(0)} ms` : ''), mine.length + (mine.length > 1 ? ' runs' : ' run')]);
  }
  if (!body.children.length) row(['Nothing measured yet', 'Run experiment 2 or 3', '']);
}

// ───────────────────────────── Act 1: the lock is a rhythm ─────────────────────────────
const act1 = { N: 15, a: 7 };

function drawRhythm() {
  const { N, a } = act1, r = period(a, N);
  const count = Math.min(48, Math.max(4 * r, 16)), values = [];
  for (let x = 0, v = 1; x < count; x++) { values.push(v); v = (v * a) % N; }
  const { g, w, h } = canvas('rhythm');
  const step = w / count, colours = [css('--accent'), css('--ok')];
  g.font = '11px ui-monospace, Menlo, Consolas, monospace'; g.textAlign = 'center';
  values.forEach((v, x) => {
    const bar = (v / N) * (h - 34);
    g.fillStyle = colours[Math.floor(x / r) % 2];          // each repeat gets the other colour
    g.fillRect(x * step + 1, h - 18 - bar, Math.max(step - 2, 1), bar);
    if (step > 15) { g.fillStyle = css('--fg'); g.fillText(v, x * step + step / 2, h - 22 - bar); }
  });
  g.fillStyle = css('--dim');
  for (let x = 0; x < count; x += r) g.fillText('x=' + x, x * step + step / 2, h - 4);

  const line = sheet('rhythm-work'), e = euclid(N, a);
  line('the key', `N = ${N}. Its two prime factors are the secret.`);
  line('pick a base', `a = ${a}.  It must share no factor with N:  ${e.text}  →  gcd = ${e.gcd} ✓`);
  line('the rule', `x  ↦  a${sup('x').replace(/./, 'ˣ')} mod N: multiply by ${a}, keep the remainder after dividing by ${N}`);
  line('the sequence', values.slice(0, Math.min(2 * r + 1, 19)).join(', ') + ', …');
  line('the rhythm', `r = ${r}: the smallest r with ${a}${sup(r)} mod ${N} = 1`, 'eta');
  if (r % 2) { line('this base fails', `r is odd, so a^(r/2) is not a whole power. An attacker simply picks another base.`, 'verdict'); return; }
  const half = modpow(a, r / 2, N);
  line('half-way', `h = ${a}${sup(r / 2)} mod ${N} = ${half}`);
  if (half === N - 1) { line('this base fails', `h = N − 1, so h + 1 is N itself and tells nothing. An attacker simply picks another base.`, 'verdict'); return; }
  line('why it works', `h² = ${a}${sup(r)} ≡ 1 (mod ${N}), so (h − 1)(h + 1) = ${half - 1} × ${half + 1} = ${(half - 1) * (half + 1)} = ${(half - 1) * (half + 1) / N} × ${N}.  N divides the product but neither part, so each part holds one prime.`);
  const p1 = gcd(half - 1, N), q1 = gcd(half + 1, N);
  line('the factors', `gcd(${half - 1}, ${N}) = ${p1}    gcd(${half + 1}, ${N}) = ${q1}`, 'eta');
  line('check', `${p1} × ${q1} = ${p1 * q1} = N ✓   The lock is open.`, 'ok');
}
function setRhythm(N) {
  act1.N = N;
  do { act1.a = randomInt(2, N - 1); } while (gcd(act1.a, N) !== 1 || period(act1.a, N) < 2);
  document.querySelectorAll('[data-rhythm]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.rhythm) === N)));
  drawRhythm();
}

// ───────────────────────────── Act 2: the slow way, on the threads you allow ─────────────────────────────
function randomPrime(bits) {
  for (;;) { const n = randomInt(2 ** (bits - 1), 2 ** bits) | 1; if (isPrime(n)) return n; }
}
// Try every odd divisor up to √N, split across the threads you allow. Each thread works in short slices and
// rests after every slice, so it is busy for the share of the time you set. Moving a slider acts on the next slice.
async function sweep(N, job) {
  const threads = settings.threads, top = Math.floor(Math.sqrt(N)) + 1, chunk = Math.ceil((top - 3) / threads);
  const workers = Array.from({ length: threads }, () => new Worker('worker.js'));
  job.workers = workers;
  const live = liveThreads(threads), ranges = [];
  const started = performance.now();
  const parts = await Promise.all(workers.map(async (worker, i) => {
    let from = 3 + i * chunk, span = 400000, found = 0, steps = 0, busy = 0;
    const to = Math.min(from + chunk, top);
    ranges.push([from, to]);
    while (from < to) {
      const end = Math.min(from + span, to), sliceStart = performance.now();
      const part = await ask(worker, { job: 'divide', N, from, to: end }, job);
      const ms = performance.now() - sliceStart;
      found = Math.max(found, part.found); steps += part.steps; busy += ms; from = end;
      if (ms < 30) span *= 2; else if (ms > 90) span = Math.max(100000, span / 2);   // slices of about 30 to 90 ms
      const rest = settings.cpuShare < 100 ? ms * (100 - settings.cpuShare) / settings.cpuShare : 0;
      live.update(i, { from: end - (part.steps * 2), to: end, steps, rate: steps / (busy / 1000), worked: ms / (ms + rest), hit: found });
      if (rest) await sleep(rest);
    }
    live.done(i);
    return { found, steps, busy };
  }));
  const ms = performance.now() - started;
  workers.forEach((w) => w.terminate()); job.workers = [];
  const steps = parts.reduce((sum, part) => sum + part.steps, 0), busy = Math.max(...parts.map((part) => part.busy), 0.1);
  return { ms, steps, threads, top, ranges, factor: Math.max(...parts.map((part) => part.found)), rate: steps / (busy / 1000) };
}

// The live panel: one bar and one table row per thread, updated after every slice of work.
let triedThisRun = 0;
function liveThreads(count) {
  const cores = $('actCores'), body = $('actTable'), rows = [], bars = [], state = [];
  cores.textContent = ''; body.textContent = '';
  for (let i = 0; i < count; i++) {
    const slot = document.createElement('span'), fill = document.createElement('i'); slot.append(fill); cores.append(slot); bars.push(fill);
    const row = document.createElement('tr');
    for (let c = 0; c < 5; c++) row.append(document.createElement('td'));
    row.cells[0].textContent = 'thread ' + (i + 1); row.cells[1].textContent = 'starting'; body.append(row); rows.push(row);
    state.push({ steps: 0, rate: 0, on: true });
  }
  const totals = () => {
    $('stRate').textContent = fmt(state.reduce((sum, t) => sum + (t.on ? t.rate : 0), 0));
    $('stThreads').textContent = state.filter((t) => t.on).length;
    $('stTried').textContent = fmt(triedThisRun + state.reduce((sum, t) => sum + t.steps, 0));
  };
  return {
    update(i, u) {
      state[i].steps = u.steps; state[i].rate = u.rate;
      bars[i].style.height = Math.round(u.worked * 100) + '%';
      rows[i].cells[1].textContent = `${fmt(u.from)} … ${fmt(u.to)}` + (u.hit ? `   hit: ${u.hit}` : '   no divisor');
      rows[i].cells[2].textContent = fmt(u.steps);
      rows[i].cells[3].textContent = fmt(u.rate) + ' / s';
      rows[i].cells[4].textContent = Math.round(u.worked * 100) + '% of the time';
      totals();
    },
    done(i) { state[i].on = false; bars[i].style.height = '0'; rows[i].cells[4].textContent = 'finished'; totals(); if (state.every((t) => !t.on)) triedThisRun += state.reduce((sum, t) => sum + t.steps, 0); },
  };
}
function liveIdle() {
  $('stThreads').textContent = '0'; $('stRate').textContent = '—'; $('stPass').textContent = '—';
  $('memBar').style.width = '0'; $('memText').textContent = '0 of your ceiling in use';
  $('gpuBar').style.width = '0'; $('gpuText').textContent = 'idle';
  for (const fill of $('actCores').querySelectorAll('i')) fill.style.height = '0';
}
function drawRace(rows) {
  const { g, w, h } = canvas('race');
  if (!rows.length) return;
  const left = 56, base = h - 22, logMax = Math.log2(Math.max(...rows.map((r) => r.ms), 1)) + 1, logMin = -3;
  const step = (w - left - 8) / 9;
  g.font = '11px ui-monospace, Menlo, Consolas, monospace';
  for (let e = -3; e <= logMax; e += 2) {                   // grid: each line is 4 times the one below
    const y = base - ((e - logMin) / (logMax - logMin)) * (base - 12);
    g.strokeStyle = css('--rule'); g.beginPath(); g.moveTo(left, y); g.lineTo(w, y); g.stroke();
    g.fillStyle = css('--dim'); g.textAlign = 'right'; g.fillText((2 ** e >= 1 ? 2 ** e : (2 ** e).toFixed(2)) + ' ms', left - 6, y + 4);
  }
  rows.forEach((r, i) => {
    const y = base - ((Math.log2(Math.max(r.ms, 0.125)) - logMin) / (logMax - logMin)) * (base - 12);
    g.fillStyle = css('--hi'); g.fillRect(left + i * step + 3, y, step - 6, base - y);
    g.fillStyle = css('--dim'); g.textAlign = 'center'; g.fillText(r.bits + '-bit', left + i * step + step / 2, h - 6);
  });
}
async function runRace() {
  const mine = startJob('Experiment 2 is running…');
  if (!mine) return;
  const rows = [];
  let line = sheet('race-work');
  triedThisRun = 0;
  drawRace(rows);
  try {
    for (let bits = 36; bits <= 52; bits += 2) {
      const p = randomPrime(bits / 2), q = randomPrime(bits / 2), N = p * q, root = Math.floor(Math.sqrt(N));
      status(`Experiment 2: ${bits}-bit key on ${settings.threads} thread${settings.threads > 1 ? 's' : ''}, each working ${settings.cpuShare}% of the time`);
      line = sheet('race-work');
      line(`key ${rows.length + 1} of 9`, `N = ${N}   (${bits} bits). The attacker sees only N.`);
      line('the plan', `if N = p × q then the smaller prime is at most √N = ${fmt(root)}. Test every odd d from 3 to ${fmt(root)}: is N mod d = 0?`);
      line('the cost', `at most (√N − 1) ÷ 2 = ${fmt((root - 1) / 2)} divisions`);
      const running = line('working', `${settings.threads} thread${settings.threads > 1 ? 's' : ''} sharing the range: see “the work, live”`, 'eta');
      const result = await sweep(N, mine);
      rows.push({ bits, ms: result.ms });
      drawRace(rows);
      record({ kind: 'divide', bits, threads: result.threads, share: settings.cpuShare, ms: Math.round(result.ms), rate: Math.round(result.rate) });
      running.textContent = result.ranges.map(([from, to], i) => `thread ${i + 1}: ${fmt(from)} … ${fmt(to)}`).join('\n');
      line('the hit', `N mod ${result.factor} = 0   →   p = ${result.factor}`, 'eta');
      line('the other prime', `q = N ÷ p = ${N} ÷ ${result.factor} = ${N / result.factor}`);
      line('check', `${result.factor} × ${N / result.factor} = ${result.factor * (N / result.factor)} = N ✓`, 'ok');
      line('measured', `${fmt(result.steps)} divisions in ${result.ms.toFixed(1)} ms on ${result.threads} thread${result.threads > 1 ? 's' : ''} at ${settings.cpuShare}%  =  ${fmt(result.rate)} a second while working`);
    }
    const last = rows[rows.length - 1], first = rows[0];
    // each 2 extra bits doubles the divisions, so a 2048-bit key takes 2^((2048-52)/2) times the 52-bit time
    const log10years = Math.log10(last.ms / 1000) + ((2048 - 52) / 2) * Math.log10(2) - Math.log10(3.156e7);
    line('the growth', `2 more bits  →  √N doubles  →  twice the divisions.  36 bits took ${first.ms.toFixed(1)} ms; 52 bits took ${last.ms.toFixed(1)} ms (2⁸ = 256 times the divisions)`);
    line('a real key', `2048 bits needs 2${sup((2048 - 52) / 2)} times the 52-bit work:  ${(last.ms / 1000).toFixed(2)} s × 2${sup(998)} ≈ 10${sup(Math.round(log10years))} years.  The universe is about 10¹⁰ years old.`, 'verdict');
    liveIdle(); endJob();
  } catch (error) {
    line('stopped', error.message, 'verdict');
    liveIdle(); endJob('Stopped. Nothing is running.');
  }
}

// ───────────────────────────── Act 3: the quantum way, simulated ─────────────────────────────
let act3 = { N: 143 };
// Memory one run takes, in bytes, counted from the arrays the code allocates (an estimate until it has run):
// the table of a^x (4 per value), the register (2), the processor's transform (28), and with the graphics card
// two buffers and a read-back on the card (24) plus the copies sent to and from it (12).
const ramFor = (t) => 34 * 2 ** t;
const gpuExtraFor = (t) => 36 * 2 ** t;

function qubitsFor(N) { return 2 * Math.ceil(Math.log2(N + 1)); }       // register of at least N² values

// The quantum Fourier transform on the graphics card: one compute pass per qubit, each doing all the
// butterflies of that pass in parallel. Same arithmetic as transform() in worker.js, in 32-bit floats.
const SHADER = `
struct Params { half : u32 };
@group(0) @binding(0) var<storage, read>       src : array<vec2<f32>>;
@group(0) @binding(1) var<storage, read_write> dst : array<vec2<f32>>;
@group(0) @binding(2) var<uniform>             params : Params;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id : vec3<u32>) {
  let i = id.x;
  if (i >= arrayLength(&src)) { return; }
  let span = params.half * 2u;
  let k = i % span;
  let upper = k < params.half;
  let j = select(k - params.half, k, upper);
  let lo = i - k + j;
  let hi = lo + params.half;
  let angle = 6.283185307179586 * f32(j) / f32(span);
  let w = vec2<f32>(cos(angle), sin(angle));
  let a = src[lo];
  let b = src[hi];
  let wb = vec2<f32>(w.x * b.x - w.y * b.y, w.x * b.y + w.y * b.x);
  dst[i] = select(a - wb, a + wb, upper);
}`;

async function gpuTransform(mask, t, teeth, job) {
  if (!navigator.gpu) throw new Error('this browser does not offer WebGPU');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: settings.gpu === 'off' ? 'low-power' : settings.gpu });
  if (!adapter) throw new Error('no graphics adapter was offered');
  const device = await adapter.requestDevice();
  if (job) job.device = device;
  const Q = 2 ** t, size = Q * 8;
  if (size > device.limits.maxStorageBufferBindingSize) { device.destroy(); throw new Error('the register does not fit in this graphics card\'s buffers'); }
  device.pushErrorScope('validation');

  const started = performance.now();
  const input = new Float32Array(2 * Q);
  for (let x = 0, rev = 0; x < Q; x++) {                    // bit-reversed order, as in worker.js
    input[2 * rev] = mask[x];
    let bit = Q >> 1;
    while (rev & bit) { rev ^= bit; bit >>= 1; }
    rev |= bit;
  }
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const buffers = [device.createBuffer({ size, usage }), device.createBuffer({ size, usage })];
  device.queue.writeBuffer(buffers[0], 0, input);
  const pipeline = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
  // One pass per qubit, each submitted on its own. After every pass the card rests, so it is busy for the
  // share of the time you set.
  for (let pass = 0; pass < t; pass++) {
    if (job && job.abort) { device.destroy(); throw new Error('stopped by you'); }
    const passStart = performance.now();
    const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(params, 0, new Uint32Array([2 ** pass, 0, 0, 0]));
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: buffers[pass % 2] } },
      { binding: 1, resource: { buffer: buffers[(pass + 1) % 2] } },
      { binding: 2, resource: { buffer: params } }] });
    const encoder = device.createCommandEncoder(), compute = encoder.beginComputePass();
    compute.setPipeline(pipeline); compute.setBindGroup(0, group);
    compute.dispatchWorkgroups(Math.ceil(Q / 256));
    compute.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    const worked = performance.now() - passStart;
    if (job && job.onGpuPass) job.onGpuPass(pass + 1, t, worked);
    if (settings.gpuShare < 100) await sleep(worked * (100 - settings.gpuShare) / settings.gpuShare);
  }
  const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffers[t % 2], 0, readback, 0, size);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const problem = await device.popErrorScope();
  if (problem) { device.destroy(); throw new Error(problem.message); }
  const amplitudes = new Float32Array(readback.getMappedRange());
  const prob = new Float32Array(Q), scale = 1 / (Q * teeth);
  for (let y = 0; y < Q; y++) prob[y] = (amplitudes[2 * y] ** 2 + amplitudes[2 * y + 1] ** 2) * scale;
  const ms = performance.now() - started;
  const info = adapter.info || {};
  const name = [info.vendor, info.architecture || info.device].filter(Boolean).join(' ') || 'graphics card';
  readback.unmap(); device.destroy(); if (job) job.device = null;
  return { prob, ms, name, bytes: 3 * size };
}

function drawSpectrum(id, prob, from, to, mark) {
  const { g, w, h } = canvas(id);
  const columns = Math.floor(w), heights = new Float32Array(columns);
  let peak = 0;
  for (let y = from; y < to; y++) {                           // each pixel column shows its tallest value
    const c = Math.min(columns - 1, Math.floor(((y - from) / (to - from)) * columns));
    if (prob[y] > heights[c]) heights[c] = prob[y];
    if (prob[y] > peak) peak = prob[y];
  }
  g.fillStyle = css('--accent');
  for (let c = 0; c < columns; c++) { const bar = (heights[c] / peak) * (h - 16); g.fillRect(c, h - 14 - bar, 1, bar); }
  g.fillStyle = css('--rule'); g.fillRect(0, h - 14, w, 1);
  if (mark >= from && mark < to) {
    const x = ((mark - from) / (to - from)) * w;
    g.fillStyle = css('--hi'); g.fillRect(x - 1, 0, 2, h - 14);
    g.font = '11px ui-monospace, Menlo, Consolas, monospace'; g.textAlign = x > w - 90 ? 'right' : 'left';
    g.fillText('measured', x + (x > w - 90 ? -5 : 5), 11);
  }
}
function drawComb(mask, first, spacing) {
  const { g, w, h } = canvas('comb');
  const shown = Math.min(mask.length, Math.max(8 * spacing, 64)), step = w / shown;
  g.fillStyle = css('--rule'); g.fillRect(0, h - 14, w, 1);
  for (let x = 0; x < shown; x++) if (mask[x]) { g.fillStyle = css('--ok'); g.fillRect(x * step, 6, Math.max(step - 1, 2), h - 20); }
  g.fillStyle = css('--dim'); g.font = '11px ui-monospace, Menlo, Consolas, monospace';
  g.textAlign = 'left'; g.fillText('x = 0', 0, h - 2); g.textAlign = 'right'; g.fillText('x = ' + shown + ' of ' + fmt(mask.length), w, h - 2);
}
function periodFromMeasurement(y, Q, a, N) {  // y/Q ≈ j/r: walk the continued fraction of y/Q
  let [n, d, h0, h1, k0, k1] = [y, Q, 0, 1, 1, 0];
  const trail = [];                            // every convergent j/r tried, for the worked sheet
  while (d) {
    const q = Math.floor(n / d); [n, d] = [d, n - q * d];
    [h0, h1] = [h1, q * h1 + h0]; [k0, k1] = [k1, q * k1 + k0];
    if (k1 >= N) break;
    trail.push(`${h1}/${k1}`);
    for (let m = 1; m < 9; m++) if (k1 * m > 1 && modpow(a, k1 * m, N) === 1) return { r: k1 * m, trail, multiple: m };
  }
  return { r: 0, trail, multiple: 0 };
}
function measure(prob) {                       // pick one y with the probabilities the transform produced
  let u = Math.random(), y = 0;
  for (; y < prob.length - 1; y++) { u -= prob[y]; if (u <= 0) break; }
  return y;
}
async function sha256mod(text, m) {
  if (!(window.crypto && crypto.subtle)) return Array.from(new TextEncoder().encode(text)).reduce((h, b) => (h * 31 + b) % m, 7);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return digest.reduce((h, b) => (h * 256 + b) % m, 0);
}

const STAGES = [['key', 'N'], ['base', 'a'], ['register', 'qubits'], ['compute', 'aˣ mod N'], ['transform', 'peaks'], ['rhythm', 'r'], ['factors', 'p × q'], ['private', 'd'], ['forged', 'signature']];
function drawStages(done = -1, values = {}) {   // the crack bar: cells before `done` are locked, `done` is working
  const bar = $('stages'); bar.textContent = '';
  STAGES.forEach(([name, what], i) => {
    const cell = document.createElement('div'), small = document.createElement('small'), value = document.createElement('b');
    cell.className = 'c ' + (i < done ? 'lock' : i === done ? 'next' : i >= 2 && i <= 4 ? 'free' : 'want');
    small.textContent = name; value.textContent = values[name] !== undefined ? values[name] : what;
    cell.append(small, value); bar.append(cell);
  });
}
async function runShor() {
  const N = act3.N, t = qubitsFor(N), Q = 2 ** t;
  const ceiling = settings.memoryMB * 2 ** 20;
  if (ramFor(t) > ceiling) { sheet('shor-work')('not run', `this key needs about ${bytes(ramFor(t))} and your memory ceiling is ${bytes(ceiling)}. Raise the ceiling or pick a smaller key.`, 'verdict'); return; }
  const mine = startJob(`Experiment 3: ${t} qubits, about ${bytes(ramFor(t))} of memory`);
  if (!mine) return;
  const line = sheet('shor-work'), shown = { key: N }, stage = (i) => drawStages(i, shown);
  const worker = new Worker('worker.js'); mine.workers = [worker];
  const useGpu = settings.gpu !== 'off' && !!navigator.gpu && ramFor(t) + gpuExtraFor(t) <= ceiling;
  const memory = ramFor(t) + (useGpu ? gpuExtraFor(t) : 0);
  $('memBar').style.width = Math.min(100, 100 * memory / ceiling) + '%';
  $('memText').textContent = `${bytes(memory)} of your ${bytes(ceiling)} ceiling`;
  try {
    let a; do { a = randomInt(2, N - 1); } while (gcd(a, N) !== 1);
    const e0 = euclid(N, a);
    stage(1);
    line('the key', `N = ${N}. Nothing else is given to the attacker.`);
    line('pick a base', `a = ${a}.  ${e0.text}  →  gcd(a, N) = 1 ✓`);
    shown.base = a; stage(2);
    line('the register', `t = 2 × ⌈log₂ N⌉ = ${t} qubits, so Q = 2${sup(t)} = ${fmt(Q)} ≥ N² = ${fmt(N * N)}.  One register holds every x from 0 to ${fmt(Q - 1)} at once:\n|ψ⟩ = 1/√Q · Σₓ |x⟩`);
    shown.register = t + ' qubits'; stage(3);
    const prep = await ask(worker, { job: 'prepare', a, N, t }, mine);
    line('compute beside it', `|ψ⟩ = 1/√Q · Σₓ |x⟩ |${a}ˣ mod ${N}⟩\nx = 0, 1, 2, …  →  ${prep.sample.slice(0, 14).join(', ')}, …\n(a quantum computer does this in one pass; this simulator wrote all ${fmt(Q)} values into ${bytes(prep.tableBytes)} of RAM)`);
    const spacing0 = prep.second - prep.first;
    line('look at the answer', `the second register reads ${prep.seen}. Only the x that give ${prep.seen} survive:\nx = ${fmt(prep.first)}, ${fmt(prep.first + spacing0)}, ${fmt(prep.first + 2 * spacing0)}, …   (${fmt(prep.teeth)} of them, evenly spaced)\nThe spacing is the rhythm, but one reading shows only one x, never the spacing.`);
    shown.compute = 'reads ' + prep.seen; stage(4);
    drawComb(prep.mask, prep.first, spacing0);

    const passes = line('the transform', `quantum Fourier transform:  amplitude(y) = 1/√(Q·M) · Σₖ e^(2πi·(x₀ + k·r)·y / Q),  M = ${fmt(prep.teeth)}\nThe waves add up only where y is near a multiple of Q/r, and cancel everywhere else.\nworking…`, 'eta');
    const head = passes.textContent.replace('working…', '');
    let cpuPass = 0, gpuPass = 0;
    const showPasses = () => {
      passes.textContent = head + `processor: pass ${cpuPass} of ${t}` + (useGpu ? `   graphics card: pass ${gpuPass} of ${t}` : '') + `   (one pass per qubit, ${fmt(Q / 2)} butterflies each)`;
      $('stPass').textContent = `${Math.max(cpuPass, gpuPass)} / ${t}`;
    };
    mine.onProgress = (m) => { cpuPass = m.pass; showPasses(); };
    mine.onGpuPass = (pass) => { gpuPass = pass; $('gpuBar').style.width = (100 * pass / t) + '%'; $('gpuText').textContent = `pass ${pass} of ${t} at ${settings.gpuShare}%`; showPasses(); };
    $('stThreads').textContent = '1';
    const cpuJob = ask(worker, { job: 'fft', t, share: settings.cpuShare }, mine);
    cpuJob.catch(() => {});                         // Stop is reported once, below
    let gpu = null, gpuNote;
    if (settings.gpu === 'off') gpuNote = 'you switched it off';
    else if (!useGpu && navigator.gpu) gpuNote = `with it this run would need ${bytes(ramFor(t) + gpuExtraFor(t))}, over your ${bytes(ceiling)} ceiling`;
    else { try { gpu = await gpuTransform(prep.mask, t, prep.teeth, mine); } catch (error) { if (mine.abort) throw error; gpuNote = error.message; } }
    const cpu = await cpuJob;
    let prob = cpu.prob, where;
    if (gpu) {
      let worst = 0, peak = 0;
      for (let y = 0; y < Q; y++) { worst = Math.max(worst, Math.abs(gpu.prob[y] - cpu.prob[y])); peak = Math.max(peak, cpu.prob[y]); }
      const agree = worst <= peak * 1e-2;          // the card works in 32-bit numbers, the processor in 64-bit
      where = `graphics card (${gpu.name}): ${gpu.ms.toFixed(0)} ms at ${settings.gpuShare}%, ${bytes(gpu.bytes)} of graphics memory\n` +
        `processor: ${cpu.ms.toFixed(0)} ms at ${settings.cpuShare}%, ${bytes(cpu.bytes)} of RAM\n` +
        (agree ? `the two agree to within ${(100 * worst / peak).toFixed(2)}% of the tallest peak (32-bit against 64-bit numbers)`
               : `the two DISAGREE by ${(100 * worst / peak).toFixed(1)}%, so the processor's result is used`);
      if (agree) prob = gpu.prob;
    } else {
      where = `processor: ${cpu.ms.toFixed(0)} ms at ${settings.cpuShare}%, ${bytes(cpu.bytes)} of RAM\ngraphics card not used: ${gpuNote}`;
    }
    passes.textContent = head + `${t} passes, ${fmt(Q / 2)} butterflies each = ${fmt(t * Q / 2)} operations`;
    passes.className = 'f';
    line('where it ran', where);
    record({ kind: 'fft', t, cpuMs: Math.round(cpu.ms), gpuMs: gpu ? Math.round(gpu.ms) : 0, cpuShare: settings.cpuShare, gpuShare: gpu ? settings.gpuShare : 0 });

    let y, found, r, tries = 0, half;
    do {                                           // an unlucky measurement means running the circuit again
      y = measure(prob); found = periodFromMeasurement(y, Q, a, N); r = found.r; tries++;
      half = r ? modpow(a, r / 2, N) : 0;
    } while ((!r || r % 2 || half === N - 1 || gcd(half - 1, N) === 1) && tries < 40);
    const spacing = Q / (r || 1);
    drawSpectrum('spectrum', prob, 0, Q, y);
    const zoomTo = Math.min(Q, Math.ceil(spacing * 6));
    drawSpectrum('spectrum-zoom', prob, 0, zoomTo, y < zoomTo ? y : -1);
    if (tries >= 40 || !r) { line('this base fails', `a = ${a} is one of the unlucky ones (odd rhythm, or a half-way value of N − 1). Press the button again: a new base is chosen.`, 'verdict'); worker.terminate(); liveIdle(); endJob(); return; }
    shown.transform = 'y = ' + fmt(y); stage(5);
    line('measure', `y = ${fmt(y)}` + (tries > 1 ? `   (reading ${tries}; the earlier ones landed on a useless peak, as a real machine's would)` : '') + `\ny / Q = ${fmt(y)} / ${fmt(Q)} = ${(y / Q).toFixed(8)}  ≈  j / r for some whole j`);
    line('continued fraction', `the fractions closest to y/Q with a small denominator:  ${found.trail.join('  →  ')}\n` +
      (found.multiple > 1 ? `denominator ${r / found.multiple}; the fraction was in lowest terms, so try its multiples: × ${found.multiple} = ${r}` : `denominator ${r}`) +
      `\ntest: ${a}${sup(r)} mod ${N} = ${modpow(a, r, N)} ✓`);
    line('the rhythm', `r = ${r}   (the peaks are Q / r = ${fmt(spacing)} apart)`, 'eta');
    shown.rhythm = 'r = ' + r; stage(6);
    const p1 = gcd(half - 1, N), q1 = N / p1, phi = (p1 - 1) * (q1 - 1), e = [3, 5, 7, 11, 13, 17].find((x) => gcd(x, phi) === 1);
    line('half-way', `h = ${a}${sup(r / 2)} mod ${N} = ${half}.   h² ≡ 1, so N divides (h − 1)(h + 1) = ${half - 1} × ${half + 1}`);
    line('the factors', `p = gcd(${half - 1}, ${N}) = ${p1}     q = ${N} ÷ ${p1} = ${q1}     check: ${p1} × ${q1} = ${p1 * q1} = N ✓`, 'eta');
    shown.factors = `${p1} × ${q1}`; stage(7);
    const d = modinv(e, phi), message = 'pay the attacker';
    line('the private key', `φ = (p − 1)(q − 1) = ${p1 - 1} × ${q1 - 1} = ${phi}.   public exponent e = ${e}\nd = e⁻¹ mod φ = ${d},   because ${e} × ${d} = ${e * d} = ${Math.floor(e * d / phi)} × ${phi} + 1 ✓`, 'eta');
    shown.private = 'd = ' + d; stage(8);
    const h = await sha256mod(message, N), forged = modpow(h, d, N);
    line('forge a signature', `message “${message}”:  m = SHA-256(message) mod N = ${h}\nsignature s = m${sup('d').replace('d', 'ᵈ')} mod N = ${h}${sup(d)} mod ${N} = ${forged}`);
    line('the public key accepts it', `s${sup('e').replace('e', 'ᵉ')} mod N = ${forged}${sup(e)} mod ${N} = ${modpow(forged, e, N)} = m ✓   The owner never signed this.`, 'ok');
    shown.forged = String(forged); stage(9);
    worker.terminate(); liveIdle(); endJob();
  } catch (error) {
    line('stopped', error.message, 'verdict');
    worker.terminate(); liveIdle(); endJob(mine.abort ? 'Stopped. Nothing is running.' : undefined);
  }
}
function setKey(N) {
  act3.N = N;
  const ceiling = settings.memoryMB * 2 ** 20;
  document.querySelectorAll('[data-key]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.key) === N));
    b.classList.toggle('over', ramFor(qubitsFor(Number(b.dataset.key))) > ceiling);
  });
  const t = qubitsFor(N), need = ramFor(t);
  $('key-note').textContent = `${N} is a ${Math.ceil(Math.log2(N + 1))}-bit key. Simulating it takes ${t} qubits: ${fmt(2 ** t)} complex numbers, about ${bytes(need)} of memory. ` +
    (need > ceiling ? `That is over your ${bytes(ceiling)} ceiling, so it will not run.` : `That is within your ${bytes(ceiling)} ceiling.`);
}

// ───────────────────────────── the wall: memory doubles with every qubit ─────────────────────────────
function drawLadder() {
  const device = navigator.deviceMemory ? navigator.deviceMemory * 2 ** 30 : 0;
  const rows = [
    [16, 'the 143 example above'], [26, 'the largest example on this page (key 8051)'], [30, 'a good laptop, all of its memory'],
    [40, 'a large server'], [50, 'about the limit of the largest supercomputers'], [80, 'more than all data storage on Earth'],
    [266, 'one number for every atom in the visible universe'], [1200, 'the logical qubits estimated to break Bitcoin\'s curve (2026)'] ];
  const body = $('ladder'); body.textContent = '';
  let marked = false;
  rows.forEach(([n, what]) => {
    const size = n <= 60 ? bytes(2 ** n * 16) : `2^${n + 4} bytes`;
    const row = document.createElement('tr');
    if (device && !marked && 2 ** n * 16 > device) { row.className = 'limit'; marked = true; what += ` · past this device (it reports about ${navigator.deviceMemory} GB)`; }
    [n + ' qubits', size, what].forEach((text) => { const cell = document.createElement('td'); cell.textContent = text; row.appendChild(cell); });
    body.appendChild(row);
  });
}

// ───────────────────────────── Act 4: the same break on Bitcoin's curve ─────────────────────────────
const F = 163, ORDER = 139, G = [2, 34];        // y² = x³ + 7 over the field of 163 elements

function ecAdd(A, B) {
  if (!A) return B; if (!B) return A;
  if (A[0] === B[0] && (A[1] + B[1]) % F === 0) return null;
  const same = A[0] === B[0] && A[1] === B[1];
  const slope = same ? (3 * A[0] * A[0] % F) * modinv(2 * A[1], F) % F : (((B[1] - A[1]) % F + F) % F) * modinv(B[0] - A[0], F) % F;
  const x = ((slope * slope - A[0] - B[0]) % F + F) % F;
  return [x, ((slope * (A[0] - x) - A[1]) % F + F) % F];
}
function ecMul(k, A) { let R = null; while (k > 0) { if (k & 1) R = ecAdd(R, A); A = ecAdd(A, A); k >>= 1; } return R; }
const same = (A, B) => (!A && !B) || (A && B && A[0] === B[0] && A[1] === B[1]);

function runCurve() {
  const secret = randomInt(2, ORDER), pub = ecMul(secret, G), n = ORDER;
  // f(a, b) = a·G + b·Q for every pair, built from the two PUBLIC points only
  const aG = [null], bQ = [null];
  for (let i = 1; i < n; i++) { aG.push(ecAdd(aG[i - 1], G)); bQ.push(ecAdd(bQ[i - 1], pub)); }
  const seen = ecAdd(aG[randomInt(0, n)], bQ[randomInt(0, n)]), pairs = [];
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (same(ecAdd(aG[a], bQ[b]), seen)) pairs.push([a, b]);
  const cos = [], sin = [];
  for (let i = 0; i < n; i++) { cos.push(Math.cos(2 * Math.PI * i / n)); sin.push(Math.sin(2 * Math.PI * i / n)); }
  const prob = new Float32Array(n * n); let total = 0;
  for (let c = 0; c < n; c++) for (let d = 0; d < n; d++) {       // two-dimensional Fourier transform
    let re = 0, im = 0;
    for (const [a, b] of pairs) { const turn = (a * c + b * d) % n; re += cos[turn]; im += sin[turn]; }
    prob[c * n + d] = re * re + im * im; total += prob[c * n + d];
  }
  let u = Math.random() * total, pick = 0, c, d;
  do { for (pick = 0; pick < prob.length - 1; pick++) { u -= prob[pick]; if (u <= 0) break; } c = Math.floor(pick / n); d = pick % n; u = Math.random() * total; } while (c === 0);
  const k = d * modinv(c, n) % n;

  const { g, w, h } = canvas('lattice'), cell = Math.min(w, h) / n;
  g.fillStyle = css('--ink'); g.fillRect(0, 0, n * cell, n * cell);
  for (let cc = 0; cc < n; cc++) for (let dd = 0; dd < n; dd++) if (prob[cc * n + dd] > total / (n * n)) {
    g.fillStyle = css('--accent'); g.fillRect(cc * cell, (n - 1 - dd) * cell, Math.max(cell, 1.6), Math.max(cell, 1.6));
  }
  g.fillStyle = css('--hi'); g.beginPath(); g.arc(c * cell + cell / 2, (n - 1 - d) * cell + cell / 2, 5, 0, 2 * Math.PI); g.fill();
  const line = sheet('curve-work'), inverse = modinv(c, n);
  line('the curve', `y² = x³ + 7 (mod ${F}).  It has n = ${n} points that G = (${G}) can reach by hopping.`);
  line('the key', `public key Q = k·G = (${pub}).   k is the private key: the number of hops. The attacker sees only Q.`);
  line('the trick', `f(a, b) = a·G + b·Q = (a + b·k)·G.   It gives the same point whenever a + b·k is the same (mod ${n}), so equal answers lie on a line whose slope is set by k.`);
  line('look at the answer', `f reads (${seen || '∞'}).  ${pairs.length} pairs (a, b) survive, for example (${pairs[0]}), (${pairs[1]}), (${pairs[2]}), …`);
  line('the transform', `amplitude(c, d) = Σ e^(2πi·(a·c + b·d) / ${n}) over those pairs.\nIt is non-zero only where d ≡ c·k (mod ${n}): ${n} bright dots out of ${fmt(n * n)}`);
  line('measure', `one bright dot: (c, d) = (${c}, ${d})`, 'eta');
  line('the private key', `k = d × c⁻¹ mod ${n}.   c⁻¹ = ${inverse}, because ${c} × ${inverse} = ${c * inverse} = ${Math.floor(c * inverse / n)} × ${n} + 1\nk = ${d} × ${inverse} mod ${n} = ${k}`, 'eta');
  line('check', `${k} hops from G lands on (${ecMul(k, G)}) = Q ${same(ecMul(k, G), pub) ? '✓' : '✗'}   The attacker can now sign as the owner.`, 'ok');
}

// ───────────────────────────── read what you are running ─────────────────────────────
async function showHashes() {
  const body = $('hashes'), files = ['index.html', 'break.js', 'worker.js', 'ethkey.js', 'styled.css', 'ice.css', 'theme.js', 'LICENSE'];
  body.textContent = '';
  for (const name of files) {
    const row = document.createElement('tr'), cells = [document.createElement('td'), document.createElement('td'), document.createElement('td')];
    const link = document.createElement('a'); link.href = name; link.textContent = name; cells[0].appendChild(link);
    try {
      const data = await (await fetch(name, { cache: 'no-store' })).arrayBuffer();
      cells[1].textContent = fmt(data.byteLength) + ' bytes';
      cells[2].textContent = crypto.subtle
        ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).map((b) => b.toString(16).padStart(2, '0')).join('')
        : 'this browser cannot hash here';
    } catch (error) { cells[1].textContent = 'could not be read'; cells[2].textContent = ''; }
    cells.forEach((cell) => row.appendChild(cell)); body.appendChild(row);
  }
}

// ───────────────────────────── start ─────────────────────────────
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

  document.querySelectorAll('[data-rhythm]').forEach((b) => b.addEventListener('click', () => setRhythm(Number(b.dataset.rhythm))));
  $('rhythm-again').addEventListener('click', () => setRhythm(act1.N));
  $('race-run').addEventListener('click', runRace);
  document.querySelectorAll('[data-key]').forEach((b) => b.addEventListener('click', () => setKey(Number(b.dataset.key))));
  $('shor-run').addEventListener('click', runShor);
  $('curve-run').addEventListener('click', runCurve);
  $('hash-run').addEventListener('click', showHashes);
  $('stop').addEventListener('click', stopAll);
  $('ctl-threads').addEventListener('input', (e) => setSettings({ threads: Number(e.target.value) }));
  $('ctl-cpu').addEventListener('input', (e) => setSettings({ cpuShare: Number(e.target.value) }));
  $('ctl-mem').addEventListener('input', (e) => setSettings({ memoryMB: MEMORY_STEPS[Number(e.target.value)] }));
  $('ctl-gpu').addEventListener('input', (e) => setSettings({ gpu: GPU_MODES[Number(e.target.value)] }));
  $('ctl-gpushare').addEventListener('input', (e) => setSettings({ gpuShare: Number(e.target.value) }));
  $('ctl-reset').addEventListener('click', () => setSettings(DEFAULTS));
  $('log-clear').addEventListener('click', () => { try { localStorage.removeItem(LOG_KEY); } catch (e) { /* storage is off */ } showLog([]); });
  $('railCpu').textContent = `${CORES} thread${CORES > 1 ? 's' : ''} reported`;
  $('railMem').textContent = DEVICE_GB ? `about ${DEVICE_GB} GB reported` : 'not reported by this browser';
  $('railGpu').textContent = navigator.gpu ? 'WebGPU offered' : 'no WebGPU: processor only';
  // the menu bar: click opens, click elsewhere or Esc closes; its items press the page's own buttons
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
  document.querySelectorAll('[data-theme-set]').forEach((item) => item.addEventListener('click', () => { window.SGTheme.set(item.dataset.themeSet); showTheme(); drawRhythm(); drawStages(-1); }));
  showTheme();
  const tick = () => { $('gClock').textContent = new Date().toTimeString().slice(0, 5); };
  tick(); setInterval(tick, 20000);
  drawStages(-1);
  drawRhythm(); setKey(143); showSettings(); drawLadder(); drawRace([]); showLog();
  window.addEventListener('resize', drawRhythm);
});
