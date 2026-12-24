#!/usr/bin/env python3
# SPDX-License-Identifier: CC0-1.0
"""break_demo.py: how Shor's algorithm breaks RSA and elliptic-curve signatures, at toy size,
with every step of the working printed.

This program SIMULATES the quantum step on an ordinary computer. A simulation pays the
exponential cost that a quantum computer avoids, so it only works on tiny keys. Real keys are
2048 bits (RSA) and 256 bits (curves). The arithmetic after the measurement is the same at
every size.

  python3 break_demo.py                 # RSA N = 3233 (the textbook key), then the toy curve
  python3 break_demo.py 143             # another modulus: a product of two different odd primes
  python3 break_demo.py 143 --seed 7    # the same run every time
  python3 break_demo.py --quiet         # results only, without the working
  python3 break_demo.py --selftest      # break many keys and check every answer
  python3 break_demo.py 143 --compare   # then crack the same key the ordinary way (crack.py) and compare

Two simulators stand in for the quantum computer, and the program says which one it used:

  state vector   For N below 256. It writes down all Q = 2^t amplitudes and runs a real Fourier
                 transform over them, as the browser version does. Nothing about the answer is
                 assumed. Memory and time double with every qubit, which is the whole lesson.
  closed form    For larger N. It finds the period by brute force and then draws the measurement
                 from the exact formula for the transform's output. Same distribution, far less
                 memory, but it leans on the brute-force loop a quantum computer never runs.

The companion file crack.py holds the ordinary-computer attacks and measures the wall they hit.

No dependencies. The browser version, with sliders and pictures: https://cypherpunk.pythai.net/icebreaker/
Part of https://cypherpunk.pythai.net/
"""
import argparse, cmath, hashlib, math, random, sys, time

STATE_VECTOR_MAX_BITS = 8        # N below 2^8: 16 qubits, 65,536 amplitudes, about a second in pure Python
MAX_N = 1 << 20                  # above this the brute-force stand-in for the quantum step gets slow

SUPERSCRIPT = str.maketrans("0123456789", "⁰¹²³⁴⁵⁶⁷⁸⁹")
def sup(n): return str(n).translate(SUPERSCRIPT)


class Sheet:
    """The printed working: numbered steps, each a label and the arithmetic with the real numbers in it."""
    def __init__(self, quiet): self.quiet, self.n = quiet, 0
    def title(self, text):
        print(f"\n{text}\n{'─' * len(text)}")
    def step(self, label, *lines):
        if self.quiet: return
        self.n += 1
        print(f"{self.n:>3}  {label.upper()}")
        for line in lines: print(f"     {line}")
    def result(self, text):          # printed even with --quiet
        print(f"\n  →  {text}")


# ───────────────────────── small number theory ─────────────────────────

def euclid(a, b):
    """gcd(a, b) and the steps of Euclid's algorithm, written out."""
    steps = []
    while b:
        steps.append(f"{a} = {a // b}×{b} + {a % b}")
        a, b = b, a % b
    return a, ";  ".join(steps[:6]) + (";  …" if len(steps) > 6 else "")

def smallest_factor(n):
    if n % 2 == 0: return 2
    d = 3
    while d * d <= n:
        if n % d == 0: return d
        d += 2
    return n

def euler_phi(n):
    """Euler's φ by trial division. Only the key owner and the finished attack may call this."""
    phi = n
    while n > 1:
        p = smallest_factor(n)
        phi = phi // p * (p - 1)
        while n % p == 0: n //= p
    return phi

def check_modulus(N):
    """Shor's reduction needs an odd N with two different prime factors. Say plainly what is wrong otherwise."""
    if N < 15: return "N must be at least 15 (3 × 5 is the smallest key of this kind)"
    if N >= MAX_N: return f"N must be below {MAX_N:,}: this is a simulation and pays the exponential cost"
    if N % 2 == 0: return "N is even, so 2 is a factor and no attack is needed"
    p = smallest_factor(N)
    if p == N: return "N is prime, so it is not an RSA modulus"
    q = N
    while q % p == 0: q //= p
    if q == 1: return f"N is a power of {p}; RSA needs two different primes (and a root finds this one)"
    n = N
    while n > 1:                                # a repeated prime breaks RSA's own arithmetic, so such an N is not a key
        f = smallest_factor(n); n //= f
        if n % f == 0: return f"N contains {f} twice; an RSA modulus is a product of different primes"
    return None


# ───────────────────────── Part 1: RSA, by period finding ─────────────────────────

def owner_makes_key(N, e_wanted):
    """The key owner's side. Only the owner knows the primes; the attacker is given N and e alone.
    The private exponent is returned so the attacker's answer can be checked at the end."""
    phi = euler_phi(N)
    e = next(c for c in [e_wanted, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47] if 1 < c < phi and math.gcd(c, phi) == 1)
    return e, pow(e, -1, phi)


def fft(a):
    """In-place radix-2 Fourier transform of a list of complex numbers (length a power of two)."""
    n = len(a)
    j = 0
    for i in range(1, n):                       # bit-reversal permutation
        bit = n >> 1
        while j & bit: j ^= bit; bit >>= 1
        j |= bit
        if i < j: a[i], a[j] = a[j], a[i]
    half = 1
    while half < n:                             # one pass per qubit
        twiddle = [cmath.exp(1j * math.pi * k / half) for k in range(half)]
        for start in range(0, n, 2 * half):
            for k in range(half):
                b = a[start + k + half] * twiddle[k]
                a[start + k + half] = a[start + k] - b
                a[start + k] += b
        half *= 2


def measure_state_vector(a, N, t, sheet):
    """One run of the circuit, simulated in full: every amplitude is written down.

    1. Register 1 holds every x from 0 to Q-1 at once; register 2 holds a^x mod N beside it.
    2. Register 2 is measured. Only the x that give that value survive: a comb with spacing r.
    3. A Fourier transform over register 1 turns the comb into sharp peaks at multiples of Q/r.
    4. Register 1 is measured: the reading y lands on a peak.
    The period r is never computed here. It comes out of y afterwards.
    """
    Q = 1 << t
    started = time.perf_counter()
    table, v = [], 1
    for _ in range(Q):                          # the simulator's cost: Q numbers, where a quantum computer uses t qubits
        table.append(v); v = v * a % N
    seen = table[random.randrange(Q)]
    survivors = [x for x in range(Q) if table[x] == seen]
    state = [0j] * Q
    for x in survivors: state[x] = 1 + 0j
    fft(state)
    norm = Q * len(survivors)
    y = random.choices(range(Q), [abs(z) ** 2 / norm for z in state])[0]
    took = time.perf_counter() - started
    sheet.step("compute beside it",
               f"|ψ⟩ = 1/√Q · Σₓ |x⟩ |{a}ˣ mod {N}⟩",
               f"x = 0, 1, 2, …  →  {', '.join(map(str, table[:14]))}, …")
    sheet.step("look at the answer",
               f"the second register reads {seen}. Only the x that give {seen} survive:",
               f"x = {survivors[0]}, {survivors[1]}, {survivors[2]}, …   ({len(survivors):,} of them, evenly spaced)",
               "The spacing is the rhythm, but one reading shows only one x, never the spacing.")
    sheet.step("the transform",
               f"amplitude(y) = 1/√(Q·M) · Σₖ e^(2πi·(x₀ + k·r)·y / Q),   M = {len(survivors):,}",
               "The waves add up only where y is near a multiple of Q/r, and cancel everywhere else.",
               f"{t} passes of {Q // 2:,} butterflies = {t * Q // 2:,} operations over {Q:,} amplitudes",
               f"simulated in full (state vector) in {took:.2f} s")
    return y


def measure_closed_form(a, N, t, sheet):
    """One run of the circuit, simulated by its exact output distribution.

    The comb left after measuring a^x mod N is x0, x0+r, x0+2r, …  Its Fourier transform is a
    geometric sum with a closed form, so the probability of each reading y can be written down:

        P(y) = sin²(π·M·r·y/Q) / (Q·M·sin²(π·r·y/Q))        M = number of teeth

    To use it the simulator must know r, and it finds r by brute force (the loop below).
    That loop is the exponential part. The quantum computer never runs it.
    """
    Q = 1 << t
    r, v = 1, a % N
    while v != 1:                               # brute force: the step a quantum computer skips
        v, r = v * a % N, r + 1
    x0 = random.randrange(r)                    # which comb the measurement of a^x mod N left behind
    M = (Q - 1 - x0) // r + 1                   # number of teeth in the comb
    # Almost all the probability sits within a few steps of the r peaks, so only ±64 around each
    # peak is evaluated; the tail left out is about 0.3% of the total.
    ys, ps = [], []
    for j in range(r):
        centre = round(j * Q / r)
        for y in range(centre - 64, centre + 65):
            y %= Q
            s = math.sin(math.pi * r * y / Q)
            p = M / Q if abs(s) < 1e-12 else math.sin(math.pi * M * r * y / Q) ** 2 / (Q * M * s * s)
            ys.append(y); ps.append(p)
    sheet.step("compute, look, transform",
               f"|ψ⟩ = 1/√Q · Σₓ |x⟩ |{a}ˣ mod {N}⟩ ; measuring the second register leaves x = {x0}, {x0 + r}, {x0 + 2 * r}, …",
               f"P(y) = sin²(π·M·r·y/Q) / (Q·M·sin²(π·r·y/Q)),   M = {M:,} teeth",
               f"simulated by this formula (closed form): a full state vector would need {Q:,} amplitudes,",
               f"about {Q * 16 / 2**30:,.2f} GB at 16 bytes each. Run a key below {1 << STATE_VECTOR_MAX_BITS} to see the full simulation.")
    return random.choices(ys, ps)[0]


def period_from_measurement(y, Q, a, N):
    """Classical post-processing: y/Q is close to j/r, so the continued fraction of y/Q reveals r.
    Returns (r, the fractions tried, the multiple used); r is 0 when this reading was useless."""
    n, d, h0, h1, k0, k1, trail = y, Q, 0, 1, 1, 0, []
    while d:
        q = n // d
        n, d = d, n - q * d
        h0, h1, k0, k1 = h1, q * h1 + h0, k1, q * k1 + k0
        if k1 >= N: break
        trail.append(f"{h1}/{k1}")
        for m in range(1, 9):                   # j and r may share a factor; try small multiples
            if k1 * m > 1 and pow(a, k1 * m, N) == 1:
                return k1 * m, trail, m
    return 0, trail, 0


def break_rsa(N=3233, e_wanted=17, quiet=False):
    """Recover the private key of (N, e) from the public key alone, and forge a signature with it."""
    e, d_owner = owner_makes_key(N, e_wanted)
    print(f"\nRSA public key: N = {N}, e = {e}\n{'─' * 40}")
    t = 2 * N.bit_length()
    Q = 1 << t
    full = N.bit_length() <= STATE_VECTOR_MAX_BITS
    readings = 0
    while True:
        a = random.randrange(2, N - 1)
        g, steps = euclid(N, a)
        if g != 1:
            continue                            # a lucky guess would already be a factor; draw again to show the real method
        readings += 1
        sheet = Sheet(True)                     # the working of a useless reading is not kept: only the last run is shown
        log = []
        sheet.step = lambda label, *lines, _log=log: _log.append((label, lines))
        sheet.step("the key", f"N = {N}, e = {e}. Nothing else is given to the attacker.")
        sheet.step("pick a base", f"a = {a}.  {steps}  →  gcd(a, N) = 1 ✓")
        sheet.step("the register", f"t = 2 × ⌈log₂ N⌉ = {t} qubits, so Q = 2{sup(t)} = {Q:,} ≥ N² = {N * N:,}",
                   f"one register holds every x from 0 to {Q - 1:,} at once:  |ψ⟩ = 1/√Q · Σₓ |x⟩")
        y = (measure_state_vector if full else measure_closed_form)(a, N, t, sheet)
        r, trail, multiple = period_from_measurement(y, Q, a, N)
        if not r or r % 2:
            continue                            # useless reading or odd rhythm: run the circuit again
        half = pow(a, r // 2, N)
        if half == N - 1:
            continue                            # h = N − 1 tells nothing: run again
        p = math.gcd(half - 1, N)
        if 1 < p < N:
            break
    q = N // p
    out = Sheet(quiet)
    for label, lines in log: out.step(label, *lines)
    out.step("measure", f"y = {y:,}" + (f"   (run {readings}; the earlier runs gave a useless reading, as a real machine's sometimes do)" if readings > 1 else ""),
             f"y / Q = {y:,} / {Q:,} = {y / Q:.8f}  ≈  j / r for some whole j")
    out.step("continued fraction", f"the fractions closest to y/Q with a small denominator:  {'  →  '.join(trail)}",
             f"denominator {r // multiple}" + (f"; the fraction was in lowest terms, so try its multiples: × {multiple} = {r}" if multiple > 1 else ""),
             f"test: {a}{sup(r)} mod {N} = {pow(a, r, N)} ✓")
    out.step("the rhythm", f"r = {r}   (the peaks are Q / r = {Q / r:,.0f} apart)")
    out.step("half-way", f"h = {a}{sup(r // 2)} mod {N} = {half}.   h² ≡ 1, so N divides (h − 1)(h + 1) = {half - 1} × {half + 1}")
    out.step("the factors", f"p = gcd({half - 1}, {N}) = {p}     q = {N} ÷ {p} = {q}     check: {p} × {q} = {p * q} = N ✓")
    phi = euler_phi(N)                          # the attacker may compute this now: the factors are known
    d = pow(e, -1, phi)
    out.step("the private key", f"φ(N) = {phi}   (for two primes this is (p − 1)(q − 1))",
             f"d = e⁻¹ mod φ = {d},   because {e} × {d} = {e * d} = {e * d // phi} × {phi} + 1 ✓")
    msg = b"pay the attacker"
    h = int.from_bytes(hashlib.sha256(msg).digest(), "big") % N
    sig = pow(h, d, N)
    ok = pow(sig, e, N) == h
    out.step("forge a signature", f"message {msg.decode()!r}:  m = SHA-256(message) mod N = {h}",
             f"signature s = mᵈ mod N = {h}{sup(d)} mod {N} = {sig}")
    out.step("the public key accepts it", f"sᵉ mod N = {sig}{sup(e)} mod {N} = {pow(sig, e, N)} = m {'✓' if ok else '✗'}   The owner never signed this.")
    out.result(f"N = {p} × {q}, private exponent d = {d}, forged signature {sig} verifies: {ok}   "
               f"({readings} quantum run{'s' if readings > 1 else ''}, {'state vector' if full else 'closed form'})")
    assert ok and p * q == N and d == d_owner, "the recovered key does not match the owner's"
    break_rsa.last = (t, readings)              # for --compare
    return p, q, d


# ──────────────── Part 2: elliptic curves, by the two-dimensional period ────────────────
# The curve is y² = x³ + 7, the same equation as Bitcoin's secp256k1, over the field of
# 163 elements in place of a 256-bit prime. Its group has prime order 139.

P_FIELD, ORDER, G = 163, 139, (2, 34)


def ec_add(A, B):
    if A is None: return B
    if B is None: return A
    (x1, y1), (x2, y2) = A, B
    if x1 == x2 and (y1 + y2) % P_FIELD == 0:
        return None
    m = (3 * x1 * x1 * pow(2 * y1, -1, P_FIELD) if A == B else (y2 - y1) * pow(x2 - x1, -1, P_FIELD)) % P_FIELD
    x3 = (m * m - x1 - x2) % P_FIELD
    return x3, (m * (x1 - x3) - y1) % P_FIELD


def ec_mul(k, A):
    R = None
    while k:
        if k & 1: R = ec_add(R, A)
        A, k = ec_add(A, A), k >> 1
    return R


def quantum_dlog_measurement(Qpub):
    """Simulate one run of Shor's discrete-logarithm circuit, in full, and return what it measured.

    The circuit computes f(a, b) = a·G + b·Qpub for every pair (a, b) at once. Because
    Qpub = k·G, f(a, b) = (a + b·k)·G: it repeats along the direction (k, -1), and that hidden
    direction is the private key. Measuring f leaves the pairs that share one value; a
    two-dimensional Fourier transform then gives a pair (c, d) with d = c·k mod n.

    The simulator builds the whole table from the PUBLIC points only, then does the Fourier
    sum number by number. It never reads k. The table is the exponential part.
    """
    n = ORDER
    aG, bQ = [None], [None]
    for _ in range(n - 1):
        aG.append(ec_add(aG[-1], G)); bQ.append(ec_add(bQ[-1], Qpub))
    seen = ec_add(aG[random.randrange(n)], bQ[random.randrange(n)])      # the measured value of f
    pairs = [(a, b) for a in range(n) for b in range(n) if ec_add(aG[a], bQ[b]) == seen]
    w = [cmath.exp(2j * math.pi * t / n) for t in range(n)]
    cds, ps = [], []
    for c in range(n):
        for d in range(n):
            amp = sum(w[(a * c + b * d) % n] for a, b in pairs)
            cds.append((c, d)); ps.append(abs(amp) ** 2)
    bright = sum(1 for p in ps if p > 1e-6)
    return random.choices(cds, ps)[0], seen, pairs, bright


def ecdsa_sign(h, k):
    while True:
        j = random.randrange(1, ORDER)
        r = ec_mul(j, G)[0] % ORDER
        s = pow(j, -1, ORDER) * (h + r * k) % ORDER
        if r and s:
            return r, s


def ecdsa_verify(h, sig, Qpub):
    r, s = sig
    u = pow(s, -1, ORDER)
    R = ec_add(ec_mul(h * u % ORDER, G), ec_mul(r * u % ORDER, Qpub))
    return R is not None and R[0] % ORDER == r


def break_ecdsa(quiet=False):
    """Recover an ECDSA private key from its public key alone, and forge a signature with it."""
    sheet = Sheet(quiet)
    n = ORDER
    secret = random.randrange(2, n)                 # the owner's private key
    Qpub = ec_mul(secret, G)                        # everything below uses only this
    sheet.title(f"Elliptic curve y² = x³ + 7 over F_{P_FIELD}: public key Q = {Qpub}")
    sheet.step("the curve", f"y² = x³ + 7 (mod {P_FIELD}).  It has n = {n} points that G = {G} can reach by hopping.")
    sheet.step("the key", f"public key Q = k·G = {Qpub}.   k is the private key: the number of hops.", "The attacker sees only Q.")
    sheet.step("the trick", "f(a, b) = a·G + b·Q = (a + b·k)·G",
               f"It gives the same point whenever a + b·k is the same (mod {n}),", "so equal answers lie on a line whose slope is set by k.")
    readings = 0
    while True:
        readings += 1
        (c, d), seen, pairs, bright = quantum_dlog_measurement(Qpub)
        if c:                                       # c = 0 has no inverse: measure again
            break
    sheet.step("look at the answer", f"f reads {seen if seen else '∞'}.  {len(pairs)} pairs (a, b) survive, for example {pairs[0]}, {pairs[1]}, {pairs[2]}, …")
    sheet.step("the transform", f"amplitude(c, d) = Σ e^(2πi·(a·c + b·d) / {n}) over those pairs",
               f"It is non-zero only where d ≡ c·k (mod {n}): {bright} bright dots out of {n * n:,}")
    sheet.step("measure", f"one bright dot: (c, d) = ({c}, {d})" + (f"   (run {readings})" if readings > 1 else ""))
    inverse = pow(c, -1, n)
    k = d * inverse % n
    sheet.step("the private key", f"k = d × c⁻¹ mod {n}.   c⁻¹ = {inverse}, because {c} × {inverse} = {c * inverse} = {c * inverse // n} × {n} + 1",
               f"k = {d} × {inverse} mod {n} = {k}")
    sheet.step("check", f"{k} hops from G lands on {ec_mul(k, G)} = Q {'✓' if ec_mul(k, G) == Qpub else '✗'}")
    msg = b"send all coins to the attacker"
    h = int.from_bytes(hashlib.sha256(msg).digest(), "big") % n
    sig = ecdsa_sign(h, k)
    ok = ecdsa_verify(h, sig, Qpub)
    sheet.step("forge a signature", f"message {msg.decode()!r}:  ECDSA signature (r, s) = {sig}",
               f"it verifies with the public key: {ok}   The owner never signed this.")
    sheet.result(f"private key k = {k}, forged ECDSA signature {sig} verifies: {ok}")
    assert ok and k == secret, "the recovered key does not match the owner's"
    return k


# ───────────────────────── the same key, the ordinary way ─────────────────────────

def compare_with_classical(N, t, readings):
    """Crack the same key with crack.py's ordinary-computer methods and set the costs side by side.
    crack.py is a separate file beside this one; without it this step says so and is skipped."""
    try:
        import crack
    except ImportError:
        print("\n--compare needs crack.py beside this file: https://cypherpunk.pythai.net/crack.py"); return
    import contextlib, io
    with contextlib.redirect_stdout(io.StringIO()):
        _, rows = crack.crack_rsa(N, quiet=True)
    bits = N.bit_length()
    print(f"\nThe same key, both ways (N = {N}, {bits} bits)\n{'─' * 46}")
    for name, steps, took, _ in rows:
        print(f"  {name:<24} {steps:>16}   {took:>10}")
    print(f"  {'Shor (simulated here)':<24} {readings:>10} run{'s' if readings > 1 else ' '}    of a {t}-qubit register")
    print(f"""
  At this size the ordinary methods win easily: the key is a toy.
  What matters is how each cost GROWS with the key:
     trial division   doubles every 2 bits      2048 bits: about 2¹⁰²³ divisions
     Pollard rho      doubles every 4 bits      2048 bits: about 2⁵¹² steps
     Shor             grows like bits³          2048 bits: billions of gates, on a machine not yet built
  Measure the first two on this computer:  python3 crack.py --ladder""")


# ───────────────────────── self-test ─────────────────────────

def selftest():
    """Break many keys and check every answer. The asserts inside break_rsa and break_ecdsa compare
    the recovered private key with the owner's, and the forged signature with the public key."""
    import contextlib, io
    moduli = [15, 21, 33, 35, 51, 77, 91, 143, 187, 221, 899, 2021, 3233, 8633, 10403, 105, 1001]
    started, broken = time.perf_counter(), 0
    for seed in range(3):
        random.seed(seed)
        for N in moduli:
            with contextlib.redirect_stdout(io.StringIO()):
                p, q, _ = break_rsa(N, quiet=True)
            assert p * q == N and 1 < p < N
            broken += 1
    for seed in range(5):
        random.seed(seed)
        with contextlib.redirect_stdout(io.StringIO()):
            break_ecdsa(quiet=True)
        broken += 1
    for bad in [1, 14, 16, 17, 49, 125, 315, MAX_N + 1]:
        assert check_modulus(bad), bad
    # the full Fourier transform against the direct sum, on a small comb
    comb = [1 + 0j if x % 6 == 2 else 0j for x in range(64)]
    direct = [sum(comb[x] * cmath.exp(2j * math.pi * x * y / 64) for x in range(64)) for y in range(64)]
    fft(comb)
    assert max(abs(u - v) for u, v in zip(comb, direct)) < 1e-9
    print(f"self-test passed: {broken} keys broken and checked, transform checked, in {time.perf_counter() - started:.1f} s")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Shor's algorithm breaking RSA and an elliptic-curve key at toy size, with the working shown.")
    parser.add_argument("N", nargs="?", type=int, default=3233, help="RSA modulus: a product of two different odd primes (default 3233)")
    parser.add_argument("-e", type=int, default=17, help="public exponent to prefer (default 17; another is chosen if it does not fit N)")
    parser.add_argument("--seed", type=int, help="make the run repeatable")
    parser.add_argument("--quiet", action="store_true", help="print the results without the working")
    parser.add_argument("--rsa-only", action="store_true", help="skip the elliptic-curve part")
    parser.add_argument("--curve-only", action="store_true", help="skip the RSA part")
    parser.add_argument("--selftest", action="store_true", help="break many keys and check every answer")
    parser.add_argument("--compare", action="store_true", help="also crack the same key the ordinary way (needs crack.py) and compare the costs")
    args = parser.parse_args(argv)
    if args.selftest:
        selftest(); return 0
    if args.seed is not None:
        random.seed(args.seed)
    if not args.curve_only:
        problem = check_modulus(args.N)
        if problem:
            print(f"break_demo.py: {problem}", file=sys.stderr); return 2
        break_rsa(args.N, args.e, args.quiet)
        if args.compare: compare_with_classical(args.N, *break_rsa.last)
    if not args.rsa_only:
        break_ecdsa(args.quiet)
    print("\nThe private keys were recovered from public information alone.")
    print("At real sizes the simulator's tables are impossible to write down. Shor's circuit replaces them.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
