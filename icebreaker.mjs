#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// icebreaker.mjs: icebreaker on the command line. Pure Node.js, no dependencies.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors.
// Free software under the GNU General Public License, version 3 or later. No warranty. See LICENSE.
//
//   node icebreaker.mjs                    all four experiments, with the working printed
//   node icebreaker.mjs shor 2021          the quantum way on one key
//   node icebreaker.mjs slow --threads 2 --share 50
//   node icebreaker.mjs rhythm 77 · curve · wall · selftest
//   node icebreaker.mjs serve              the same engine behind the icebreaker interface, on this machine only
//   node icebreaker.mjs --help
import { parseArgs } from 'node:util';
import { Icebreaker, CORES, TOTAL_MEMORY, DEFAULTS, MEMORY_STEPS, SHOR_KEYS, qubitsFor, ramFor } from './lib/engine.mjs';
import { bytes, fmt } from './lib/maths.mjs';

const HELP = `icebreaker: how the keys break, run on your own machine (pure Node.js, no dependencies)

usage: node icebreaker.mjs [experiment] [N] [limits]

experiments
  all        the four below, in order (the default)
  rhythm N   1 · the lock is a rhythm: a^x mod N repeats, and the repeat gives the primes   (N: 15 21 35 77 …)
  slow       2 · the slow way: nine keys of 36 to 52 bits by trial division on your threads
  shor N     3 · the crack: Shor's algorithm, simulated in your memory                      (N: ${SHOR_KEYS.join(' ')} …)
  curve      4 · the same break on a toy curve of Bitcoin's form
  wall       why this stops at toy keys: memory doubles with every qubit
  selftest   run everything on several keys and check every answer
  serve      the icebreaker interface at http://127.0.0.1:4096/ with this engine behind it

limits (yours to set; this machine has ${CORES} threads and ${bytes(TOTAL_MEMORY)} of memory)
  --threads n    processor threads for the slow way          default ${DEFAULTS.threads}
  --share p      percent of the time each thread may work    default ${DEFAULTS.share}
  --memory mb    most memory one run may take                default ${DEFAULTS.memoryMB}, at most ${MEMORY_STEPS[MEMORY_STEPS.length - 1]}
  --bits a-b     key sizes for the slow way                  default 36-52
  --seed n       repeat a run exactly
  --quiet        results only, without the working
  --port n       port for serve                              default 4096

Ctrl-C stops a run at once. Nothing is sent anywhere. The keys are toys: no real key can be broken here.`;

let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: {
    threads: { type: 'string' }, share: { type: 'string' }, memory: { type: 'string' }, bits: { type: 'string' }, seed: { type: 'string' },
    port: { type: 'string' }, quiet: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
} catch (error) { console.error(`icebreaker: ${error.message}\n\n${HELP}`); process.exit(2); }
const { values: flag, positionals } = parsed;
if (flag.help) { console.log(HELP); process.exit(0); }
const [command = 'all', keyText] = positionals;
const whole = (text, name) => { if (text === undefined) return undefined; const n = Number(text); if (!Number.isInteger(n)) { console.error(`icebreaker: --${name} must be a whole number`); process.exit(2); } return n; };
const key = whole(keyText, 'N');

if (command === 'serve') {
  const { serve } = await import('./server.js');
  serve({ port: whole(flag.port, 'port') ?? 4096, settings: { threads: whole(flag.threads, 'threads'), share: whole(flag.share, 'share'), memoryMB: whole(flag.memory, 'memory') }, seed: whole(flag.seed, 'seed') });
} else {
  const ice = new Icebreaker({ threads: whole(flag.threads, 'threads'), share: whole(flag.share, 'share'), memoryMB: whole(flag.memory, 'memory') }, whole(flag.seed, 'seed'));
  process.exitCode = await run(ice, command, key);
}

// ── printing: the engine's events as a numbered sheet, and one live line on a terminal ──
function attach(ice, quiet) {
  const tty = process.stdout.isTTY, pending = new Map();
  let liveShown = false, numbers = new Map();
  const clearLive = () => { if (liveShown) { process.stdout.write('\r\x1b[K'); liveShown = false; } };
  const print = (exp, id, label, text) => {
    clearLive();
    const n = (numbers.get(exp) ?? 0) + 1; numbers.set(exp, n);
    console.log(`${String(n).padStart(3)}  ${label.toUpperCase()}`);
    for (const row of text.split('\n')) console.log(`     ${row}`);
  };
  // a step that will rewrite itself (kind 'eta' with "working") is held until it settles
  const flush = (exp) => { for (const [k, step] of pending) if (k.startsWith(exp + ':')) { print(exp, step.id, step.label, step.text); pending.delete(k); } };
  ice.on('sheet', ({ exp }) => { flush(exp); numbers.set(exp, 0); });
  ice.on('step', (step) => {
    if (quiet) return;
    if (/^working|working…$/.test(step.text) || step.label === 'working') { pending.set(`${step.exp}:${step.id}`, step); return; }
    flush(step.exp); print(step.exp, step.id, step.label, step.text);
  });
  ice.on('update', ({ exp, id, text, kind }) => {
    const held = pending.get(`${exp}:${id}`);
    if (held) { held.text = text; if (kind !== 'eta') flush(exp); }
  });
  ice.on('live', (live) => {
    if (!tty || quiet) return;
    let text = '';
    if (live.threads.length) text = `${live.threads.filter((t) => t.on).length} thread(s) working · ${fmt(live.rate)} divisions/s · ${fmt(live.tried)} tried`;
    else if (live.pass) text = `transform pass ${live.pass.pass} of ${live.pass.of} · ${bytes(live.memory)} of your ${bytes(live.ceiling)} ceiling`;
    if (text) { process.stdout.write('\r\x1b[K     ' + text.slice(0, (process.stdout.columns || 100) - 6)); liveShown = true; } else clearLive();
  });
  return { flush: () => { for (const exp of ['rhythm', 'slow', 'shor', 'curve']) flush(exp); clearLive(); } };
}
function title(text) { console.log(`\n${text}\n${'─'.repeat(Math.min(text.length, 78))}`); }

async function run(ice, command, key) {
  const quiet = !!flag.quiet, out = attach(ice, quiet);
  process.on('SIGINT', () => { if (!ice.stop()) process.exit(130); });
  const bits = /^(\d+)-(\d+)$/.exec(flag.bits ?? '36-52');
  if (!bits || bits[1] % 2 || bits[2] % 2 || +bits[1] < 16 || +bits[2] > 52 || +bits[1] > +bits[2]) { console.error('icebreaker: --bits takes two even sizes from 16 to 52, as in 36-52'); return 2; }
  const steps = {
    rhythm: () => { title(`1 · The lock is a rhythm  (N = ${key ?? 15})`); const r = ice.rhythm(key ?? 15); out.flush(); return r.ok ? `N = ${r.N}: rhythm r = ${r.r}, factors ${r.p} × ${r.q}` : `N = ${r.N}: base ${r.a} has rhythm ${r.r} and fails; run it again for another base`; },
    slow: async () => { title(`2 · The slow way  (${ice.settings.threads} thread${ice.settings.threads > 1 ? 's' : ''} at ${ice.settings.share}%)`); const r = await ice.slow({ fromBits: +bits[1], toBits: +bits[2] }); out.flush();
      return r.stopped ? 'stopped by you' : `${r.rows.map((row) => `${row.bits}b ${row.ms.toFixed(0)}ms`).join(' · ')}   →  a 2048-bit key: about 10^${Math.round(r.log10years)} years`; },
    shor: async () => { const N = key ?? 143; title(`3 · The crack: the quantum way, simulated  (N = ${N}, ${qubitsFor(N)} qubits, about ${bytes(ramFor(qubitsFor(N)))})`); const r = await ice.shor(N); out.flush();
      if (r.refused) return `not run: needs ${bytes(r.need)}, ceiling ${bytes(r.ceiling)} (raise --memory)`;
      if (r.stopped) return 'stopped by you';
      return r.ok ? `N = ${r.p} × ${r.q}, private exponent d = ${r.d}, forged signature ${r.forged} accepted by the public key` : `base ${r.a} was unlucky; run it again`; },
    curve: () => { title('4 · The same break on Bitcoin\'s kind of key'); const r = ice.curve(); out.flush(); return `private key k = ${r.k} recovered from Q = (${r.pub}): ${r.ok ? 'checked' : 'FAILED'}`; },
    wall: () => { title('The wall: every extra qubit doubles the memory'); for (const row of Icebreaker.ladder()) console.log(`  ${String(row.qubits).padStart(5)} qubits   ${row.memory.padStart(14)}   ${row.what}`); return 'a quantum computer does not write the list down: its qubits are the list'; },
  };
  try {
    if (command === 'selftest') return await selftest();
    const order = command === 'all' ? ['rhythm', 'slow', 'shor', 'curve', 'wall'] : [command];
    if (!steps[order[0]]) { console.error(`icebreaker: unknown experiment "${command}"\n\n${HELP}`); return 2; }
    for (const name of order) { const result = await steps[name](); console.log(`  →  ${result}`); if (ice.job === null && result === 'stopped by you') return 130; }
    return 0;
  } catch (error) { out.flush(); console.error(`icebreaker: ${error.message}`); return 2; }
}

async function selftest() {
  const started = performance.now();
  let checked = 0;
  const must = (ok, what) => { if (!ok) throw new Error('self-test failed: ' + what); checked++; };
  for (let seed = 1; seed <= 3; seed++) {
    const ice = new Icebreaker({ threads: Math.min(2, CORES), share: 100, memoryMB: 256 }, seed);
    for (const N of [15, 21, 35, 77, 143]) { let r; for (let i = 0; i < 20 && !(r = ice.rhythm(N)).ok; i++); must(r.ok && r.p * r.q === N, `rhythm ${N}`); }
    for (const N of [15, 35, 143, 899, 2021]) { let r; for (let i = 0; i < 6 && !(r = await ice.shor(N)).ok; i++); must(r.ok && r.p * r.q === N, `shor ${N}`); }
    for (let i = 0; i < 5; i++) must(ice.curve().ok, 'curve');
    const slow = await ice.slow({ fromBits: 24, toBits: 32 }); must(slow.rows.length === 5, 'slow');
  }
  const tight = new Icebreaker({ memoryMB: 16 }, 1);
  must((await tight.shor(2021)).refused, 'the memory ceiling refuses a run before allocating');
  const stopper = new Icebreaker({ threads: 1, share: 10 }, 1);
  setTimeout(() => stopper.stop(), 150);
  must((await stopper.slow({ fromBits: 44, toBits: 52 })).stopped && !stopper.running, 'stop ends a run');
  console.log(`self-test passed: ${checked} checks in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  return 0;
}
