// SPDX-License-Identifier: GPL-3.0-or-later
// ethkey.js: read an Ethereum public key the visitor pastes, and show what a quantum attacker would
// need from it. It breaks nothing: a real key is far beyond any simulation. It never asks for, stores
// or sends anything: no network call, no localStorage, and anything the size of a private key is refused.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.
'use strict';

const IceEth = (() => {
  // secp256k1: y² = x³ + 7 over the field of P elements; its group has N points
  const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const mod = (a) => ((a % P) + P) % P;
  function power(base, exp) { let r = 1n; base = mod(base); while (exp > 0n) { if (exp & 1n) r = (r * base) % P; base = (base * base) % P; exp >>= 1n; } return r; }
  const onCurve = (x, y) => mod(y * y) === mod(x * x * x + 7n);
  const hex = (n, bytes = 32) => n.toString(16).padStart(bytes * 2, '0');
  const toBytes = (h) => Uint8Array.from(h.match(/../g) || [], (b) => parseInt(b, 16));

  // Keccak-256 (the hash Ethereum uses; not the later SHA3-256 padding)
  const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
  const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
  const M64 = (1n << 64n) - 1n, rotl = (v, s) => (s ? ((v << BigInt(s)) | (v >> BigInt(64 - s))) & M64 : v);
  function keccak256(bytes) {
    const rate = 136, padded = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate);
    padded.set(bytes); padded[bytes.length] ^= 0x01; padded[padded.length - 1] ^= 0x80;
    const A = new Array(25).fill(0n);
    for (let off = 0; off < padded.length; off += rate) {
      for (let i = 0; i < rate / 8; i++) { let lane = 0n; for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[off + 8 * i + b]); A[i] ^= lane; }
      for (let round = 0; round < 24; round++) {
        const C = [0, 1, 2, 3, 4].map((x) => A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20]);
        for (let x = 0; x < 5; x++) { const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) A[x + y] ^= D; }
        const B = new Array(25);
        for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], ROT[x + 5 * y]);
        for (let x = 0; x < 5; x++) for (let y = 0; y < 25; y += 5) A[x + y] = B[x + y] ^ (~B[(x + 1) % 5 + y] & M64 & B[(x + 2) % 5 + y]);
        A[0] ^= RC[round];
      }
    }
    let out = '';
    for (let i = 0; i < 4; i++) for (let b = 0n; b < 8n; b++) out += ((A[i] >> (8n * b)) & 0xffn).toString(16).padStart(2, '0');
    return out;
  }
  function checksumAddress(lower) {                     // EIP-55: a letter is upper case where the hash's digit is 8 or more
    const h = keccak256(new TextEncoder().encode(lower));
    return '0x' + [...lower].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
  }

  /** Read what was pasted. Returns { kind, ... }; never throws. kind: empty | notHex | private | address | key | badLength | offCurve */
  function read(text) {
    const raw = text.trim().replace(/^0x/i, '');
    if (!raw) return { kind: 'empty' };
    if (!/^[0-9a-fA-F]+$/.test(raw)) return { kind: 'notHex' };
    const h = raw.toLowerCase();
    if (h.length === 64) return { kind: 'private' };                       // 32 bytes: the size of a private key. Refused.
    if (h.length === 40) {
      const mixed = raw !== h && raw !== raw.toUpperCase();
      return { kind: 'address', address: checksumAddress(h), checksumOk: !mixed || checksumAddress(h) === '0x' + raw };
    }
    let x, y, form;
    if (h.length === 130 && h.startsWith('04')) { x = BigInt('0x' + h.slice(2, 66)); y = BigInt('0x' + h.slice(66)); form = 'uncompressed (04, then x, then y: 65 bytes)'; }
    else if (h.length === 128) { x = BigInt('0x' + h.slice(0, 64)); y = BigInt('0x' + h.slice(64)); form = 'raw (x, then y: 64 bytes)'; }
    else if (h.length === 66 && (h.startsWith('02') || h.startsWith('03'))) {
      x = BigInt('0x' + h.slice(2)); form = `compressed (${h.slice(0, 2)}, then x: 33 bytes)`;
      if (x >= P) return { kind: 'offCurve', form };
      y = power(mod(x * x * x + 7n), (P + 1n) / 4n);                       // a square root mod P, because P ≡ 3 (mod 4)
      if (mod(y * y) !== mod(x * x * x + 7n)) return { kind: 'offCurve', form };
      if ((y & 1n) !== BigInt(parseInt(h.slice(0, 2), 16) & 1)) y = P - y;
    } else return { kind: 'badLength', bytes: h.length / 2 };
    if (x >= P || y >= P || !onCurve(x, y)) return { kind: 'offCurve', form };
    const hash = keccak256(toBytes(hex(x) + hex(y)));
    return { kind: 'key', form, x, y, compressed: form.startsWith('compressed'), hash, address: checksumAddress(hash.slice(24)),
      lhs: hex(mod(y * y)), rhs: hex(mod(x * x * x + 7n)) };
  }
  return { read, keccak256, checksumAddress, hex, P, N };
})();

// ── the page ──────────────────────────────────────────────────────────────────────────────────
if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('eth-key'), list = document.getElementById('eth-work');
  if (!input || !list) return;
  const short = (h) => h.slice(0, 18) + '…' + h.slice(-16);
  function show(rows) {
    list.textContent = '';
    for (const [label, text, kind] of rows) {
      const item = document.createElement('li'), box = document.createElement('div'), k = document.createElement('span'), f = document.createElement('span');
      k.className = 'k'; k.textContent = label; f.className = 'f' + (kind ? ' ' + kind : ''); f.textContent = text;
      box.append(k, f); item.append(box); list.append(item);
    }
  }
  function run() {
    const r = IceEth.read(input.value);
    if (r.kind === 'empty') return show([['nothing to read', 'Paste a public key (130, 128 or 66 hex digits) or an address (40 hex digits).', 'verdict']]);
    if (r.kind === 'notHex') return show([['not a key', 'A key is written in hex: the digits 0-9 and the letters a-f, with an optional 0x in front.', 'verdict']]);
    if (r.kind === 'private') {
      input.value = '';                                // it leaves the page at once
      return show([['refused, and cleared', 'That is 32 bytes, the size of a PRIVATE key (or a transaction hash). This page only reads public keys.\nThe field has been emptied. Nothing was stored and nothing was sent.\nNever paste a private key into any page, this one included. If that was a real private key, treat it as you would a password typed into the wrong window.', 'verdict']]);
    }
    if (r.kind === 'badLength') return show([['not a public key', `That is ${r.bytes} bytes. A public key is 65 bytes (04 + x + y), 64 bytes (x + y) or 33 bytes (02 or 03 + x). An address is 20 bytes.`, 'verdict']]);
    if (r.kind === 'offCurve') return show([['the form', r.form], ['not on the curve', 'These numbers do not satisfy y² = x³ + 7 (mod p), so this is not a secp256k1 public key. A digit is probably wrong or missing.', 'verdict']]);
    if (r.kind === 'address') return show([
      ['what you pasted', `an address: ${r.address}` + (r.checksumOk ? '' : '\nIts capital letters do not match the EIP-55 checksum, so a character may be mistyped.'), r.checksumOk ? '' : 'verdict'],
      ['what an address is', 'the last 20 bytes of Keccak-256(public key). A hash hides the key: from the address alone, Shor\'s algorithm has nothing to work on.'],
      ['when the key shows', 'The first transaction an account SENDS carries a signature, and the public key can be computed from any signature. From then on the key is public for good.\nThis page does not look your account up: it makes no network calls. A block explorer will tell you whether the account has sent a transaction.', 'eta'],
      ['to see the rest', 'Paste the public key itself. Wallets and explorers show it, or it can be recovered from any signed transaction.'],
    ]);
    const n = IceEth.N, x = IceEth.hex(r.x), y = IceEth.hex(r.y);
    show([
      ['what you pasted', `a public key, ${r.form}`],
      ['the point Q', `x = 0x${x}\ny = 0x${y}` + (r.compressed ? '\n(y was worked out from x: y = (x³ + 7)^((p + 1)/4) mod p, taking the root whose last bit matches the prefix)' : '')],
      ['is it on the curve?', `y² mod p      = 0x${short(r.lhs)}\nx³ + 7 mod p  = 0x${short(r.rhs)}\nequal ✓   This is a point on secp256k1, the curve Bitcoin and Ethereum share.`, 'ok'],
      ['its address', `Keccak-256(x ‖ y) = 0x${r.hash}\nlast 20 bytes, with the EIP-55 capitals:  ${r.address}`, 'eta'],
      ['what the attacker has', 'Q, exactly as you pasted it. Nothing else is needed: no password, no device, no access to you.'],
      ['what the attacker wants', `the private key k, the one number with  Q = k·G.\nk is one of n = 0x${short(IceEth.hex(n))} ≈ 2²⁵⁶ possibilities`],
      ['on ordinary computers', 'the best known methods need about √n = 2¹²⁸ curve additions.\nAt a billion billion (10¹⁸) a second that is about 10¹³ years. The universe is about 10¹⁰ years old.', 'ok'],
      ['on a quantum computer', 'Experiment 4 above, at full size: Shor\'s algorithm reads k off the hidden line.\nEstimates published by 2026 put it at roughly 1,200 logical qubits, which is far beyond any machine that exists today. The cost grows gently with the key size, not exponentially.', 'eta'],
      ['can this page break it?', 'No. Imitating a register that size would need 2¹²⁰⁴ bytes of memory; the toy curve above has 139 points and yours has about 2²⁵⁶.\nNothing here can harm this key, and nothing about it left your device.', 'ok'],
      ['what it means', 'This key is safe today. It is not safe against a large quantum computer, and once a public key is on the chain it cannot be hidden again.\nThe defence is to be able to change the signature scheme without moving the assets: see "what to do about it" below.', 'verdict'],
    ]);
  }
  document.getElementById('eth-run').addEventListener('click', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  document.getElementById('eth-sample').addEventListener('click', () => {      // the public key of the private key 1: the curve's own base point G
    input.value = '0x0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8'; run();
  });
  document.getElementById('eth-clear').addEventListener('click', () => { input.value = ''; list.textContent = ''; });
});
if (typeof module !== 'undefined') module.exports = IceEth;
