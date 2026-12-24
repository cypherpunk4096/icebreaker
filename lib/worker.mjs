// SPDX-License-Identifier: GPL-3.0-or-later
// lib/worker.mjs: the heavy work, on a worker thread (node:worker_threads). No dependencies.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.
import { parentPort } from 'node:worker_threads';
import { setTimeout as rest } from 'node:timers/promises';

let mask = null;        // the register left after the measurement: 1 where x survives, else 0
let teeth = 0;          // how many x survive

parentPort.on('message', async (m) => {
  if (m.job === 'divide')  parentPort.postMessage(divide(m.N, m.from, m.to));
  if (m.job === 'prepare') parentPort.postMessage(prepare(m.a, m.N, m.t, m.pick));
  if (m.job === 'fft')     { const out = await transform(m.t, m.share || 100); parentPort.postMessage(out, [out.prob.buffer]); }
});

// ---- the slow way: try every odd divisor in [from, to) ---------------------------------------
function divide(N, from, to) {
  let found = 0, steps = 0;
  for (let d = from | 1; d < to; d += 2) {
    steps++;
    if (N % d === 0) found = d;      // keeps going: the sweep must finish to be sure
  }
  return { found, steps };
}

// ---- the quantum way, simulated ----------------------------------------------------------------
// Steps 1 and 2 of Shor's circuit. A quantum computer holds all Q = 2^t values of x at once and
// computes a^x mod N beside them. A simulator has to write the whole table down: Q numbers in RAM.
function prepare(a, N, t, pick) {
  const Q = 2 ** t;
  const table = new Uint32Array(Q);                 // a^x mod N for every x
  let v = 1;
  for (let x = 0; x < Q; x++) { table[x] = v; v = (v * a) % N; }
  const seen = table[Math.floor(pick * Q)];         // "measure" the second register
  mask = new Uint8Array(Q); teeth = 0;
  let first = -1, second = -1;
  for (let x = 0; x < Q; x++) {
    if (table[x] === seen) {
      mask[x] = 1; teeth++;
      if (first < 0) first = x; else if (second < 0) second = x;
    }
  }
  return { Q, seen, teeth, first, second, sample: Array.from(table.subarray(0, 48)), tableBytes: table.byteLength + mask.byteLength };
}

// Step 3: the quantum Fourier transform of that register, done as an ordinary FFT over Q complex
// numbers. Returns the probability of measuring each y. After every pass the thread rests, so it is
// busy for `share` percent of the time.
async function transform(t, share) {
  const started = performance.now();
  const Q = 2 ** t;
  const re = new Float64Array(Q), im = new Float64Array(Q);
  for (let x = 0, rev = 0; x < Q; x++) {            // load the register in bit-reversed order
    re[rev] = mask[x];
    let bit = Q >> 1;
    while (rev & bit) { rev ^= bit; bit >>= 1; }
    rev |= bit;
  }
  const cos = new Float64Array(Q / 2), sin = new Float64Array(Q / 2);
  for (let k = 0; k < Q / 2; k++) { cos[k] = Math.cos(2 * Math.PI * k / Q); sin[k] = Math.sin(2 * Math.PI * k / Q); }
  for (let half = 1, pass = 1; half < Q; half *= 2, pass++) {      // one pass per qubit
    const passStart = performance.now();
    const stride = Q / (2 * half);
    for (let start = 0; start < Q; start += 2 * half) {
      for (let j = 0; j < half; j++) {
        const wr = cos[j * stride], wi = sin[j * stride];
        const lo = start + j, hi = lo + half;
        const br = wr * re[hi] - wi * im[hi], bi = wr * im[hi] + wi * re[hi];
        re[hi] = re[lo] - br; im[hi] = im[lo] - bi;
        re[lo] += br;         im[lo] += bi;
      }
    }
    const worked = performance.now() - passStart;
    parentPort.postMessage({ progress: true, pass, ms: worked });
    if (share < 100 && worked > 4) await rest(worked * (100 - share) / share);
  }
  const prob = new Float32Array(Q), scale = 1 / (Q * teeth);
  for (let y = 0; y < Q; y++) prob[y] = (re[y] * re[y] + im[y] * im[y]) * scale;
  return { prob, ms: performance.now() - started, bytes: re.byteLength + im.byteLength + cos.byteLength + sin.byteLength + prob.byteLength };
}
