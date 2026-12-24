// SPDX-License-Identifier: GPL-3.0-or-later
// lib/maths.mjs: the exact arithmetic icebreaker shows its work with. No dependencies.
// Copyright (C) 2026 Professor Codephreak and the cypherpunk4096 contributors. See LICENSE.

export function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }
export function modpow(base, exp, mod) {      // exact while mod < 2^26 (products stay below 2^53)
  let result = 1; base %= mod;
  while (exp > 0) { if (exp & 1) result = (result * base) % mod; base = (base * base) % mod; exp = Math.floor(exp / 2); }
  return result;
}
export function modinv(a, m) {
  let [r0, r1, t0, t1] = [m, ((a % m) + m) % m, 0, 1];
  while (r1) { const q = Math.floor(r0 / r1); [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
  return ((t0 % m) + m) % m;
}
export function isPrime(n) { if (n < 2 || n % 2 === 0) return n === 2; for (let d = 3; d * d <= n; d += 2) if (n % d === 0) return false; return true; }
export function period(a, N) { let r = 1, v = a % N; while (v !== 1) { v = (v * a) % N; r++; } return r; }
export function euclid(a, b) {                // the steps of Euclid's algorithm for gcd(a, b), written out
  const steps = [];
  while (b) { steps.push(`${a} = ${Math.floor(a / b)}×${b} + ${a % b}`); [a, b] = [b, a % b]; }
  return { gcd: a, text: steps.slice(0, 6).join(';  ') + (steps.length > 6 ? ';  …' : '') };
}
export function periodFromMeasurement(y, Q, a, N) {   // y/Q ≈ j/r: walk the continued fraction of y/Q
  let [n, d, h0, h1, k0, k1] = [y, Q, 0, 1, 1, 0];
  const trail = [];
  while (d) {
    const q = Math.floor(n / d); [n, d] = [d, n - q * d];
    [h0, h1] = [h1, q * h1 + h0]; [k0, k1] = [k1, q * k1 + k0];
    if (k1 >= N) break;
    trail.push(`${h1}/${k1}`);
    for (let m = 1; m < 9; m++) if (k1 * m > 1 && modpow(a, k1 * m, N) === 1) return { r: k1 * m, trail, multiple: m };
  }
  return { r: 0, trail, multiple: 0 };
}
/** Why N cannot be used, or null when it can: an odd product of different primes that the register can hold. */
export function checkModulus(N, maxBits = 13) {
  if (!Number.isInteger(N) || N < 15) return 'N must be a whole number of at least 15 (3 × 5 is the smallest key of this kind)';
  if (Math.ceil(Math.log2(N + 1)) > maxBits) return `N must be below 2^${maxBits}: simulating it needs 2 qubits per bit, and memory doubles with each`;
  if (N % 2 === 0) return 'N is even, so 2 is a factor and no attack is needed';
  if (isPrime(N)) return 'N is prime, so it is not an RSA modulus';
  let n = N;
  for (let f = 3; n > 1; f += 2) { let seen = 0; while (n % f === 0) { n /= f; seen++; } if (seen > 1) return `N contains ${f} twice; an RSA modulus is a product of different primes`; }
  return null;
}

// formatting
export const sup = (n) => String(n).replace(/[0-9]/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]);
export const fmt = (n) => Math.round(n).toLocaleString('en-US');
export function bytes(n) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let i = 0; while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + units[i];
}

// a small seedable generator (mulberry32), so a run can be repeated exactly with --seed
export function makeRandom(seed) {
  if (seed === undefined || seed === null) return Math.random;
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// the toy curve: y² = x³ + 7 (Bitcoin's equation) over the field of 163 elements; its group has 139 points
export const F = 163, ORDER = 139, G = [2, 34];
export function ecAdd(A, B) {
  if (!A) return B; if (!B) return A;
  if (A[0] === B[0] && (A[1] + B[1]) % F === 0) return null;
  const same = A[0] === B[0] && A[1] === B[1];
  const slope = same ? (3 * A[0] * A[0] % F) * modinv(2 * A[1], F) % F : (((B[1] - A[1]) % F + F) % F) * modinv(B[0] - A[0], F) % F;
  const x = ((slope * slope - A[0] - B[0]) % F + F) % F;
  return [x, ((slope * (A[0] - x) - A[1]) % F + F) % F];
}
export function ecMul(k, A) { let R = null; while (k > 0) { if (k & 1) R = ecAdd(R, A); A = ecAdd(A, A); k >>= 1; } return R; }
export const samePoint = (A, B) => (!A && !B) || (!!A && !!B && A[0] === B[0] && A[1] === B[1]);
