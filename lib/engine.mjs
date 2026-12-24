// SPDX-License-Identifier: GPL-3.0-or-later
// lib/engine.mjs: icebreaker's engine. It runs the four experiments on this machine and reports
// everything it does as events; it prints nothing and serves nothing. The command line
// (icebreaker.mjs) and the loopback server (server.js) are two faces on this one engine.
// Pure Node.js: node:worker_threads, node:events, node:os. No dependencies.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.
//
// Events
//   sheet   { exp }                          a new worked sheet starts for that experiment
//   step    { exp, id, label, text, kind }   one line of working: a label, the arithmetic, and a kind
//                                            ('' plain · 'eta' a key result · 'ok' a passed check · 'verdict' a stop)
//   update  { exp, id, text, kind }          a running step rewrote itself
//   stage   { done, values }                 the crack bar: stages before `done` are locked
//   figure  { exp, name, ... }               the numbers behind a picture
//   live    { threads, rate, tried, pass, memory, ceiling }   what the machine is doing now, measured
//   status  { text, running }
//   measured{ kind, ... }                    one finished measurement (a key cracked, a transform run)
import { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';
import { gcd, modpow, modinv, isPrime, period, euclid, periodFromMeasurement, checkModulus, sup, fmt, bytes, makeRandom,
  F, ORDER, G, ecAdd, ecMul, samePoint } from './maths.mjs';

export const CORES = Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
export const TOTAL_MEMORY = os.totalmem();
// the memory ceiling never offers more than half of what the machine has
export const MEMORY_STEPS = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096].filter((mb) => mb * 2 ** 20 <= TOTAL_MEMORY / 2);
export const DEFAULTS = {
  threads: Math.max(1, CORES - 1),                       // leave one thread for the rest of the machine
  share: 80,                                             // percent of the time each thread may work
  memoryMB: MEMORY_STEPS.includes(256) ? 256 : MEMORY_STEPS[MEMORY_STEPS.length - 1] || 16,
};
export const STAGES = [['key', 'N'], ['base', 'a'], ['register', 'qubits'], ['compute', 'aˣ mod N'], ['transform', 'peaks'], ['rhythm', 'r'], ['factors', 'p × q'], ['private', 'd'], ['forged', 'signature']];
export const SHOR_KEYS = [15, 35, 143, 899, 2021, 3599, 8051];
export const RHYTHM_KEYS = [15, 21, 35, 77];

export const qubitsFor = (N) => 2 * Math.ceil(Math.log2(N + 1));       // a register of at least N² values
// Memory one run takes, in bytes, counted from the arrays the code allocates: the table of a^x (4 per
// value), the register (1), the transform's two halves (16), its sine and cosine tables (8), the result (4).
export const ramFor = (t) => 33 * 2 ** t;

/** Every value is checked; anything out of range becomes the default. */
export function checkedSettings(raw = {}) {
  const whole = (x, lo, hi, fallback) => (Number.isInteger(x) && x >= lo && x <= hi ? x : fallback);
  return {
    threads: whole(raw.threads, 1, CORES, DEFAULTS.threads),
    share: whole(raw.share, 10, 100, DEFAULTS.share),
    memoryMB: whole(raw.memoryMB, 16, Math.floor(TOTAL_MEMORY / 2 / 2 ** 20), DEFAULTS.memoryMB),
  };
}

const WORKER = new URL('./worker.mjs', import.meta.url);
const STOPPED = 'stopped by you';

export class Icebreaker extends EventEmitter {
  constructor(settings = {}, seed) {
    super();
    this.settings = checkedSettings(settings);
    this.random = makeRandom(seed);
    this.job = null;                           // one job at a time
    this.tried = 0;
  }
  get running() { return !!this.job; }
  setSettings(patch) {
    const given = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));   // a missing value changes nothing
    this.settings = checkedSettings({ ...this.settings, ...given }); this.emit('settings', this.settings); return this.settings; }
  randomInt(lo, hi) { return lo + Math.floor(this.random() * (hi - lo)); }

  /** Stop ends the job at once: its workers are terminated and every pending answer is rejected. */
  stop() {
    if (!this.job) return false;
    this.job.abort = true;
    for (const worker of this.job.workers) worker.terminate();
    for (const reject of this.job.cancel) reject(new Error(STOPPED));
    return true;
  }

  // ── plumbing ────────────────────────────────────────────────────────────────────────────────
  #start(text) {
    if (this.job) throw new Error('another experiment is running: stop it first');
    this.job = { abort: false, workers: [], cancel: [] };
    this.emit('status', { text, running: true });
    return this.job;
  }
  #end(text = 'Idle. Nothing is running.') {
    if (this.job) for (const worker of this.job.workers) worker.terminate();
    this.job = null;
    this.emit('live', { threads: [], rate: 0, tried: this.tried, pass: null, memory: 0, ceiling: this.settings.memoryMB * 2 ** 20 });
    this.emit('status', { text, running: false });
  }
  #worker(job) { const worker = new Worker(WORKER); job.workers.push(worker); return worker; }
  #ask(worker, message, job, onProgress) {       // one question, one answer; Stop rejects it
    return new Promise((resolve, reject) => {
      if (job.abort) { reject(new Error(STOPPED)); return; }
      job.cancel.push(reject);
      const hear = (data) => { if (data.progress) { if (onProgress) onProgress(data); } else { worker.off('message', hear); worker.off('error', reject); resolve(data); } };
      worker.on('message', hear);
      worker.on('error', reject);
      worker.postMessage(message);
    });
  }
  /** A worked sheet for one experiment: line(label, text, kind) adds a step and returns a function that rewrites it. */
  #sheet(exp) {
    let id = 0;
    this.emit('sheet', { exp });
    return (label, text, kind = '') => {
      const mine = id++;
      this.emit('step', { exp, id: mine, label, text, kind });
      return (next, nextKind = kind) => this.emit('update', { exp, id: mine, text: next, kind: nextKind });
    };
  }

  // ── 1 · the lock is a rhythm ─────────────────────────────────────────────────────────────────
  rhythm(N = 15, a) {
    const problem = checkModulus(N);
    if (problem) throw new Error(problem);
    if (!a) do { a = this.randomInt(2, N - 1); } while (gcd(a, N) !== 1 || period(a, N) < 2);
    if (gcd(a, N) !== 1) throw new Error(`the base ${a} shares a factor with ${N}`);
    const r = period(a, N), count = Math.min(48, Math.max(4 * r, 16)), values = [];
    for (let x = 0, v = 1; x < count; x++) { values.push(v); v = (v * a) % N; }
    this.emit('figure', { exp: 'rhythm', name: 'rhythm', N, a, r, values });
    const line = this.#sheet('rhythm'), e = euclid(N, a);
    line('the key', `N = ${N}. Its two prime factors are the secret.`);
    line('pick a base', `a = ${a}.  It must share no factor with N:  ${e.text}  →  gcd = ${e.gcd} ✓`);
    line('the rule', `x  ↦  aˣ mod N: multiply by ${a}, keep the remainder after dividing by ${N}`);
    line('the sequence', values.slice(0, Math.min(2 * r + 1, 19)).join(', ') + ', …');
    line('the rhythm', `r = ${r}: the smallest r with ${a}${sup(r)} mod ${N} = 1`, 'eta');
    if (r % 2) { line('this base fails', 'r is odd, so a^(r/2) is not a whole power. An attacker simply picks another base.', 'verdict'); return { N, a, r, ok: false }; }
    const half = modpow(a, r / 2, N);
    line('half-way', `h = ${a}${sup(r / 2)} mod ${N} = ${half}`);
    if (half === N - 1) { line('this base fails', 'h = N − 1, so h + 1 is N itself and tells nothing. An attacker simply picks another base.', 'verdict'); return { N, a, r, ok: false }; }
    line('why it works', `h² = ${a}${sup(r)} ≡ 1 (mod ${N}), so (h − 1)(h + 1) = ${half - 1} × ${half + 1} = ${(half - 1) * (half + 1)} = ${(half - 1) * (half + 1) / N} × ${N}.  N divides the product but neither part, so each part holds one prime.`);
    const p = gcd(half - 1, N), q = gcd(half + 1, N);
    line('the factors', `gcd(${half - 1}, ${N}) = ${p}    gcd(${half + 1}, ${N}) = ${q}`, 'eta');
    line('check', `${p} × ${q} = ${p * q} = N ${p * q === N ? '✓' : '(one factor is itself a product: split it the same way)'}   The lock is open.`, 'ok');
    return { N, a, r, p, q, ok: true };
  }

  // ── 2 · the slow way: try everything ─────────────────────────────────────────────────────────
  #randomPrime(bits) { for (;;) { const n = this.randomInt(2 ** (bits - 1), 2 ** bits) | 1; if (isPrime(n)) return n; } }

  // Try every odd divisor up to √N, split across the threads allowed. Each thread works in short slices
  // and rests after every slice, so it is busy for the share of the time set. A changed setting acts on the next slice.
  async #sweep(N, job) {
    const threads = this.settings.threads, top = Math.floor(Math.sqrt(N)) + 1, chunk = Math.ceil((top - 3) / threads);
    const workers = Array.from({ length: threads }, () => this.#worker(job));
    const state = workers.map(() => ({ from: 0, to: 0, steps: 0, rate: 0, worked: 0, hit: 0, on: true })), ranges = [];
    // wake every thread first, so starting them is not counted as work on the key
    await Promise.all(workers.map((worker) => this.#ask(worker, { job: 'divide', N, from: 3, to: 3 }, job)));
    const started = performance.now();
    let lastLive = 0;
    const live = (force) => {
      const now = performance.now();
      if (!force && now - lastLive < 80) return;           // at most about 12 reports a second
      lastLive = now;
      this.emit('live', { threads: state.map((t) => ({ ...t })), rate: state.reduce((sum, t) => sum + (t.on ? t.rate : 0), 0),
        tried: this.tried + state.reduce((sum, t) => sum + t.steps, 0), pass: null, memory: 0, ceiling: this.settings.memoryMB * 2 ** 20 });
    };
    const parts = await Promise.all(workers.map(async (worker, i) => {
      let from = 3 + i * chunk, span = 400000, found = 0, steps = 0, busy = 0;
      const to = Math.min(from + chunk, top);
      ranges.push([from, to]);
      while (from < to) {
        const end = Math.min(from + span, to), sliceStart = performance.now();
        const part = await this.#ask(worker, { job: 'divide', N, from, to: end }, job);
        const ms = performance.now() - sliceStart;
        found = Math.max(found, part.found); steps += part.steps; busy += ms;
        if (ms < 30) span *= 2; else if (ms > 90) span = Math.max(100000, span / 2);   // slices of about 30 to 90 ms
        const share = this.settings.share, pause = share < 100 ? ms * (100 - share) / share : 0;
        Object.assign(state[i], { from, to: end, steps, rate: steps / (busy / 1000), worked: ms / (ms + pause), hit: found });
        from = end; live(false);
        if (pause) await sleep(pause);
        if (job.abort) throw new Error(STOPPED);
      }
      state[i].on = false; live(true);
      return { found, steps, busy };
    }));
    const ms = performance.now() - started;
    for (const worker of workers) worker.terminate();
    job.workers = [];
    const steps = parts.reduce((sum, part) => sum + part.steps, 0), busy = Math.max(...parts.map((part) => part.busy), 0.1);
    this.tried += steps;
    return { ms, steps, threads, ranges, factor: Math.max(...parts.map((part) => part.found)), rate: steps / (busy / 1000) };
  }

  async slow({ fromBits = 36, toBits = 52 } = {}) {
    const job = this.#start('Experiment 2 is running…');
    const rows = [];
    this.tried = 0;
    let line = this.#sheet('slow');
    try {
      const count = (toBits - fromBits) / 2 + 1;
      for (let bits = fromBits; bits <= toBits; bits += 2) {
        const p = this.#randomPrime(bits / 2), q = this.#randomPrime(bits / 2), N = p * q, root = Math.floor(Math.sqrt(N));
        const { threads, share } = this.settings;
        this.emit('status', { text: `Experiment 2: ${bits}-bit key on ${threads} thread${threads > 1 ? 's' : ''}, each working ${share}% of the time`, running: true });
        line = this.#sheet('slow');
        line(`key ${rows.length + 1} of ${count}`, `N = ${N}   (${bits} bits). The attacker sees only N.`);
        line('the plan', `if N = p × q then the smaller prime is at most √N = ${fmt(root)}. Test every odd d from 3 to ${fmt(root)}: is N mod d = 0?`);
        line('the cost', `at most (√N − 1) ÷ 2 = ${fmt((root - 1) / 2)} divisions`);
        const working = line('working', `${threads} thread${threads > 1 ? 's' : ''} sharing the range`, 'eta');
        const result = await this.#sweep(N, job);
        rows.push({ bits, ms: result.ms });
        this.emit('figure', { exp: 'slow', name: 'race', rows: rows.slice() });
        this.emit('measured', { kind: 'divide', bits, threads: result.threads, share, ms: Math.round(result.ms), rate: Math.round(result.rate) });
        working(result.ranges.map(([from, to], i) => `thread ${i + 1}: ${fmt(from)} … ${fmt(to)}`).join('\n'), '');
        line('the hit', `N mod ${result.factor} = 0   →   p = ${result.factor}`, 'eta');
        line('the other prime', `q = N ÷ p = ${N} ÷ ${result.factor} = ${N / result.factor}`);
        line('check', `${result.factor} × ${N / result.factor} = ${result.factor * (N / result.factor)} = N ✓`, 'ok');
        line('measured', `${fmt(result.steps)} divisions in ${result.ms.toFixed(1)} ms on ${result.threads} thread${result.threads > 1 ? 's' : ''} at ${share}%  =  ${fmt(result.rate)} a second while working`);
        if (result.factor !== Math.min(p, q) && result.factor !== Math.max(p, q)) throw new Error('self-check failed: the divisor found is not a prime of the key');
      }
      const last = rows[rows.length - 1], first = rows[0];
      // each 2 extra bits doubles the divisions, so a 2048-bit key takes 2^((2048 − bits)/2) times the last key's time
      const doublings = (2048 - last.bits) / 2, log10years = Math.log10(last.ms / 1000) + doublings * Math.log10(2) - Math.log10(3.156e7);
      line('the growth', `2 more bits  →  √N doubles  →  twice the divisions.  ${first.bits} bits took ${first.ms.toFixed(1)} ms; ${last.bits} bits took ${last.ms.toFixed(1)} ms (2${sup((last.bits - first.bits) / 2)} = ${fmt(2 ** ((last.bits - first.bits) / 2))} times the divisions)`);
      line('a real key', `2048 bits needs 2${sup(doublings)} times the ${last.bits}-bit work:  ${(last.ms / 1000).toFixed(2)} s × 2${sup(doublings)} ≈ 10${sup(Math.round(log10years))} years.  The universe is about 10¹⁰ years old.`, 'verdict');
      this.#end();
      return { rows, log10years };
    } catch (error) {
      line('stopped', error.message, 'verdict');
      this.#end(job.abort ? 'Stopped. Nothing is running.' : undefined);
      if (!job.abort) throw error;
      return { rows, stopped: true };
    }
  }

  // ── 3 · the crack: the quantum way, simulated ────────────────────────────────────────────────
  async shor(N = 143, failed = []) {
    const problem = checkModulus(N);
    if (problem) throw new Error(problem);
    const t = qubitsFor(N), Q = 2 ** t, ceiling = this.settings.memoryMB * 2 ** 20, memory = ramFor(t);
    if (memory > ceiling) {
      this.emit('stage', { done: -1, values: {} });
      this.#sheet('shor')('not run', `this key needs about ${bytes(memory)} and the memory ceiling is ${bytes(ceiling)}. Raise the ceiling or pick a smaller key.`, 'verdict');
      return { N, refused: true, need: memory, ceiling };
    }
    const job = this.#start(`Experiment 3: ${t} qubits, about ${bytes(memory)} of memory`);
    const line = this.#sheet('shor'), values = { key: N }, stage = (done) => this.emit('stage', { done, values: { ...values } });
    const live = (pass) => this.emit('live', { threads: [], rate: 0, tried: this.tried, pass: pass === null ? null : { pass, of: t }, memory, ceiling });
    const worker = this.#worker(job);
    try {
      let a; do { a = this.randomInt(2, N - 1); } while (gcd(a, N) !== 1);
      const e0 = euclid(N, a);
      stage(1); live(0);
      line('the key', `N = ${N}. Nothing else is given to the attacker.`);
      if (failed.length) line('earlier tries', `base${failed.length > 1 ? 's' : ''} a = ${failed.join(', ')} gave a rhythm that cannot be used (odd, or a half-way value of N − 1). The attacker picks another base and runs again, so this run does too.`);
      line('pick a base', `a = ${a}.  ${e0.text}  →  gcd(a, N) = 1 ✓`);
      values.base = a; stage(2);
      line('the register', `t = 2 × ⌈log₂ N⌉ = ${t} qubits, so Q = 2${sup(t)} = ${fmt(Q)} ≥ N² = ${fmt(N * N)}.  One register holds every x from 0 to ${fmt(Q - 1)} at once:\n|ψ⟩ = 1/√Q · Σₓ |x⟩`);
      values.register = t + ' qubits'; stage(3);
      const prep = await this.#ask(worker, { job: 'prepare', a, N, t, pick: this.random() }, job);
      const spacing0 = prep.second - prep.first;
      line('compute beside it', `|ψ⟩ = 1/√Q · Σₓ |x⟩ |${a}ˣ mod ${N}⟩\nx = 0, 1, 2, …  →  ${prep.sample.slice(0, 14).join(', ')}, …\n(a quantum computer does this in one pass; this simulator wrote all ${fmt(Q)} values into ${bytes(prep.tableBytes)} of RAM)`);
      line('look at the answer', `the second register reads ${prep.seen}. Only the x that give ${prep.seen} survive:\nx = ${fmt(prep.first)}, ${fmt(prep.first + spacing0)}, ${fmt(prep.first + 2 * spacing0)}, …   (${fmt(prep.teeth)} of them, evenly spaced)\nThe spacing is the rhythm, but one reading shows only one x, never the spacing.`);
      values.compute = 'reads ' + prep.seen; stage(4);
      this.emit('figure', { exp: 'shor', name: 'comb', first: prep.first, spacing: spacing0, shown: Math.min(Q, Math.max(8 * spacing0, 64)), Q });

      const head = `quantum Fourier transform:  amplitude(y) = 1/√(Q·M) · Σₖ e^(2πi·(x₀ + k·r)·y / Q),  M = ${fmt(prep.teeth)}\nThe waves add up only where y is near a multiple of Q/r, and cancel everywhere else.\n`;
      const passes = line('the transform', head + 'working…', 'eta');
      const fft = await this.#ask(worker, { job: 'fft', t, share: this.settings.share }, job, (m) => {
        passes(head + `pass ${m.pass} of ${t}   (one pass per qubit, ${fmt(Q / 2)} butterflies each)`); live(m.pass);
      });
      const prob = fft.prob;
      passes(head + `${t} passes, ${fmt(Q / 2)} butterflies each = ${fmt(t * Q / 2)} operations`, '');
      line('where it ran', `processor: ${fft.ms.toFixed(0)} ms at ${this.settings.share}%, ${bytes(fft.bytes)} of RAM, on one worker thread\ngraphics card: not used. Node.js has no WebGPU; the browser page runs this step on the card as well.`);
      this.emit('measured', { kind: 'fft', t, cpuMs: Math.round(fft.ms), share: this.settings.share });

      const measure = () => { let u = this.random(), y = 0; for (; y < Q - 1; y++) { u -= prob[y]; if (u <= 0) break; } return y; };
      let y, found, r, tries = 0, half;
      do {                                         // an unlucky reading means running the circuit again
        y = measure(); found = periodFromMeasurement(y, Q, a, N); r = found.r; tries++;
        half = r ? modpow(a, r / 2, N) : 0;
      } while ((!r || r % 2 || half === N - 1 || gcd(half - 1, N) === 1) && tries < 40);
      const spacing = Q / (r || 1), zoomTo = Math.min(Q, Math.ceil(spacing * 6));
      const columns = (from, to, width = 640) => {   // each column of the picture carries its tallest value
        const out = new Array(Math.min(width, to - from)).fill(0);
        for (let i = from; i < to; i++) { const c = Math.min(out.length - 1, Math.floor(((i - from) / (to - from)) * out.length)); if (prob[i] > out[c]) out[c] = prob[i]; }
        return out.map((v) => +v.toPrecision(4));
      };
      this.emit('figure', { exp: 'shor', name: 'spectrum', columns: columns(0, Q), from: 0, to: Q, mark: y });
      this.emit('figure', { exp: 'shor', name: 'zoom', columns: columns(0, zoomTo), from: 0, to: zoomTo, mark: y < zoomTo ? y : -1 });
      if (tries >= 40 || !r) {
        this.#end();
        if (failed.length < 5) return this.shor(N, [...failed, a]);          // an attacker picks another base; so does this
        this.#sheet('shor')('six bases failed', `a = ${[...failed, a].join(', ')} all gave an unusable rhythm. That is rare; run it again.`, 'verdict');
        return { N, a, ok: false };
      }
      values.transform = 'y = ' + fmt(y); stage(5);
      line('measure', `y = ${fmt(y)}` + (tries > 1 ? `   (reading ${tries}; the earlier ones landed on a useless peak, as a real machine's would)` : '') + `\ny / Q = ${fmt(y)} / ${fmt(Q)} = ${(y / Q).toFixed(8)}  ≈  j / r for some whole j`);
      line('continued fraction', `the fractions closest to y/Q with a small denominator:  ${found.trail.join('  →  ')}\n` +
        (found.multiple > 1 ? `denominator ${r / found.multiple}; the fraction was in lowest terms, so try its multiples: × ${found.multiple} = ${r}` : `denominator ${r}`) +
        `\ntest: ${a}${sup(r)} mod ${N} = ${modpow(a, r, N)} ✓`);
      line('the rhythm', `r = ${r}   (the peaks are Q / r = ${fmt(spacing)} apart)`, 'eta');
      values.rhythm = 'r = ' + r; stage(6);
      const p = gcd(half - 1, N), q = N / p, phi = (p - 1) * (q - 1), e = [3, 5, 7, 11, 13, 17].find((x) => gcd(x, phi) === 1);
      line('half-way', `h = ${a}${sup(r / 2)} mod ${N} = ${half}.   h² ≡ 1, so N divides (h − 1)(h + 1) = ${half - 1} × ${half + 1}`);
      line('the factors', `p = gcd(${half - 1}, ${N}) = ${p}     q = ${N} ÷ ${p} = ${q}     check: ${p} × ${q} = ${p * q} = N ✓`, 'eta');
      values.factors = `${p} × ${q}`; stage(7);
      const d = modinv(e, phi), message = 'pay the attacker';
      line('the private key', `φ = (p − 1)(q − 1) = ${p - 1} × ${q - 1} = ${phi}.   public exponent e = ${e}\nd = e⁻¹ mod φ = ${d},   because ${e} × ${d} = ${e * d} = ${Math.floor(e * d / phi)} × ${phi} + 1 ✓`, 'eta');
      values.private = 'd = ' + d; stage(8);
      const { createHash } = await import('node:crypto');
      const m = createHash('sha256').update(message).digest().reduce((acc, b) => (acc * 256 + b) % N, 0), forged = modpow(m, d, N);
      const accepted = modpow(forged, e, N) === m;
      line('forge a signature', `message “${message}”:  m = SHA-256(message) mod N = ${m}\nsignature s = mᵈ mod N = ${m}${sup(d)} mod ${N} = ${forged}`);
      line('the public key accepts it', `sᵉ mod N = ${forged}${sup(e)} mod ${N} = ${modpow(forged, e, N)} = m ${accepted ? '✓' : '✗'}   The owner never signed this.`, 'ok');
      values.forged = String(forged); stage(9);
      this.#end();
      return { N, a, y, r, p, q, d, e, forged, ok: accepted && p * q === N && p > 1 && q > 1, tries, ms: fft.ms };
    } catch (error) {
      line('stopped', error.message, 'verdict');
      this.#end(job.abort ? 'Stopped. Nothing is running.' : undefined);
      if (!job.abort) throw error;
      return { N, stopped: true };
    }
  }

  // ── 4 · the same break on Bitcoin's kind of key ──────────────────────────────────────────────
  curve() {
    const n = ORDER, secret = this.randomInt(2, n), pub = ecMul(secret, G);
    // f(a, b) = a·G + b·Q for every pair, built from the two PUBLIC points only
    const aG = [null], bQ = [null];
    for (let i = 1; i < n; i++) { aG.push(ecAdd(aG[i - 1], G)); bQ.push(ecAdd(bQ[i - 1], pub)); }
    const seen = ecAdd(aG[this.randomInt(0, n)], bQ[this.randomInt(0, n)]), pairs = [];
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (samePoint(ecAdd(aG[a], bQ[b]), seen)) pairs.push([a, b]);
    const cos = [], sin = [];
    for (let i = 0; i < n; i++) { cos.push(Math.cos(2 * Math.PI * i / n)); sin.push(Math.sin(2 * Math.PI * i / n)); }
    const prob = new Float64Array(n * n); let total = 0;
    for (let c = 0; c < n; c++) for (let d = 0; d < n; d++) {        // two-dimensional Fourier transform
      let re = 0, im = 0;
      for (const [a, b] of pairs) { const turn = (a * c + b * d) % n; re += cos[turn]; im += sin[turn]; }
      prob[c * n + d] = re * re + im * im; total += prob[c * n + d];
    }
    let c, d;
    do { let u = this.random() * total, pick = 0; for (; pick < prob.length - 1; pick++) { u -= prob[pick]; if (u <= 0) break; } c = Math.floor(pick / n); d = pick % n; } while (c === 0);
    const inverse = modinv(c, n), k = d * inverse % n, dots = [];
    for (let i = 0; i < prob.length; i++) if (prob[i] > total / (n * n)) dots.push([Math.floor(i / n), i % n]);
    this.emit('figure', { exp: 'curve', name: 'lattice', n, dots, mark: [c, d] });
    const line = this.#sheet('curve'), landed = ecMul(k, G);
    line('the curve', `y² = x³ + 7 (mod ${F}).  It has n = ${n} points that G = (${G}) can reach by hopping.`);
    line('the key', `public key Q = k·G = (${pub}).   k is the private key: the number of hops. The attacker sees only Q.`);
    line('the trick', `f(a, b) = a·G + b·Q = (a + b·k)·G.   It gives the same point whenever a + b·k is the same (mod ${n}), so equal answers lie on a line whose slope is set by k.`);
    line('look at the answer', `f reads (${seen || '∞'}).  ${pairs.length} pairs (a, b) survive, for example (${pairs[0]}), (${pairs[1]}), (${pairs[2]}), …`);
    line('the transform', `amplitude(c, d) = Σ e^(2πi·(a·c + b·d) / ${n}) over those pairs.\nIt is non-zero only where d ≡ c·k (mod ${n}): ${dots.length} bright dots out of ${fmt(n * n)}`);
    line('measure', `one bright dot: (c, d) = (${c}, ${d})`, 'eta');
    line('the private key', `k = d × c⁻¹ mod ${n}.   c⁻¹ = ${inverse}, because ${c} × ${inverse} = ${c * inverse} = ${Math.floor(c * inverse / n)} × ${n} + 1\nk = ${d} × ${inverse} mod ${n} = ${k}`, 'eta');
    line('check', `${k} hops from G lands on (${landed}) = Q ${samePoint(landed, pub) ? '✓' : '✗'}   The attacker can now sign as the owner.`, 'ok');
    return { k, pub, ok: k === secret && samePoint(landed, pub) };
  }

  /** The wall: memory to write down a register of n qubits, 16 bytes per amplitude. */
  static ladder() {
    const rows = [[16, 'the 143 example'], [26, 'the largest example here (key 8051)'], [30, 'a good laptop, all of its memory'], [40, 'a large server'],
      [50, 'about the limit of the largest supercomputers'], [80, 'more than all data storage on Earth'], [266, 'one number for every atom in the visible universe'],
      [1200, 'the logical qubits estimated to break Bitcoin\'s curve (2026)']];
    let marked = false;
    return rows.map(([n, what]) => {
      const past = !marked && n <= 60 && 2 ** n * 16 > TOTAL_MEMORY;
      if (past) marked = true;
      return { qubits: n, memory: n <= 60 ? bytes(2 ** n * 16) : `2^${n + 4} bytes`, what: what + (past ? `  ← past this machine (${bytes(TOTAL_MEMORY)})` : '') };
    });
  }
}
