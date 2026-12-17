// End-to-end check of server-judged rated games against `wrangler dev` (default http://localhost:8787).
// node test/online-rated.test.mjs [base]
import assert from 'node:assert/strict';
import '../app/chess.js';
const Chess = globalThis.Chess;
const BASE = process.argv[2] || 'http://localhost:8787';
const WS = BASE.replace(/^http/, 'ws');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = Math.random().toString(36).slice(2, 7);

async function api(path, opts = {}, tok) {
  const r = await fetch(BASE + '/api' + path, { ...opts, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) } });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(path + ': ' + (d.error || r.status)); return d;
}
const signup = async name => (await api('/signup', { method: 'POST', body: JSON.stringify({ username: name, password: 'testpass123' }) })).token;

function socket(url) {
  const ws = new WebSocket(url); const inbox = [];
  ws.onmessage = e => inbox.push(JSON.parse(e.data));
  const open = new Promise(r => ws.onopen = r);
  const wait = async (pred, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; await sleep(30); } throw new Error('timed out waiting'); };
  return { ws, inbox, open, wait, send: o => ws.send(JSON.stringify(o)) };
}
async function seek(tok, name, tc, r) {
  const s = socket(WS + '/api/lobby'); await s.open; s.send({ t: 'seek', tc, r, name, tok }); return s;
}
// a player in a room (named 'ks-' + code, like the app): sends presence the way the app does (full PGN of what it has seen)
function player(code, tok, role, color) {
  const s = socket(WS + '/api/room/ks-' + code); const me = { s, g: new Chess(), role, color, round: 0 };
  me.ready = s.open.then(() => { if (tok) s.send({ t: 'auth', tok }); });
  me.push = (extra = {}) => s.send({ t: 'presence', p: { k: 'ks', role, name: role, r: 1000, code, round: me.round, started: true, pgn: me.g.pgn(), ply: me.g.history().length, result: '', resultText: '', t: Date.now(), ...extra } });
  return me;
}
async function play(white, black, sans, gap = 60) {
  for (const san of sans) {
    const mover = white.g.turn() === 'w' ? white : black;
    const m = mover.g.move(san); assert.ok(m, 'legal ' + san);
    (mover === white ? black : white).g.move(san);   // the other side sees it
    mover.push(); await sleep(gap);
  }
}
async function match(tA, tB, tc = '5+3', rA = 900, rB = 900) {
  const a = await seek(tA, 'A', tc, rA); await a.wait(m => m.t === 'waiting');
  const b = await seek(tB, 'B', tc, rB);
  const again = setInterval(() => b.send({ t: 'seek', tc, r: rB, name: 'B', tok: tB }), 1000);   // the app re-seeks every few seconds while the window widens
  const ma = await a.wait(m => m.t === 'match', 20000), mb = await b.wait(m => m.t === 'match', 20000); clearInterval(again);
  a.ws.close(); b.ws.close();
  assert.equal(ma.code, mb.code);
  const host = player(ma.code, tA, 'host', ma.color), guest = player(mb.code, tB, 'guest', mb.color);
  await Promise.all([host.ready, guest.ready]); await sleep(150);
  const W = host.color === 'w' ? host : guest, B = W === host ? guest : host;
  return { ma, mb, host, guest, W, B };
}
const rated = p => p.s.wait(m => m.t === 'emit' && m.topic === 'rated', 10000).then(m => m.data);

const tA = await signup('ta' + rnd), tB = await signup('tb' + rnd);

// 1. Scholar's mate: the server sees the mate itself and rates both players
{
  const { ma, W, B } = await match(tA, tB);
  assert.equal(ma.rated, true, 'both signed in → rated');
  await play(W, B, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
  const [dw, db] = await Promise.all([rated(W), rated(B)]);
  assert.equal(dw.result, '1-0'); assert.equal(dw.reason, 'checkmate'); assert.equal(dw.pool, 'blitz');
  assert.ok(dw.you.d > 0 && db.you.d < 0, `winner up ${dw.you.d}, loser down ${db.you.d}`);
  assert.equal(dw.you.n, 1); assert.ok(dw.you.prov);
  console.log('1 checkmate ok', { white: dw.you, black: db.you });
  W.s.ws.close(); B.s.ws.close();
}

// 2. A player can't claim a win the board doesn't show; resigning their own game is accepted
{
  const { W, B } = await match(tA, tB);
  await play(W, B, ['d4', 'd5', 'c4']);
  W.push({ result: '1-0', resultText: 'Black resigned' });   // White claims Black resigned: ignored
  await sleep(600);
  assert.ok(!W.s.inbox.some(m => m.topic === 'rated'), 'fake win claim was ignored');
  B.push({ result: '1-0', resultText: 'Black resigned' });   // Black really resigns
  const d = await rated(W); assert.equal(d.reason, 'resign'); assert.equal(d.result, '1-0');
  console.log('2 fake claim ignored, real resignation rated ok', d.you);
  W.s.ws.close(); B.s.ws.close();
}

// 3. A player can't move for the opponent
{
  const { W, B } = await match(tA, tB);
  await play(W, B, ['e4']);
  W.g.move('e5'); W.push();   // White sends a move for Black
  await sleep(400);
  B.g.move('e5'); B.g.undo(); // (Black hasn't played it)
  W.push({ result: '0-1', resultText: 'White resigned' });   // White resigns with a PGN that includes the fake Black move
  const d = await rated(B);   // only White's own e4 was recorded, so the resignation comes at move 1: aborted
  assert.equal(d.result, '0-1'); assert.equal(d.aborted, true, 'the fake Black move was not recorded');
  console.log('3 moves for the opponent ignored ok');
  W.s.ws.close(); B.s.ws.close();
}

// 4. Abort rule: resigning before move 2 doesn't count
{
  const { W, B } = await match(tA, tB);
  W.push({ result: '0-1', resultText: 'White resigned · game aborted, no rating change' });
  const d = await rated(W); assert.equal(d.aborted, true);
  console.log('4 abort ok');
  W.s.ws.close(); B.s.ws.close();
}

// 5. Repeat-opponent cap: the 4th game against the same player today gives half
{
  const { W, B } = await match(tA, tB);
  await play(W, B, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
  const d = await rated(W); assert.equal(d.capped, false, '3rd game today is not capped');
  W.s.ws.close(); B.s.ws.close();
}
{
  const { W, B } = await match(tA, tB);
  await play(W, B, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
  const d = await rated(W); assert.equal(d.capped, true, 'capped after 3 games today');
  console.log('5 repeat cap ok', d.you);
  W.s.ws.close(); B.s.ws.close();
}

// 6. Guests play unrated
{
  const a = await seek(null, 'GuestA', '3+2', 900); await a.wait(m => m.t === 'waiting');
  const b = await seek(tA, 'X', '3+2', 900);
  const again = setInterval(() => b.send({ t: 'seek', tc: '3+2', r: 900, name: 'X', tok: tA }), 1000);
  const mb = await b.wait(m => m.t === 'match', 30000); clearInterval(again); assert.equal(mb.rated, false); assert.equal(mb.opp.guest, true);
  a.ws.close(); b.ws.close();
  console.log('6 guest unrated ok');
}

// 7. Server clock: a player who walks away loses on time (1+0, so about a minute plus grace)
if (process.env.SLOW) {
  const { W, B } = await match(tA, tB, '1+0');
  await play(W, B, ['e4', 'e5', 'Nf3']);
  B.s.ws.close();   // Black disappears
  const d = await rated(W).catch(() => null) || await W.s.wait(m => m.topic === 'rated', 75000).then(m => m.data);
  assert.equal(d.reason, 'timeout'); assert.equal(d.result, '1-0');
  console.log('7 server flag ok', d.you);
}

// 8. Ratings show up on /api/me, /api/ratings and the profile
const me = await api('/me', {}, tA); assert.ok(me.user.ratings.blitz && me.user.ratings.blitz.n >= 4);
const hist = await api('/ratings', {}, tA); assert.ok(hist.hist.blitz.length >= 4);
const prof = await api('/u/ta' + rnd); assert.ok(prof.ratings.blitz); assert.equal(prof.headline, 'blitz');
console.log('8 me/ratings/profile ok', me.user.ratings, prof.headline);
console.log('online rated tests passed');
process.exit(0);
