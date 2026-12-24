# icebreaker

How the keys break, run on your own machine.

Live: <https://cypherpunk.pythai.net/icebreaker/>

RSA, and the elliptic-curve signatures behind Bitcoin and Ethereum, have had a known efficient
break since 1994: Shor's algorithm. What is missing is a quantum computer large enough to run it.
icebreaker lets anyone break toy versions of those keys in a browser and watch the working.

## The four experiments

1. **The lock is a rhythm.** `a^x mod N` repeats, and the length of the repeat gives the two primes.
2. **The slow way.** Nine real keys from 36 to 52 bits are broken by trial division on the
   processor threads you allow. The time doubles every two bits.
3. **The quantum way, simulated.** The whole quantum register is written into RAM and the
   quantum Fourier transform runs as an FFT on the processor and, through WebGPU, on the graphics
   card. The two results are compared. The peaks give the period, then the factors, the private
   exponent, and a forged signature that the public key accepts.
4. **Bitcoin's kind of key.** The same break on a 139-point curve of the form `y² = x³ + 7`.

Each experiment has a "show your work" sheet with the real numbers of that run.

## Node edition

The same four experiments rewritten in pure Node.js, with no dependencies and nothing to install. One engine
(`lib/engine.mjs`) does the work on `node:worker_threads` and reports every step as an event. It has two faces:

```
node icebreaker.mjs                 # all four experiments in the terminal, with the working printed
node icebreaker.mjs shor 2021       # the quantum way on one key
node icebreaker.mjs slow --threads 2 --share 50
node icebreaker.mjs selftest        # 50 checks
node icebreaker.mjs serve           # the icebreaker interface at http://127.0.0.1:4096/
```

| file | what it is |
|---|---|
| `icebreaker.mjs` | the command line: experiments, limits (`--threads`, `--share`, `--memory`), `--seed`, `--quiet`, `selftest`, `serve` |
| `server.js` | the interface on the loopback address only (`node:http`); a fixed list of files, POSTs accepted only from its own page |
| `lib/engine.mjs` | the engine: the experiments, the limits, Stop, the worked steps as events |
| `lib/worker.mjs` | the heavy work on a worker thread: trial division and the transform |
| `lib/maths.mjs` | the exact arithmetic: gcd, modular powers, continued fractions, the toy curve |
| `ui/index.html`, `ui/ui.js` | the display. It computes nothing; it draws what the engine reports over one event stream |

Needs Node.js 20 or later. Differences from the browser edition: the limits are read from the operating system
(threads and memory), and there is no graphics-card path, because Node.js has no WebGPU. Ctrl-C or Stop ends a run
at once. The server answers only on 127.0.0.1 and sends nothing anywhere.

## What it cannot do

It cannot break a real key. Imitating a quantum computer costs twice the memory for every qubit
added: 26 qubits take about 1 GB, 50 qubits are near the limit of the largest supercomputers, and
a real attack needs over a thousand error-corrected qubits. The page shows this table.

## The visitor is in control

- Nothing runs until a button is pressed, and Stop ends a run at once.
- Sliders set the processor threads, the share of time each thread works, a memory ceiling, the
  graphics card (off, low power, high performance) and its share of time.
- Limits, measurements and the theme are kept in the browser's local storage. Nothing is sent.
- Nothing is loaded from another site: no package, no CDN, no font, no analytics.

## Files

| File | What it is |
|---|---|
| `index.html` | the page |
| `break.js` | the page logic: the controls, the experiments, the worked sheets, the WebGPU transform |
| `worker.js` | the heavy work off the main thread: trial division and the FFT |
| `styled.css`, `theme.js` | the interface and its themes, from saltgrinder, plus one more (hacker) |
| `ethkey.js` | reads an Ethereum public key you paste: curve check, Keccak-256 address, and what an attacker would need. Breaks nothing, sends nothing, refuses anything the size of a private key |
| `ice.css` | what icebreaker adds to that stylesheet |
| `break_demo.py` | the quantum way as a command-line program with no dependencies (CC0), working printed: `python3 break_demo.py 143`, `--compare`, `--selftest` |
| `crack.py` | the ordinary-computer attacks on the same toy keys (CC0): trial division, Fermat, Pollard p − 1, Pollard rho, baby-step giant-step; `python3 crack.py --ladder` measures how their cost grows |
| `SHA256SUMS` | fingerprints of the files above; the page can compare them in the browser |

No build step. Nothing is minified.

## Run it locally

Serve the folder from any static file server and open it:

```
python3 -m http.server 8000
```

Web Workers do not start from a `file://` address, so a server is needed. The "back to the
report" links point one folder up, to the site this page lives in.

After changing a file, regenerate the fingerprints:

```
sha256sum index.html break.js worker.js styled.css ice.css theme.js LICENSE > SHA256SUMS
```

## Standard

The page reports each [cypherpunk4096](https://github.com/cypherpunk4096/standard) commitment in
a strip at its foot and does not claim the mark, which belongs to a deployed artifact.

For what to do about the break, see the
[CP2048-QR roadmap](https://github.com/cypherpunk2048/quantum-standard/blob/HEAD/ROADMAP.md) and
the report at <https://cypherpunk.pythai.net/>.

## Licence

GPL-3.0-or-later. See `LICENSE`. A page that uses your processor and graphics card owes you its
source, and anyone who passes this on must pass on the same freedoms.

Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors.
