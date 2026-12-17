// node test/rating.test.mjs — checks the Glicko-2 engine against Glickman's worked example and NextMove's own rules.
import assert from 'node:assert/strict';
import '../app/rating.js';
const R = globalThis.NMRating;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b} ± ${tol}`);

// 1. The example in Glickman's "Example of the Glicko-2 system" (2012): 1500 ±200 plays 1400 ±30 (win), 1550 ±100 (loss), 1700 ±300 (loss)
const ex = R.rate({ r: 1500, rd: 200, vol: 0.06, n: 0, t: 0 }, [{ r: 1400, rd: 30, s: 1 }, { r: 1550, rd: 100, s: 0 }, { r: 1700, rd: 300, s: 0 }], 0, false);
near(ex.r, 1464.06, 0.05, 'example rating');
near(ex.rd, 151.52, 0.05, 'example deviation');
near(ex.vol, 0.05999, 0.00001, 'example volatility');

// 2. New players move a lot, settled players move a little
const newWin = R.rate(R.fresh(800), [{ r: 800, rd: 60, s: 1 }], 1, false).r - 800;
const setWin = R.rate({ r: 1200, rd: 55, vol: 0.06, n: 100, t: 1 }, [{ r: 1200, rd: 60, s: 1 }], 1, false).r - 1200;
assert.ok(newWin > 80 && newWin < 260, `new player win moves ${newWin.toFixed(1)}`);
assert.ok(setWin > 4 && setWin < 16, `settled player win moves ${setWin.toFixed(1)}`);

// 3. Deviation grows with time away and is capped
const p = { r: 1200, rd: 60, vol: 0.06, n: 50, t: 1 };
const day = 864e5;
assert.equal(R.rdNow(p, 1), 60);
assert.ok(R.rdNow(p, 28 * day) > 75 && R.rdNow(p, 28 * day) < 100, '4 weeks away');
assert.ok(R.rdNow(p, 70 * day) > R.PROV_RD, '10 weeks away is provisional again');
assert.equal(R.rdNow(p, 3650 * day), R.RD_MAX);
assert.equal(R.fmt({ r: 1240, rd: 80, vol: .06, n: 9, t: Date.now() }), '1240');
assert.equal(R.fmt({ r: 1240, rd: 200, vol: .06, n: 1, t: Date.now() }), '1240?');
assert.equal(R.fmt({ r: 1240, rd: 80, vol: .06, n: 9, t: Date.now() }, { pm: true }), '1240 ±80');

// 4. apply() writes into the object, rounds, keeps other fields
const puz = { r: 1000, hist: [1, 2], done: { a: 1 } };
const d = R.apply(puz, [{ r: 1100, rd: 75, s: 1 }], 1000);
assert.equal(puz.hist.length, 2); assert.equal(puz.n, 1); assert.equal(puz.r, 1000 + d); assert.ok(Number.isInteger(puz.r)); assert.ok(d > 0);

// 5. Placement weight fades 40% → 0 by game 6
assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(n => +R.placeWeight(n).toFixed(2)), [0.4, 0.32, 0.24, 0.16, 0.08, 0, 0]);
const q = { r: 900 }; assert.equal(R.place(q, 1400, 0), 200); assert.equal(q.r, 1100);
const q2 = { r: 900 }; assert.equal(R.place(q2, 1400, 5), 0);

// 6. Pools, like chess.com: under 3 minutes bullet, under 10 blitz, else rapid
assert.deepEqual(['1+0', '3+2', '5+3', '10+0', '15+10', '2+1', 'none'].map(R.pool), ['bullet', 'blitz', 'blitz', 'rapid', 'rapid', 'bullet', 'daily']);

// 7. Lichess → chess.com scale
assert.ok(R.fromLichess(1500) >= 1150 && R.fromLichess(1500) <= 1300);
assert.ok(R.fromLichess(2400) <= 2400 && R.fromLichess(2400) >= 2100);
assert.ok(R.fromLichess(900) >= 100 && R.fromLichess(900) < 900);

// 8. A long run converges: a true-1400 player starting at 800 lands near 1400
let s = R.fresh(800); let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 60; i++) { const opp = 1000 + rnd() * 800; s = { ...s, ...R.rate(s, [{ r: opp, rd: 60, s: rnd() < R.expected(1400, opp) ? 1 : 0 }], i * 3600e3) }; }
near(s.r, 1400, 160, 'converges after 60 games'); assert.ok(s.rd < 80, `rd after 60 games ${s.rd}`);

console.log('rating tests passed', { newWin: newWin.toFixed(1), setWin: setWin.toFixed(1), after60: Math.round(s.r), rd60: s.rd.toFixed(1) });
