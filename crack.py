#!/usr/bin/env python3
# SPDX-License-Identifier: CC0-1.0
"""crack.py: the ordinary-computer attacks on RSA and elliptic-curve keys, at toy size, with every
step of the working printed and the cost measured.

break_demo.py shows the quantum way in. This file shows the classical ways: what an attacker can
do today with an ordinary computer, why each method works, and how fast its cost grows. Run both
and the difference is the whole argument: these methods hit a wall, and Shor's algorithm does not.

  python3 crack.py                  # crack N = 3233 four ways, then the toy curve two ways
  python3 crack.py 1022117          # another modulus (a product of different odd primes, below 2^64)
  python3 crack.py --ladder         # keys from 16 to 64 bits: measure how the work grows
  python3 crack.py --ladder --seconds 5 --max-bits 48    # you set the time and the size
  python3 crack.py --seed 7 --quiet # repeatable; results only
  python3 crack.py --selftest       # crack many keys and check every answer

The methods, slowest growth last:

  trial division     try every odd divisor up to √N                 work ~ 2^(bits/2)
  Fermat             walk up from √N looking for N = a² − b²         instant when p and q are close
  Pollard p − 1      works when p − 1 has only small prime factors   instant on a badly chosen prime
  Pollard rho        a pseudo-random walk that must collide mod p    work ~ 2^(bits/4)

  curve, by counting           hop from G until you land on Q        work ~ n
  curve, baby-step giant-step  meet in the middle                    work ~ √n, memory ~ √n

Every one of them is exponential in the key size. That is why a 2048-bit RSA key and a 256-bit
curve key are safe from ordinary computers, and why keys in this file stop at 64 bits.

No dependencies. Nothing here touches a network or a file. The limits are yours: --seconds and
--max-bits bound the ladder, and Ctrl-C stops it at once with what was measured so far.
The browser version: https://cypherpunk.pythai.net/icebreaker/      Part of https://cypherpunk.pythai.net/
"""
import argparse, hashlib, math, random, sys, time

MAX_BITS = 64                   # a toy by a wide margin: real RSA keys are 2048 bits
SECONDS_PER_YEAR = 3.156e7
SUPERSCRIPT = str.maketrans("0123456789-", "⁰¹²³⁴⁵⁶⁷⁸⁹⁻")
def sup(n): return str(n).translate(SUPERSCRIPT)


class Sheet:
    """The printed working: numbered steps, each a label and the arithmetic with the real numbers in it."""
    def __init__(self, quiet=False): self.quiet, self.n = quiet, 0
    def title(self, text): print(f"\n{text}\n{'─' * min(len(text), 78)}")
    def step(self, label, *lines):
        if self.quiet: return
        self.n += 1
        print(f"{self.n:>3}  {label.upper()}")
        for line in lines: print(f"     {line}")
    def result(self, text): print(f"  →  {text}")


class OutOfBudget(Exception):
    """A method ran past the number of steps it was allowed."""


# ───────────────────────── small number theory ─────────────────────────

def is_prime(n):
    """Miller-Rabin with the bases that make it exact below 2^64."""
    if n < 2: return False
    for p in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37):
        if n % p == 0: return n == p
    d, s = n - 1, 0
    while d % 2 == 0: d, s = d // 2, s + 1
    for a in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37):
        x = pow(a, d, n)
        if x in (1, n - 1): continue
        for _ in range(s - 1):
            x = x * x % n
            if x == n - 1: break
        else:
            return False
    return True

def random_prime(bits):
    while True:
        p = random.getrandbits(bits) | (1 << (bits - 1)) | 1
        if is_prime(p): return p

def check_modulus(N):
    """These attacks are shown on an odd N with different prime factors. Say plainly what is wrong otherwise."""
    if N < 15: return "N must be at least 15 (3 × 5 is the smallest key of this kind)"
    if N.bit_length() > MAX_BITS: return f"N must be below 2^{MAX_BITS}: this is a teaching tool, and real keys are far out of its reach anyway"
    if N % 2 == 0: return "N is even, so 2 is a factor and no attack is needed"
    if is_prime(N): return "N is prime, so it is not an RSA modulus"
    r = math.isqrt(N)
    if r * r == N: return f"N is a square ({r}²); an RSA modulus is a product of different primes"
    return None

def years(log10_seconds):
    """A duration given as log10(seconds), in words a person can weigh."""
    y = log10_seconds - math.log10(SECONDS_PER_YEAR)
    if y < -4: return f"{10 ** log10_seconds:.3g} seconds"
    if y < 0: return f"{10 ** log10_seconds / 86400:.3g} days"
    if y < 6: return f"{10 ** y:,.0f} years"
    return f"10{sup(round(y))} years"


# ───────────────────────── RSA: four classical ways to factor N ─────────────────────────
# Each returns (p, steps): one prime factor and the number of basic steps it took.

def trial_division(N, sheet, budget=10 ** 8):
    """Try every odd d up to √N. Certain to work; the cost is the problem."""
    root = math.isqrt(N)
    sheet.step("trial division: the plan", f"if N = p × q, the smaller prime is at most √N = {root:,}",
               f"test d = 3, 5, 7, … : is N mod d = 0?   At most (√N − 1) ÷ 2 = {(root - 1) // 2:,} divisions")
    steps, d = 0, 3
    while d <= root:
        steps += 1
        if N % d == 0:
            sheet.step("trial division: the hit", f"N mod {d} = 0 after {steps:,} divisions",
                       f"p = {d},  q = {N} ÷ {d} = {N // d},  check: {d} × {N // d} = {d * (N // d)} = N ✓")
            return d, steps
        if steps >= budget: raise OutOfBudget(f"trial division passed {budget:,} divisions")
        d += 2
    raise ValueError("no divisor: N is prime")

def fermat(N, sheet, budget=10 ** 7):
    """N = a² − b² = (a − b)(a + b). Start at a = ⌈√N⌉ and walk up until a² − N is a square.
    It needs (p + q)/2 − √N steps: almost none when the primes are close, hopeless when they are not."""
    a = math.isqrt(N)
    if a * a < N: a += 1
    start, steps = a, 0
    sheet.step("fermat: the plan", "write N = a² − b² = (a − b)(a + b)",
               f"start at a = ⌈√N⌉ = {a:,} and step up until a² − N is a perfect square")
    while True:
        steps += 1
        b2 = a * a - N
        b = math.isqrt(b2)
        if b * b == b2:
            p, q = a - b, a + b
            sheet.step("fermat: the hit", f"a = {a:,}:  a² − N = {b2:,} = {b:,}²   after {steps:,} step{'s' if steps > 1 else ''} ({a - start:,} above √N)",
                       f"p = a − b = {p},  q = a + b = {q},  check: {p} × {q} = {p * q} = N ✓",
                       "The steps needed are (p + q)/2 − √N: tiny when p and q are close, which is why real keys use primes far apart.")
            return p, steps
        if steps >= budget: raise OutOfBudget(f"Fermat passed {budget:,} steps: the primes are far apart")
        a += 1

def pollard_p_minus_1(N, sheet, bound=100000):
    """If p − 1 has only small prime factors, then p − 1 divides k! for a small k, so
    2^(k!) ≡ 1 (mod p) by Fermat's little theorem, and gcd(2^(k!) − 1, N) is p."""
    sheet.step("pollard p − 1: the plan", "if p − 1 is a product of small primes, it divides k! for a small k",
               "then 2^(k!) ≡ 1 (mod p), so p divides 2^(k!) − 1, and gcd(2^(k!) − 1, N) shows p")
    a = 2
    for k in range(2, bound + 1):
        a = pow(a, k, N)                      # a = 2^(k!) mod N, built one factor at a time
        g = math.gcd(a - 1, N)
        if 1 < g < N:
            parts, m = [], g - 1
            for f in range(2, 2000):
                while m % f == 0: parts.append(f); m //= f
            if m > 1: parts.append(m)
            sheet.step("pollard p − 1: the hit", f"k = {k}:  gcd(2^({k}!) − 1, N) = {g}",
                       f"it worked because p − 1 = {g - 1} = {' × '.join(map(str, parts))}, all of it inside {k}!",
                       f"p = {g},  q = {N // g},  check: {g} × {N // g} = {g * (N // g)} = N ✓")
            return g, k - 1
        if g == N: break
    raise OutOfBudget(f"p − 1 found nothing up to k = {bound:,}: neither p − 1 nor q − 1 is smooth enough")

def pollard_rho(N, sheet, budget=10 ** 8):
    """Walk x → x² + c (mod N). Seen mod the unknown prime p, the walk must repeat after about √p
    steps (the birthday effect), and a repeat mod p shows up as gcd(x − y, N) = p.
    A tortoise and a hare (Floyd) find the repeat without storing the walk."""
    total = 0
    for c in range(1, 20):
        x = y = 2
        steps, trail = 0, []
        while True:
            x = (x * x + c) % N               # the tortoise takes one step
            y = (y * y + c) % N               # the hare takes two
            y = (y * y + c) % N
            steps += 1
            if steps <= 4: trail.append(f"({x}, {y})")
            g = math.gcd(abs(x - y), N)
            if g != 1: break
            if total + steps >= budget: raise OutOfBudget(f"Pollard rho passed {budget:,} steps")
        total += steps
        if g != N:
            sheet.step("pollard rho: the plan", f"walk x → x² + {c} (mod N) from 2: a tortoise one step at a time, a hare two",
                       f"(tortoise, hare) = {', '.join(trail)}, …",
                       "mod the hidden prime p the walk has only p places to go, so it must loop after about √p steps")
            sheet.step("pollard rho: the hit", f"step {steps:,}: tortoise = {x}, hare = {y},  gcd(|{x} − {y}|, N) = {g}",
                       f"p = {g},  q = {N // g},  check: {g} × {N // g} = {g * (N // g)} = N ✓",
                       f"√p ≈ {math.isqrt(min(g, N // g)):,}: the walk met itself in about that many steps, as the birthday effect predicts")
            return g, total
    raise OutOfBudget("Pollard rho found no factor with 19 different walks")


def forge_rsa(N, p, sheet, e_wanted=17):
    """What a factor is worth: the private exponent, and a signature the owner never made."""
    q = N // p
    phi = (p - 1) * (q - 1) if is_prime(q) else None
    if phi is None:                           # more than two primes: finish the factoring for φ
        phi, m = 1, N
        f = 3
        while m > 1:
            if m % f == 0:
                phi *= f - 1; m //= f
            else: f += 2
    e = next(c for c in (e_wanted, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31) if 1 < c < phi and math.gcd(c, phi) == 1)
    d = pow(e, -1, phi)
    msg = b"pay the attacker"
    h = int.from_bytes(hashlib.sha256(msg).digest(), "big") % N
    sig = pow(h, d, N)
    ok = pow(sig, e, N) == h
    sheet.step("what the factor is worth", f"φ = (p − 1)(q − 1) = {phi},   d = e⁻¹ mod φ = {d}   (e = {e}; {e} × {d} = {e * d // phi} × {phi} + 1)",
               f"forged signature on {msg.decode()!r}: {h}{sup(d)} mod {N} = {sig}",
               f"the public key accepts it: {sig}{sup(e)} mod {N} = {pow(sig, e, N)} = m {'✓' if ok else '✗'}"
               + ("" if ok else "   (N has a repeated prime, so it is not a working RSA key)"))
    return d, sig


METHODS = [("trial division", trial_division), ("Fermat", fermat), ("Pollard p − 1", pollard_p_minus_1), ("Pollard rho", pollard_rho)]

def crack_rsa(N=3233, quiet=False, budget=10 ** 7):
    """Factor N with each classical method, show the working, and compare what each cost."""
    sheet = Sheet(quiet)
    sheet.title(f"Cracking the RSA modulus N = {N} ({N.bit_length()} bits) on an ordinary computer")
    rows, found = [], None
    for name, method in METHODS:
        started = time.perf_counter()
        try:
            p, steps = (method(N, sheet) if method is pollard_p_minus_1 else
                        method(N, sheet, min(budget, 10 ** 6)) if method is fermat else method(N, sheet, budget))
            assert 1 < p < N and N % p == 0
            found = found or min(p, N // p)
            rows.append((name, f"{steps:,} step{'' if steps == 1 else 's'}", f"{(time.perf_counter() - started) * 1000:.2f} ms", f"{min(p, N // p)} × {max(p, N // p)}"))
        except OutOfBudget as stop:
            sheet.step(f"{name}: gave up", str(stop))
            rows.append((name, "gave up", f"{(time.perf_counter() - started) * 1000:.2f} ms", str(stop)))
    assert found, "no method factored N within its budget"
    forge_rsa(N, found, sheet)
    print()
    for name, steps, took, answer in rows:
        print(f"  {name:<15} {steps:>18}  {took:>12}   {answer}")
    sheet.result(f"N = {found} × {N // found}")
    return found, rows


# ───────────────────────── the curve: two classical ways to find k ─────────────────────────
# y² = x³ + 7, the same equation as Bitcoin's secp256k1, over the field of 163 elements.
# Its group has prime order 139. The same toy curve as break_demo.py and the browser page.

P_FIELD, ORDER, G = 163, 139, (2, 34)

def ec_add(A, B):
    if A is None: return B
    if B is None: return A
    (x1, y1), (x2, y2) = A, B
    if x1 == x2 and (y1 + y2) % P_FIELD == 0: return None
    m = (3 * x1 * x1 * pow(2 * y1, -1, P_FIELD) if A == B else (y2 - y1) * pow(x2 - x1, -1, P_FIELD)) % P_FIELD
    x3 = (m * m - x1 - x2) % P_FIELD
    return x3, (m * (x1 - x3) - y1) % P_FIELD

def ec_mul(k, A):
    R = None
    while k:
        if k & 1: R = ec_add(R, A)
        A, k = ec_add(A, A), k >> 1
    return R

def ec_neg(A): return None if A is None else (A[0], -A[1] % P_FIELD)


def count_hops(Q, sheet):
    """Hop from G until you land on Q. The private key is the number of hops."""
    R, k = G, 1
    while R != Q:
        R, k = ec_add(R, G), k + 1
    sheet.step("by counting: hop until you land on Q", f"G, 2G, 3G, … : {k}·G = {Q}   after {k - 1:,} additions",
               f"on average n ÷ 2 = {ORDER // 2} additions; on Bitcoin's curve n ≈ 2²⁵⁶")
    return k, k - 1

def baby_step_giant_step(Q, sheet):
    """Write k = i·m + j with m = ⌈√n⌉. Then Q − i·(m·G) = j·G: store the m baby steps j·G,
    then take giant steps of m·G back from Q until one lands in the table."""
    m = math.isqrt(ORDER - 1) + 1
    baby, R = {}, None
    for j in range(m):
        baby[R] = j
        R = ec_add(R, G)
    step_back = ec_neg(ec_mul(m, G))
    sheet.step("baby-step giant-step: the plan", f"write k = i·m + j with m = ⌈√n⌉ = {m},  so  Q − i·(m·G) = j·G",
               f"store the {m} baby steps j·G:  " + ",  ".join(f"{j}→{'∞' if P is None else P}" for P, j in list(baby.items())[:5]) + ", …")
    R = Q
    for i in range(m + 1):
        if R in baby:
            k = (i * m + baby[R]) % ORDER
            sheet.step("baby-step giant-step: the hit", f"giant step i = {i}:  Q − {i}·({m}·G) = {'∞' if R is None else R} is baby step j = {baby[R]}",
                       f"k = i·m + j = {i} × {m} + {baby[R]} = {k}     check: {k}·G = {ec_mul(k, G)} = Q ✓",
                       f"{m + i} additions and {m} stored points in place of up to {ORDER}: the square root of the work, paid for in memory")
            return k, m + i
        R = ec_add(R, step_back)
    raise ValueError("Q is not a multiple of G")

def crack_curve(quiet=False, secret=None):
    sheet = Sheet(quiet)
    secret = secret or random.randrange(2, ORDER)       # the owner's private key
    Q = ec_mul(secret, G)                               # everything below uses only this
    sheet.title(f"Cracking the curve key Q = {Q} on y² = x³ + 7 over F_{P_FIELD} (n = {ORDER} points)")
    sheet.step("the key", f"public key Q = k·G = {Q}, G = {G}.   k is the private key. The attacker sees only Q.")
    k1, hops = count_hops(Q, sheet)
    k2, steps = baby_step_giant_step(Q, sheet)
    assert k1 == k2 == secret, "the recovered key does not match the owner's"
    sheet.step("at real size", f"n ≈ 2²⁵⁶: counting needs about 2²⁵⁵ additions; the best classical methods need about √n = 2¹²⁸",
               f"at a billion billion (10¹⁸) additions a second, 2¹²⁸ takes {years(128 * math.log10(2) - 18)}")
    print()
    print(f"  {'by counting':<22} {hops:>6} additions")
    print(f"  {'baby-step giant-step':<22} {steps:>6} additions, {math.isqrt(ORDER - 1) + 1} stored points")
    sheet.result(f"private key k = {k1}")
    return k1


# ───────────────────────── the ladder: measure how the work grows ─────────────────────────

def ladder(max_bits=56, seconds=20.0, quiet=False):
    """Crack keys of growing size with trial division and Pollard rho, time each one, and read the
    growth off the measurements. Stops at --max-bits, at --seconds, or on Ctrl-C."""
    sheet = Sheet(quiet)
    sheet.title(f"The ladder: keys from 16 to {max_bits} bits, at most {seconds:g} s of work")
    silent = Sheet(True)
    print(f"  {'bits':>4}  {'N':>20}  {'trial division':>26}  {'Pollard rho':>24}")
    started, rows, trial_alive = time.perf_counter(), [], True
    try:
        for bits in range(16, max_bits + 1, 4):
            left = seconds - (time.perf_counter() - started)
            if left <= 0: break
            N = random_prime(bits // 2) * random_prime(bits - bits // 2)
            while check_modulus(N): N = random_prime(bits // 2) * random_prime(bits - bits // 2)
            t0 = time.perf_counter(); _, rho_steps = pollard_rho(N, silent); rho_s = time.perf_counter() - t0
            trial = "skipped: over your time"
            trial_steps = trial_s = None
            if trial_alive:
                # the divisions needed are known in advance, so a key that would pass the time left is never started
                need = (min_prime(N, rho=True) - 1) // 2
                rate = rows[-1][3] / rows[-1][4] if rows and rows[-1][3] else 4e6
                if need / rate > left: trial_alive = False
                else:
                    t0 = time.perf_counter(); _, trial_steps = trial_division(N, silent, budget=10 ** 12); trial_s = time.perf_counter() - t0
                    trial = f"{trial_steps:>13,} in {trial_s * 1000:>8.1f} ms"
            rows.append((bits, N, rho_steps, trial_steps, trial_s, rho_s))
            print(f"  {bits:>4}  {N:>20}  {trial:>26}  {rho_steps:>11,} in {rho_s * 1000:>6.1f} ms")
    except KeyboardInterrupt:
        print("  stopped by you")
    if len(rows) < 2: return rows
    timed = [r for r in rows if r[3]]
    print()
    if len(timed) >= 2:
        a, b = timed[0], timed[-1]
        rate = b[3] / b[4]
        log_s = (2048 / 2 - 1) * math.log10(2) - math.log10(rate)
        sheet.step("trial division: the growth", f"work ~ √N ÷ 2 = 2^(bits/2 − 1) divisions: every 2 more bits doubles it",
                   f"measured: {a[0]} bits took {a[3]:,} divisions, {b[0]} bits took {b[3]:,}   ({b[3] / max(a[3], 1):,.0f} times more for {b[0] - a[0]} more bits)",
                   f"this machine: {rate:,.0f} divisions a second",
                   f"a 2048-bit key: 2¹⁰²³ divisions ÷ {rate:,.0f} a second = {years(log_s)}")
    a, b = rows[0], rows[-1]
    rate = b[2] / b[5]
    log_s = (2048 / 4) * math.log10(2) - math.log10(rate)
    sheet.step("pollard rho: the growth", "work ~ √p = 2^(bits/4) steps: every 4 more bits doubles it",
               f"measured: {a[0]} bits took {a[2]:,} steps, {b[0]} bits took {b[2]:,}",
               f"this machine: {rate:,.0f} steps a second",
               f"a 2048-bit key: 2⁵¹² steps ÷ {rate:,.0f} a second = {years(log_s)}")
    sheet.step("the best known classical method", "the number field sieve grows more slowly than both, and it still gives out:",
               "the largest RSA key ever factored in public is 829 bits (RSA-250, 2020), at about 2,700 processor-years",
               "2048 bits is far past that, and every method above is exponential or close to it in the key size")
    sheet.step("the quantum method", "Shor's algorithm grows like the cube of the key size, not like a power of 2",
               "the wall above is not there for it; what is missing is the machine. See break_demo.py.")
    sheet.result("the age of the universe is about 10¹⁰ years")
    return rows

def min_prime(N, rho=False):
    """The smaller prime factor of a two-prime N (used to know a trial division's length before starting it)."""
    p, _ = pollard_rho(N, Sheet(True))
    return min(p, N // p)


# ───────────────────────── self-test ─────────────────────────

def selftest():
    import contextlib, io
    started, cracked = time.perf_counter(), 0
    with contextlib.redirect_stdout(io.StringIO()):
        for seed in range(3):
            random.seed(seed)
            for N in [15, 21, 35, 77, 143, 899, 2021, 3233, 8633, 1022117, 105, 1001]:
                p, _ = crack_rsa(N, quiet=True)
                assert N % p == 0 and 1 < p < N
                cracked += 1
            for bits in (24, 32, 40, 48):
                p0, q0 = random_prime(bits // 2), random_prime(bits // 2)
                if p0 == q0: continue
                p, _ = crack_rsa(p0 * q0, quiet=True)
                assert p == min(p0, q0)
                cracked += 1
        for secret in range(2, ORDER):                    # every private key on the toy curve
            assert crack_curve(quiet=True, secret=secret) == secret
            cracked += 1
        # each method on a key built to suit it, and to defeat it
        close = 1000003 * 1000033                         # primes close together: Fermat's case
        assert fermat(close, Sheet(True))[1] < 10
        smooth = 65537 * 1000003                          # 65537 − 1 = 2¹⁶: Pollard p − 1's case
        assert pollard_p_minus_1(smooth, Sheet(True))[0] == 65537
        try: fermat(3 * 1000003, Sheet(True), budget=1000); raise AssertionError("Fermat should give up")
        except OutOfBudget: pass
    for bad in [1, 14, 16, 17, 49, 1 << 70]:
        assert check_modulus(bad), bad
    print(f"self-test passed: {cracked} keys cracked and checked in {time.perf_counter() - started:.1f} s")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Classical attacks on RSA and an elliptic-curve key at toy size, with the working shown and the cost measured.")
    parser.add_argument("N", nargs="?", type=int, default=3233, help=f"RSA modulus: a product of different odd primes below 2^{MAX_BITS} (default 3233)")
    parser.add_argument("--ladder", action="store_true", help="crack keys of growing size and measure how the work grows")
    parser.add_argument("--max-bits", type=int, default=56, help="largest key on the ladder (default 56, at most 64)")
    parser.add_argument("--seconds", type=float, default=20.0, help="most time the ladder may take (default 20)")
    parser.add_argument("--seed", type=int, help="make the run repeatable")
    parser.add_argument("--quiet", action="store_true", help="print the results without the working")
    parser.add_argument("--rsa-only", action="store_true", help="skip the elliptic-curve part")
    parser.add_argument("--curve-only", action="store_true", help="skip the RSA part")
    parser.add_argument("--selftest", action="store_true", help="crack many keys and check every answer")
    args = parser.parse_args(argv)
    if args.selftest:
        selftest(); return 0
    if args.seed is not None: random.seed(args.seed)
    if args.ladder:
        if not 16 <= args.max_bits <= MAX_BITS:
            print(f"crack.py: --max-bits must be from 16 to {MAX_BITS}", file=sys.stderr); return 2
        ladder(args.max_bits, args.seconds, args.quiet); return 0
    try:
        if not args.curve_only:
            problem = check_modulus(args.N)
            if problem:
                print(f"crack.py: {problem}", file=sys.stderr); return 2
            crack_rsa(args.N, args.quiet)
        if not args.rsa_only:
            crack_curve(args.quiet)
    except KeyboardInterrupt:
        print("\nstopped by you"); return 130
    print("\nThese keys fell because they are tiny. Run  crack.py --ladder  to measure the wall real keys stand behind,")
    print("and  break_demo.py  for the attack that wall does not stop.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
