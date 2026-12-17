/* NextMove Rating — Glicko-2 (Glickman 2012), shared by the browser and the server.
   A rating is { r, rd, vol, n, t }: the number, how sure we are of it (deviation), how steady the
   player is (volatility), games counted, and when it last changed. Every game is its own rating period,
   so the number moves right after the game. Time away widens the deviation, so the first games back
   move it faster. */
(() => {
  const SCALE = 173.7178, TAU = 0.5, EPS = 1e-6;
  const START = 800, RD_START = 300, RD_MIN = 45, RD_MAX = 350, VOL = 0.06;
  const PROV_RD = 110;          // above this the rating shows a "?" and counts as provisional
  const DAY = 864e5, DECAY = 150; // deviation² added per day away: a settled 60 becomes provisional after about 8 weeks
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

  const fresh = (r = START, rd = RD_START) => ({ r: Math.round(r), rd, vol: VOL, n: 0, t: 0 });
  // older saves: a plain Elo number becomes the starting point with a wide ±
  const ensure = (p, rd = 300) => {
    if (!p || !isFinite(p.r)) return fresh();
    if (!isFinite(p.rd)) p.rd = rd;
    if (!isFinite(p.vol)) p.vol = VOL;
    if (!isFinite(p.n)) p.n = 0;
    if (!isFinite(p.t)) p.t = 0;
    return p;
  };
  // the deviation a rating has now, after time away
  const rdNow = (p, now = Date.now()) => {
    const days = p.t ? Math.max(0, (now - p.t) / DAY) : 0;
    return clamp(Math.sqrt(p.rd * p.rd + DECAY * days), RD_MIN, RD_MAX);
  };

  const g = phi => 1 / Math.sqrt(1 + 3 * phi * phi / (Math.PI * Math.PI));
  const E = (mu, muj, phij) => 1 / (1 + Math.exp(-g(phij) * (mu - muj)));

  /* One rating period. opps: [{ r, rd, s }] with s = 1 win, 0.5 draw, 0 loss.
     Returns a new { r, rd, vol, n, t } (r unrounded). */
  function rate(p, opps, now = Date.now(), decay = true) {
    const rd0 = decay ? rdNow(p, now) : p.rd;
    const mu = (p.r - 1500) / SCALE, phi = rd0 / SCALE, sig = p.vol || VOL;
    if (!opps || !opps.length) return { r: p.r, rd: Math.min(RD_MAX, Math.sqrt(rd0 * rd0 + (sig * SCALE) ** 2)), vol: sig, n: p.n || 0, t: p.t };
    let vInv = 0, sum = 0;
    for (const o of opps) {
      const muj = (o.r - 1500) / SCALE, phij = (o.rd ?? 60) / SCALE, gj = g(phij), e = E(mu, muj, phij);
      vInv += gj * gj * e * (1 - e); sum += gj * (o.s - e);
    }
    const v = 1 / vInv, delta = v * sum;
    // new volatility (Illinois algorithm, step 5 of the paper)
    const a = Math.log(sig * sig), d2 = delta * delta, ph2 = phi * phi;
    const f = x => { const ex = Math.exp(x); return ex * (d2 - ph2 - v - ex) / (2 * (ph2 + v + ex) ** 2) - (x - a) / (TAU * TAU); };
    let A = a, B;
    if (d2 > ph2 + v) B = Math.log(d2 - ph2 - v);
    else { let k = 1; while (f(a - k * TAU) < 0) k++; B = a - k * TAU; }
    let fA = f(A), fB = f(B), guard = 0;
    while (Math.abs(B - A) > EPS && guard++ < 100) {
      const C = A + (A - B) * fA / (fB - fA), fC = f(C);
      if (fC * fB <= 0) { A = B; fA = fB; } else fA /= 2;
      B = C; fB = fC;
    }
    const sig2 = Math.exp(A / 2);
    const phiStar = Math.sqrt(ph2 + sig2 * sig2);
    const phi2 = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
    const mu2 = mu + phi2 * phi2 * sum;
    return { r: mu2 * SCALE + 1500, rd: clamp(phi2 * SCALE, RD_MIN, RD_MAX), vol: sig2, n: (p.n || 0) + opps.length, t: now };
  }

  /* Rate one game and write the result into p (keeps other fields such as history). Returns the change. */
  function apply(p, opps, now = Date.now()) {
    ensure(p); const before = p.r;
    const q = rate(p, opps, now);
    p.r = clamp(Math.round(q.r), 100, 3400); p.rd = Math.round(q.rd * 10) / 10; p.vol = Math.round(q.vol * 1e6) / 1e6; p.n = q.n; p.t = q.t;
    return p.r - before;
  }

  /* Placement: in a player's first 5 games in a pool, how well they played (game rating from accuracy)
     also counts. Weight fades from 40% in game 1 to 0% by game 6. nBefore = games counted before this one. */
  const placeWeight = nBefore => nBefore >= 5 ? 0 : 0.4 * (1 - nBefore / 5);
  function place(p, gameRating, nBefore) {
    const w = placeWeight(nBefore); if (!w || !isFinite(gameRating)) return 0;
    const before = p.r; p.r = clamp(Math.round(p.r + w * (gameRating - p.r)), 100, 3400);
    return p.r - before;
  }

  const prov = (p, now) => !p || rdNow(p, now) > PROV_RD;
  // "1240?" while provisional, "1240" once settled; with pm, "1240 ±80"
  const fmt = (p, o = {}) => {
    if (!p || !isFinite(p.r)) return '–';
    const rd = Math.round(rdNow(p)), r = Math.round(p.r);
    if (o.pm) return `${r} ±${rd}`;
    return rd > PROV_RD ? `${r}?` : `${r}`;
  };
  const expected = (r, opp) => 1 / (1 + Math.pow(10, (opp - r) / 400));

  // time control → pool. Estimated length = base + 40 × increment, like chess.com.
  const TC = { '1+0': [60, 0], '3+2': [180, 2], '5+3': [300, 3], '10+0': [600, 0] };
  function pool(tc) {
    const t = TC[tc] || (/^(\d+)\+(\d+)$/.test(tc || '') ? tc.split('+').map((x, i) => i ? +x : +x * 60) : null);
    if (!t) return 'daily';
    const est = t[0] + 40 * t[1];
    return est < 180 ? 'bullet' : est < 600 ? 'blitz' : 'rapid';
  }
  const POOLS = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', daily: 'Daily', bots: 'vs Bots', puzzles: 'Puzzles' };

  // Lichess numbers run about 200–400 points higher than chess.com's at club level.
  const fromLichess = li => Math.round(clamp(Math.min(li, 1.1 * li - 457), 100, 3200));

  const api = { START, RD_START, RD_MIN, RD_MAX, PROV_RD, VOL, TAU, fresh, ensure, rdNow, rate, apply, place, placeWeight, prov, fmt, expected, pool, POOLS, fromLichess, TC };
  (typeof window !== 'undefined' ? window : globalThis).NMRating = api;
})();
