/* NextMove — Play: bots, same-device, online */
{
const { esc, $ } = K; const { S, $$ } = A;
const BOTS = [
  { id: 'milo', n: 'Milo', r: 400, bio: 'Still learning how the horse moves. Be nice.', skill: 0, depth: 1, rand: .35 },
  { id: 'ava', n: 'Ava', r: 650, bio: 'Attacks everything. Defends nothing.', skill: 0, depth: 2, rand: .15, book: true },
  { id: 'theo', n: 'Theo', r: 850, bio: 'Careful. Too careful. Hangs a piece anyway.', skill: 2, depth: 3, rand: .05 },
  { id: 'nora', n: 'Nora', r: 1050, bio: 'Plays the London every game. Every single one.', skill: 4, depth: 5, rand: .02, line: { w: 'London System', b: 'Caro-Kann: Classical' } },
  { id: 'gus', n: 'Gus', r: 1200, bio: 'Hands you a pawn on move two. It’s a trap.', skill: 6, depth: 6, gambits: true },
  { id: 'victor', n: 'Victor', r: 1350, bio: 'Trades everything, then grinds you down.', skill: 8, depth: 8, book: true },
  { id: 'iris', n: 'Iris', r: 1550, bio: 'Sicilian player. Sees the tactic before you do.', elo: 1550, depth: 10, line: { b: 'Sicilian: Najdorf' }, book: true },
  { id: 'dmitri', n: 'Dmitri', r: 1800, bio: 'Club veteran. Knows your opening better than you.', elo: 1800, depth: 12, book: true },
  { id: 'sofia', n: 'Sofia', r: 2100, bio: 'One slip and it’s over.', elo: 2100, depth: 14, book: true },
  { id: 'sf', n: 'Stockfish', r: 3000, bio: 'Full strength. Good luck.', depth: 18, icon: 'i-cpu' }];
const TCS = { none: null, '1+0': [60, 0], '3+2': [180, 2], '5+3': [300, 3], '10+0': [600, 0] };
const P = { coach: null, coachLog: [], coachAcc: [], view: null, seenN: 0, mode: 'bot', bot: 3, color: 'w', tc: 'none', open: 'auto', g: null, me: 'w', over: false, thinking: false, clocks: null, showEval: false, evalLine: null, line: null, online: null };
A.P = P;
const VALS = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const pb = A.board($('#play .bd'), {
  movable: () => !P.g || P.over || P.view != null ? null : P.mode === 'local' ? (P.thinking ? null : 'both') : (P.mode === 'online' && !P.online?.started) ? null : P.me,
  legal: sq => P.g.turn() === P.me || P.mode === 'local' ? A.legalFor(() => P.g.fen())(sq) : preDests(sq),
  onMove: (f, t, pr) => userMove(f, t, pr)
});
function botObj() { return typeof P.bot === 'string' ? (pbot(P.bot) || BOTS[3]) : BOTS[P.bot]; }
A.botName = () => botObj().n;

/* ---------- player bots: a bot that plays like a real chess.com / Lichess player ----------
   Built from their recent public games: it plays their openings (the moves they actually chose, as often as
   they chose them) and then Stockfish at their rating. Practice games: they don't change your rating. */
const pbots = () => { const s = S(); s.pbots = s.pbots || []; return s.pbots; };
const pbot = id => pbots().find(b => b.id === id);
const SITE_LBL = { chesscom: 'chess.com', lichess: 'Lichess' };
function engineFor(r) {   // Stockfish settings for a rating: the nearest ladder bot, with a real Elo limit from 1320 up
  let near = BOTS[0]; for (const b of BOTS) if (Math.abs(b.r - r) < Math.abs(near.r - r)) near = b;
  return r >= 1320 ? { elo: Math.min(3190, Math.round(r)), depth: Math.max(near.depth || 10, 10) } : { skill: near.skill ?? 0, depth: near.depth, rand: near.rand || 0 };
}
function buildPlayerBot(site, user, games, ago = 0) {
  const mine = games.filter(g => g.me && g.pgn); if (mine.length < 5) throw new Error(`Only ${mine.length} recent game${mine.length === 1 ? '' : 's'} found. A bot needs at least 5.`);
  const name = (mine[0].me === 'w' ? mine[0].white : mine[0].black) || user;
  // rating: their most-played time control, converted to chess.com's scale for Lichess
  const byTime = {}; for (const g of mine) { const t = String(g.time || 'other'); const r = +(g.me === 'w' ? g.whiteElo : g.blackElo); if (r > 0) (byTime[t] = byTime[t] || []).push(r); }
  const main = Object.keys(byTime).sort((a, b) => byTime[b].length - byTime[a].length)[0];
  let r = main ? Math.round(byTime[main].slice(0, 10).reduce((a, x) => a + x, 0) / Math.min(10, byTime[main].length)) : 1200;
  if (site === 'lichess') r = NMRating.fromLichess(r);
  r = Math.max(400, Math.min(3000, r));
  // opening book: their own moves in the first 10 moves of each game
  const book = {}; const firstW = {}, vsE4 = {}, vsD4 = {}; let nW = 0, nE4 = 0, nD4 = 0;
  for (const g of mine) {
    const c = new Chess(); if (!c.load_pgn(g.pgn.replace(/\{[^}]*\}/g, ' '), { sloppy: true })) continue;
    const h = c.history({ verbose: true }); const b = new Chess(c.header().SetUp === '1' && c.header().FEN ? c.header().FEN : undefined);
    if (b.fen() !== K.START) continue;
    h.slice(0, 20).forEach((m, i) => {
      if (m.color === g.me) { const k = K.key4(b.fen()), u = K.uciOf(m); const e = book[k] = book[k] || {}; e[u] = (e[u] || 0) + 1; }
      if (i === 0 && g.me === 'w') { firstW[m.san] = (firstW[m.san] || 0) + 1; nW++; }
      if (i === 1 && g.me === 'b') { const t = h[0].san === 'e4' ? vsE4 : h[0].san === 'd4' ? vsD4 : null; if (t) { t[m.san] = (t[m.san] || 0) + 1; h[0].san === 'e4' ? nE4++ : nD4++; } }
      b.move(m.san);
    });
  }
  const top = (o, n) => { const k = Object.keys(o).sort((a, b) => o[b] - o[a])[0]; return k ? `${k} (${Math.round(o[k] / n * 100)}%)` : null; };
  const style = [top(firstW, nW) && `opens ${top(firstW, nW)}`, top(vsE4, nE4) && `meets 1.e4 with ${top(vsE4, nE4)}`, top(vsD4, nD4) && `meets 1.d4 with ${top(vsD4, nD4)}`].filter(Boolean).join(' · ');
  // an older bot is named for the month its games come from: "landon-bot (Sep 2026)"
  const newest = mine.map(g => g.date).filter(Boolean).sort().pop(); const mon = newest ? new Date(newest + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  return { id: `pb:${site}:${name.toLowerCase()}${ago ? ':' + ago : ''}`, pb: true, site, user: name, ago, mon, n: `${name}-bot${ago && mon ? ` (${mon})` : ''}`, r, bio: style || `plays like ${name}`, games: mine.length, time: main || '', book, built: Date.now(), ...engineFor(r) };
}
// from games already loaded (scouting): build the bot and sit down to play it
A.playPlayerBot = (site, user, games) => {
  const b = buildPlayerBot(site, user, games); const list = pbots().filter(x => x.id !== b.id); list.unshift(b); S().pbots = list.slice(0, 8); K.save();
  leaveOnline(); P.mode = 'bot'; P.bot = b.id; A.go('play'); renderSetup(); A.toast(`${b.n} is ready: about ${b.r}. Press Play when you are.`);
};
async function makePlayerBot(site, user, ago = 0) {
  const r = await fetch(`/api/import?site=${site}&user=${encodeURIComponent(user)}${ago ? `&ago=${ago}` : ''}`); const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Could not load their games.');
  if (ago && !(d.games || []).length) throw new Error(`No games from ${ago === 12 ? 'a year' : ago + ' months'} ago or earlier.`);
  const b = buildPlayerBot(site, d.user || user, d.games || [], ago);
  const list = pbots().filter(x => x.id !== b.id); list.unshift(b); S().pbots = list.slice(0, 8); K.save();
  return b;
}
function renderPlayerBots() {
  const host = $('#pbSec'); if (!host) return; host.hidden = !window.NM_WEB || P.mode !== 'bot'; if (host.hidden) return;
  const s = S(); const L = s.links || {}; const me = L.chesscom ? ['chesscom', L.chesscom.user] : L.lichess ? ['lichess', L.lichess.user] : null;   // only a linked account is known to be yours
  // suggestions: you, and people you've played in imported or synced games
  const opp = []; for (const g of s.games.slice().reverse()) { if (g.src !== 'import' || !g.site || !g.me) continue; const o = g.me === 'w' ? g.black : g.white; if (o && !opp.some(x => x[1].toLowerCase() === o.toLowerCase()) && !pbot(`pb:${g.site}:${o.toLowerCase()}`)) opp.push([g.site, o]); if (opp.length >= 5) break; }
  const mine = me ? [[...me, 'You right now', 0], [...me, 'You 3 months ago', 3], [...me, 'You a year ago', 12]].filter(c => !pbot(`pb:${me[0]}:${me[1].toLowerCase()}${c[3] ? ':' + c[3] : ''}`)) : [];
  const chips = [...mine, ...opp.map(o => [...o, o[1], 0])];
  $('#pbChips').innerHTML = chips.map(c => `<button type="button" class="chip" data-pbsite="${c[0]}" data-pbuser="${esc(c[1])}" data-pbago="${c[3]}">${esc(c[2])}</button>`).join('');
  $('#pbChips').hidden = !chips.length;
  $('#pbList').innerHTML = pbots().map(b => `<div class="bot${P.bot === b.id ? ' on' : ''}" role="button" tabindex="0" data-pb="${esc(b.id)}"><span class="av" data-av="${esc(b.user)}"></span><span><b>${esc(b.n)}</b><small>${esc(b.bio)} · ${b.games} ${SITE_LBL[b.site]} games${b.ago && b.mon ? ` up to ${esc(b.mon)}` : ''}</small></span><em>${b.r}<button type="button" class="pbx" data-pbdel="${esc(b.id)}" aria-label="Remove ${esc(b.n)}">×</button></em></div>`).join('');
  $$('#pbList .av').forEach(el => A.avatar(el, el.dataset.av));
}
const pbSite = () => ($('#pbSite .on') || {}).dataset?.site || 'chesscom';
async function pbBuild(site, user, ago = +($('#pbAgo') || {}).value || 0) {
  if (!user) return; $('#pbBtn').disabled = true; $('#pbMsg').textContent = ago ? `Reading ${user}'s games from ${ago === 12 ? 'a year' : ago + ' months'} ago…` : `Reading ${user}'s recent games…`;
  try { const b = await makePlayerBot(site, user, ago); P.bot = b.id; $('#pbMsg').textContent = ''; $('#pbUser').value = ''; renderSetup(); A.toast(`${b.n} is ready: about ${b.r}, ${b.bio}.`); }
  catch (e) { $('#pbMsg').textContent = e.message; }
  finally { $('#pbBtn').disabled = false; }
}
$('#pbSite').onclick = e => { const b = e.target.closest('[data-site]'); if (!b) return; $$('#pbSite button').forEach(x => x.classList.toggle('on', x === b)); };
$('#pbForm').onsubmit = e => { e.preventDefault(); pbBuild(pbSite(), $('#pbUser').value.trim()); };
$('#pbChips').onclick = e => { const c = e.target.closest('[data-pbuser]'); if (c) pbBuild(c.dataset.pbsite, c.dataset.pbuser, +c.dataset.pbago || 0); };
$('#pbList').onclick = e => {
  const d = e.target.closest('[data-pbdel]'); if (d) { e.stopPropagation(); S().pbots = pbots().filter(b => b.id !== d.dataset.pbdel); if (P.bot === d.dataset.pbdel) P.bot = 3; K.save(); renderSetup(); return; }
  const b = e.target.closest('[data-pb]'); if (b) { P.bot = b.dataset.pb; renderSetup(); }
};
function beatenBots() { const s = S(), out = new Set(); for (const g of s.games) { if (!g.me || g.src !== 'bot') continue; const won = (g.result === '1-0' && g.me === 'w') || (g.result === '0-1' && g.me === 'b'); if (!won) continue; const id = g.bot || (BOTS.find(b => [g.white, g.black].some(n => (n || '').startsWith(b.n + ' ('))) || {}).id; if (id) out.add(id); } return out; }
// Handicap: the bot starts without a piece (queenside knight or rook, or its queen)
function handicapFen(botColor, k) {
  const rows = K.START.split(' ')[0].split('/'); const r = botColor === 'w' ? 7 : 0; const file = { n: 1, r: 0, q: 3 }[k];
  const exp = rows[r].replace(/\d/g, d => '1'.repeat(+d)).split(''); exp[file] = '1';
  rows[r] = exp.join('').replace(/1+/g, m => m.length);
  let cast = 'KQkq'; if (k === 'r') cast = cast.replace(botColor === 'w' ? 'Q' : 'q', '');
  return `${rows.join('/')} w ${cast} - 0 1`;
}
/* ---------- premoves: queue your reply while the opponent is thinking ---------- */
function preDests(sq) {
  // moves as if it were your turn on the current board; pawns may also aim diagonally at anything
  const parts = P.g.fen().split(' '); parts[1] = P.me; parts[3] = '-';
  let c; try { c = new Chess(parts.join(' ')); } catch (e) { return []; }
  const out = c.moves({ square: sq, verbose: true }).map(m => ({ to: m.to }));
  const pc = P.g.get(sq);
  if (pc && pc.type === 'p') { const f = sq.charCodeAt(0), r = +sq[1] + (P.me === 'w' ? 1 : -1); for (const df of [-1, 1]) { const ff = f + df; if (ff >= 97 && ff <= 104 && r >= 1 && r <= 8) { const t = String.fromCharCode(ff) + r; if (!out.some(o => o.to === t)) out.push({ to: t }); } } }
  return out;
}
function tryPremove() {
  const pr = P.pre; P.pre = null; if (!pr || !P.g || P.over || P.g.turn() !== P.me) { render(); return; }
  const legal = P.g.moves({ square: pr.from, verbose: true }).some(m => m.to === pr.to);
  if (!legal) { render(); return; }
  userMove(pr.from, pr.to, pr.promo);
}
pb.host.addEventListener('pointerdown', e => {
  if (!P.pre) return;
  const sq = e.target.closest('[data-sq]'); const pc = sq && P.g.get(sq.dataset.sq);
  if (e.button === 2 || !pc || pc.color !== P.me) { if (!pb.sel) { P.pre = null; render(); } }
}, true);
// touching the board while looking at an earlier move jumps back to the live position, like the big sites
pb.host.addEventListener('pointerdown', () => { if (P.g && P.view != null && !pb.drawMode) { P.view = null; render(); } }, true);
function renderSetup() {
  const beat = beatenBots(); $('#botLadder') && ($('#botLadder').textContent = `Ladder: ${beat.size} of ${BOTS.length} beaten`);
  renderPlayerBots();
  $('#bots').innerHTML = BOTS.map((b, i) => `<button class="bot${i === P.bot ? ' on' : ''}${beat.has(b.id) ? ' beaten' : ''}" data-i="${i}"><span class="av" data-av="${esc(b.n)}" data-icon="${b.icon || ''}"></span><span><b>${esc(b.n)}</b><small>${esc(b.bio)}</small></span><em>${beat.has(b.id) ? '<i class="won" title="Beaten">✓</i>' : ''}${b.r}</em></button>`).join('');
  $$('#hcapSeg button').forEach(x => x.classList.toggle('on', x.dataset.hc === (P.hcap || ''))); $('#hcapSec').hidden = P.mode !== 'bot';
  $$('#bots .av').forEach(el => A.avatar(el, el.dataset.av, el.dataset.icon, true));
  $$('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === P.mode));
  $$('#colorSeg button').forEach(b => b.classList.toggle('on', b.dataset.color === P.color));
  $$('#tcSeg button').forEach(b => b.classList.toggle('on', b.dataset.tc === P.tc));
  $('#botSec').hidden = P.mode !== 'bot'; $('#openSec').hidden = P.mode !== 'bot';
  $('#colorSec').hidden = P.mode === 'local'; $('#onlineSec').hidden = P.mode !== 'online'; $('#seekSec').hidden = !window.NM_WEB;
  if (P.mode !== 'online' && lob) stopSeek();
  $('#startSec').hidden = P.mode === 'online';
  const sel = $('#botOpen');
  if (!sel.dataset.filled && A.dataReady) {
    const lines = K.BOOKLINES.filter(l => l.moves.length >= 4);
    sel.innerHTML = `<option value="auto">Bot's usual openings</option><option value="none">No opening book</option><optgroup label="Practise an opening">${lines.map(l => `<option value="o:${esc(l.name)}">${esc(l.name)}</option>`).join('')}</optgroup><optgroup label="Practise against a gambit">${A.GAMB.filter(g => g.kind === 'gambit').map(g => `<option value="g:${esc(g.name)}">${esc(g.name)} (${g.side === 'w' ? 'White' : 'Black'})</option>`).join('')}</optgroup>`;
    sel.dataset.filled = 1;
  }
  sel.value = P.open; if (sel.dataset.filled) A.fancySelect(sel, 'Search openings and gambits');
}
$('#bots').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { P.bot = +b.dataset.i; renderSetup(); } };
$('#setup').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.mode) P.mode = b.dataset.mode; if (b.dataset.color) P.color = b.dataset.color; if (b.dataset.tc) P.tc = b.dataset.tc;
  if (b.dataset.hc != null) P.hcap = b.dataset.hc;
  if (b.dataset.mode || b.dataset.color || b.dataset.tc || b.dataset.hc != null) renderSetup();
});
$('#botOpen').onchange = e => { P.open = e.target.value; };
function names() { const n = names0(); const u = A.ui(); if (u.zen) for (const c of 'wb') n[c] = n[c].replace(/ \(\d+\)$/, ''); return n; }
const myName = () => A.ui().streamer ? 'You' : (S().name || 'You').split(',')[0].trim() || 'You';
function names0() {
  if (P.mode === 'local') return { w: 'White', b: 'Black' };
  if (P.mode === 'online') { const o = P.online || {}; const me = myName(); const them = o.oppName || 'Friend'; return P.me === 'w' ? { w: me, b: them } : { w: them, b: me }; }
  const b = botObj(), me = myName();
  return P.me === 'w' ? { w: me, b: `${b.n} (${b.r})` } : { w: `${b.n} (${b.r})`, b: me };
}
function pickLine(botColor) {
  const b = botObj();
  if (P.open.startsWith('o:')) return K.BOOKLINES.find(l => l.name === P.open.slice(2)) || null;
  if (P.open.startsWith('g:')) { const g = A.GAMB.find(x => x.name === P.open.slice(2)); return g ? { name: g.name, moves: g.moves } : null; }
  if (P.open === 'none') return null;
  if (b.gambits) { const gs = A.GAMB.filter(g => g.kind === 'gambit' && g.side === botColor); const g = gs[Math.floor(Math.random() * gs.length)]; return g ? { name: g.name, moves: g.moves } : null; }
  if (b.line && b.line[botColor]) return K.BOOKLINES.find(l => l.name === b.line[botColor]) || A.GAMB.find(l => l.name === b.line[botColor]) || null;
  return null;
}
function startGame(opts = {}) {
  saveUnfinished();
  P.pre = null; P.g = new Chess(); P.gid = A.uid(); P.hcapNow = null; P.coach = null; P.coachLog = []; P.coachAcc = []; P.eloDelta = null; P.eloBefore = null; P.placeN = null; P.placed = null; if (P.online) P.online.ratedMsg = null; P.over = false; P.result = null; P.evalLine = null; P.hint = null; P.thinking = false;
  if (P.mode === 'local') P.me = 'w';
  else if (P.mode === 'online') P.me = opts.color;
  else P.me = opts.color || (P.color === 'r' ? (Math.random() < .5 ? 'w' : 'b') : P.color);
  if (P.mode === 'bot' && P.hcap) { P.hcapNow = P.hcap; P.g = new Chess(handicapFen(P.me === 'w' ? 'b' : 'w', P.hcap)); }
  const tc = TCS[opts.tc || P.tc]; P.clocks = tc ? { w: tc[0] * 1000, b: tc[0] * 1000, inc: tc[1] * 1000, t: null, base: tc[0] * 1000 } : null;
  P.line = P.mode === 'bot' && !opts.pre ? pickLine(P.me === 'w' ? 'b' : 'w') : null;
  if (opts.pre) for (const u of opts.pre) K.mv(P.g, u);
  pb.flip(P.me);
  const n = names(); P.g.header('Event', P.mode === 'online' ? 'NextMove online game' : 'NextMove game', 'Date', A.today().replace(/-/g, '.'), 'White', n.w, 'Black', n.b);
  $('#setup').hidden = true; $('#ingame').hidden = false; $('#overBox').hidden = true;
  $('#hintBtn').hidden = P.mode !== 'bot'; $('#undoBtn').hidden = P.mode === 'online';
  render();
  $('#coachBtn').hidden = P.mode !== 'bot'; $('#coachBtn').classList.toggle('on', A.ui().coach !== false); drawCoach();
  A.sound('start');
  if (P.mode === 'bot' && P.g.turn() !== P.me) botMove(); else warmCoach();
}
// continue a trained line as a real game against a bot near your level
A.BOTS = BOTS;
A.quickBot = (i, color) => { leaveOnline(); P.mode = 'bot'; P.bot = i; A.go('play'); startGame(color ? { color } : {}); };
A.playMode = m => { P.mode = m; if (P.g && !P.over) { A.go('play'); return; } newGame(); A.go('play'); renderSetup(); };
A.playOnline = () => { P.mode = 'online'; newGame(); A.go('play'); renderSetup(); };
A.playRandom = () => { A.playOnline(); A.findOpponent(); };
A.botForMe = () => { const r = S().puz.r || 1000; let bi = 0; BOTS.forEach((b, i) => { if (Math.abs(b.r - r) < Math.abs(BOTS[bi].r - r)) bi = i; }); return { i: bi, name: BOTS[bi].n, r: BOTS[bi].r }; };
A.playFrom = (moves, color, title) => {
  leaveOnline(); P.mode = 'bot'; P.bot = A.botForMe().i; A.go('play');
  startGame({ pre: moves, color, tc: 'none' });
  if (title) A.toast(`${title}: your move against ${botObj().n}`);
};
$('#startGame').onclick = () => startGame();
function render(anim) { try { guide(); } catch (e) { }
  const g = P.g; if (!g) { P.view = null; pb.host.classList.remove('viewing'); pb.set(K.START); drawPlayers(); $('#pnav') && $('#pnav').classList.remove('viewing'); return; }
  const h = g.history({ verbose: true }); const n = h.length;
  // any new move (yours, the bot's, your friend's) or a takeback brings you back to the live position
  if (n !== P.seenN) { P.seenN = n; P.view = null; }
  if (P.view != null && P.view >= n) P.view = null;
  const v = P.view == null ? n : P.view, live = v === n;
  let fen = g.fen();
  if (!live) { const c = new Chess(); for (let i = 0; i < v; i++) c.move(h[i].san); fen = c.fen(); }
  const last = h[v - 1];
  const cb = P.coach && P.coach.ply === v && K.CLS[P.coach.cls] ? { sq: P.coach.sq, c: K.CLS[P.coach.cls].c, i: K.CLS[P.coach.cls].i } : null;
  const marks = live && P.pre ? { [P.pre.from]: 'pre', [P.pre.to]: 'pre' } : {};
  pb.set(fen, { last: last ? last.from + last.to : null, arrows: live && P.hint ? [P.hint] : [], anim, badge: cb, marks });
  if (live && P.pre && !P.over && g.turn() === P.me && !P.preT) P.preT = setTimeout(() => { P.preT = null; tryPremove(); }, 60);
  pb.host.classList.toggle('viewing', !live);
  drawPlayers(fen);
  const ml = []; for (let i = 0; i < n; i += 2) ml.push(`<li><span>${i / 2 + 1}</span><b class="mv${v === i + 1 ? ' cur' : ''}" data-ply="${i + 1}">${A.fig(h[i].san, 'w')}</b><b class="mv${v === i + 2 ? ' cur' : ''}" data-ply="${i + 2}">${h[i + 1] ? A.fig(h[i + 1].san, 'b') : ''}</b></li>`);
  $('#pmoves').innerHTML = ml.join('');
  if (live) $('#pmoves').scrollTop = 1e6; else { const cur = $('#pmoves .cur'); if (cur) cur.scrollIntoView({ block: 'nearest' }); }
  const nav = $('#pnav'); nav.classList.toggle('viewing', !live);
  nav.querySelector('[data-nav=first]').disabled = nav.querySelector('[data-nav=prev]').disabled = v === 0;
  nav.querySelector('[data-nav=next]').disabled = nav.querySelector('[data-nav=last]').disabled = live;
  let st = P.over ? P.result : g.in_check() ? 'Check' : (g.turn() === 'w' ? 'White' : 'Black') + ' to move';
  if (P.thinking) st = `${botObj().n} is thinking…`;
  if (P.mode === 'online' && !P.over) st = P.online && P.online.started ? (g.turn() === P.me ? 'Your move' : 'Their move') : 'Waiting for opponent';
  if (!live) st = `Looking at move ${Math.ceil(v / 2)}${v === 0 ? '' : v % 2 ? '' : ' (Black)'}`.replace('move 0', 'the start');
  $('#pstatus').textContent = st;
  $('#pdot').className = 'dot' + (!P.over && (P.thinking || (P.mode === 'online' && g.turn() !== P.me)) ? ' live' : '');
  const op = K.openingName([K.START, ...(() => { const c = new Chess(); return h.map(m => { c.move(m.san); return c.fen(); }); })()]);
  $('#popen').textContent = op || '';
  $('#play .evalbar').classList.toggle('off', !P.showEval);
  A.setEvalBar($('#play .evalbar'), P.evalLine, pb.orient);
  drawClocks();
}
function drawPlayers(viewFen) {
  const n = P.g ? names() : { w: 'White', b: 'Black' };
  const top = pb.orient === 'w' ? 'b' : 'w', bot = top === 'w' ? 'b' : 'w';
  const fen = viewFen || (P.g ? P.g.fen() : K.START);
  for (const [id, c] of [['#plTop', top], ['#plBot', bot]]) {
    const el = $(id); el.dataset.c = c;
    el.querySelector('.nm').textContent = n[c];
    el.querySelector('.mat').innerHTML = A.material(fen, c);
    const isBot = P.mode === 'bot' && P.g && c !== P.me;
    A.avatar(el.querySelector('.av'), isBot ? botObj().n : n[c], isBot ? botObj().icon : null, isBot && !botObj().pb);
  }
}
function drawClocks() {
  const fmt = ms => { ms = Math.max(0, ms); if (ms < 10000) return (ms / 1000).toFixed(1); const s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  $$('#play .pl').forEach(p => { const c = p.dataset.c; const el = p.querySelector('.clk'); el.textContent = P.clocks ? fmt(P.clocks[c]) : ''; const run = !!(P.clocks && P.g && !P.over && P.g.turn() === c && P.g.history().length); el.classList.toggle('run', run); el.classList.toggle('low', !!(P.clocks && P.clocks[c] < 20000)); });
}
setInterval(() => {
  if (!P.clocks || !P.g || P.over || !P.g.history().length) return;
  if (P.mode === 'online' && !P.online?.started) return;
  const now = performance.now(); const c = P.g.turn();
  if (P.clocks.t != null) P.clocks[c] -= now - P.clocks.t; P.clocks.t = now;
  if (P.clocks[c] <= 0) { P.clocks[c] = 0; const flagMine = P.mode !== 'online' || c === P.me; if (flagMine) endGame(c === 'w' ? '0-1' : '1-0', `${c === 'w' ? 'White' : 'Black'} ran out of time`); }
  drawClocks();
}, 100);
function afterMove(color, m) {
  if (P.clocks) { P.clocks[color] += P.clocks.inc; P.clocks.t = performance.now(); }
  P.hint = null; A.moveSound(m, P.g); persistLive();
  if (P.mode === 'online') pushOnline();
  if (checkEnd()) return true;
  if (P.showEval) K.analyse(P.g.fen(), 12).then(r => { P.evalLine = r.lines[0]; A.setEvalBar($('#play .evalbar'), P.evalLine, pb.orient); });
  return false;
}
function userMove(f, t, pr) {
  if (!P.g || P.over) return false;
  if (P.mode !== 'local' && P.g.turn() !== P.me) { P.pre = { from: f, to: t, promo: pr }; render(); return true; }
  const color = P.g.turn(); const fenBefore = P.g.fen();
  const m = P.g.move({ from: f, to: t, promotion: pr || 'q' }); if (!m) return false;
  coachMove(fenBefore, K.uciOf(m), color, P.g.history().length);
  const ended = afterMove(color, m);
  if (P.mode === 'local' && !ended) pb.orient = P.g.turn();
  render(!pb.lastWasDrag && P.mode !== 'local');
  if (!ended && P.mode === 'bot') botMove();
  return true;
}
function bookMove() {
  const g = P.g; const h = g.history({ verbose: true }).map(K.uciOf);
  if (P.line) { const L = P.line.moves; if (h.length < L.length && h.every((u, i) => u === L[i])) return L[h.length]; }
  const b = botObj();
  if (b.pb && b.book && P.open === 'auto') {   // the moves they actually played here, as often as they played them
    const e = b.book[K.key4(g.fen())]; if (e) { const tot = Object.values(e).reduce((a, x) => a + x, 0); let x = Math.random() * tot; for (const [u, n] of Object.entries(e)) { x -= n; if (x <= 0) return u; } }
    return null;
  }
  if ((b.book || P.open === 'auto' && (b.gambits || b.line)) && P.open !== 'none') {
    const e = K.BOOK.get(K.key4(g.fen())); if (e && e.moves.size) { const arr = [...e.moves]; return arr[Math.floor(Math.random() * arr.length)]; }
  }
  return null;
}
/* How long a bot "thinks", like a person would: quick for book moves, forced moves and recaptures,
   longer in busy middlegames, now and then a long think. Stronger bots take more care, and on the clock
   they spend a slice of what's left. Settings › Bot speed: Natural, Quick or Instant. */
const BOT_PACE = { natural: 1, quick: .35, instant: 0 };
function botThink({ book, u, b, ck, mine }) {
  const pace = BOT_PACE[A.ui().botPace || 'natural'] ?? 1; if (!pace) return 120;
  const g = P.g, ply = g.history().length, legal = g.moves({ verbose: true }), last = g.history({ verbose: true }).pop();
  const r = Math.random(), strong = Math.min(1, Math.max(0, ((b.r || 1200) - 400) / 2000));   // 0 for the weakest bot, 1 for full strength
  const pieces = g.board().flat().filter(Boolean).length;
  const recapture = last && last.captured && u && u.slice(2, 4) === last.to;
  let f;   // share of a normal think
  if (legal.length === 1) f = .15;
  else if (book) f = ply < 4 ? .2 : .35;
  else if (recapture) f = .3 + r * .2;
  else {
    const busy = Math.min(1, Math.max(0, (legal.length - 12) / 28)) + (g.in_check() ? .35 : 0) + (last && (last.captured || last.san.includes('+')) ? .25 : 0) + (legal.filter(m => m.captured).length > 3 ? .2 : 0);
    f = (.45 + busy) * (pieces <= 10 ? .75 : 1) * (ply < 8 ? .6 : 1) * (.6 + strong * .7);   // openings go quicker
    if (ply >= 14 && pieces > 12 && Math.random() < .1) f *= 2;   // a long think now and then
  }
  f *= .6 + r * .8;
  let ms;
  if (ck) { const slice = mine / (ck.base <= 60000 ? 30 : 34) + ck.inc * .7; ms = Math.min(mine * .12, Math.max(250, slice * f)); }
  else ms = Math.min(12000, 500 + 3200 * f);
  return ms * pace;
}
async function botMove() {
  P.thinking = true; render();
  const b = botObj(); const fen = P.g.fen(); const gid = P.g; const t0 = performance.now();
  // Bots play like people on the clock: faster games and low time mean shallower thinking and more slips.
  const ck = P.clocks, mine = ck ? ck[P.g.turn()] : null;
  const pace = !ck ? 1 : ck.base <= 60000 ? .5 : ck.base <= 180000 ? .7 : ck.base <= 300000 ? .85 : 1;
  const panic = ck && mine < 10000 ? .1 : ck && mine < 20000 ? .05 : 0;
  const slip = (b.rand || 0) + (ck ? (1 - pace) * .12 : 0) + panic;
  let u = bookMove(); const book = !!u;
  if (!u) {
    const legal = P.g.moves({ verbose: true });
    if (slip && Math.random() < slip) u = K.uciOf(legal[Math.floor(Math.random() * legal.length)]);
    else { const j = await K.eng.run(fen, { depth: Math.max(1, Math.round(b.depth * pace)), skill: b.skill != null ? Math.max(0, Math.round(b.skill * pace)) : 20, elo: b.elo ? Math.max(1320, Math.round(b.elo - (1 - pace) * 500)) : undefined, multipv: 1 }); u = j.best; }
  }
  const think = botThink({ book, u, b, ck, mine });
  const wait = think - (performance.now() - t0); if (wait > 0) await K.sleep(wait);
  if (gid !== P.g || P.over || P.g.fen() !== fen) { P.thinking = false; return; }
  const color = P.g.turn();
  const m = u && u !== '(none)' ? K.mv(P.g, u) : null;
  P.thinking = false;
  if (!m) { render(); return; }
  afterMove(color, m); render(true); warmCoach();
}
/* ---------- coach: a verdict on each of your moves against a bot ---------- */
const coachOn = () => A.ui().coach !== false && P.mode === 'bot';
const GOODC = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced'];
function warmCoach() { if (coachOn() && P.g && !P.over && P.g.turn() === P.me) K.analyse(P.g.fen(), 11, 2); }
async function coachMove(fen, u, color, ply) {
  if (P.mode !== 'bot') return;
  const gid = P.gid; if (coachOn()) { P.coach = { ply, think: true }; drawCoach(); }
  const pre = await K.analyse(fen, 11, 2); const c = new Chess(fen); K.mv(c, u); const post = await K.analyse(c.fen(), 11, 1);
  if (P.gid !== gid) return;
  const e = K.BOOK.get(K.key4(fen)); const inBook = !!(e && e.moves.has(u));
  const cl = K.classify({ fen, u, pre, post, color, inBook });
  const ex = K.explain({ fen, u, cls: cl.cls, pre, post, color });
  const lines = ex.text.filter(t => !/^The line:|^Engine line|^Line:/.test(t));
  const good = GOODC.includes(cl.cls);
  const head = { brilliant: 'Brilliant!', great: 'Great move', best: 'Best move', excellent: 'Excellent', good: 'Good move', book: 'Book move — that’s theory', forced: 'Only move', inaccuracy: 'Inaccuracy', mistake: 'Mistake', miss: 'Missed chance', blunder: 'Blunder' }[cl.cls] || 'Move played';
  let text = good ? (lines[0] || '') : lines.filter(t => !/^Better was/.test(t)).slice(0, 2).join(' ');
  if (!good && pre.lines[0] && pre.lines[0].move) text += ` Better was ${K.moveName(fen, pre.lines[0].move)}.${P.mode === 'bot' ? ' Use Takeback to try again.' : ''}`;
  P.coach = { ply, cls: cl.cls, sq: u.slice(2, 4), head, text, good };
  P.coachLog[ply] = cl.cls; P.coachAcc[ply] = ['book', 'forced'].includes(cl.cls) ? null : K.moveAcc(cl.loss);
  if (P.over) { placement(); showRatings(); }
  drawCoach(); render();
}
function drawCoach() {
  const el = $('#coachBox'); const c = P.coach;
  if (!coachOn() || !c || !P.g) { el.hidden = true; return; }
  el.hidden = false;
  if (c.think) { el.className = 'coach think'; el.innerHTML = `<span class="ic" style="background:var(--glass2,#2a3254)">…</span><span><b>Coach</b><p>Looking at your move…</p></span>`; return; }
  el.className = 'coach ' + (c.good ? 'good' : ['mistake', 'blunder', 'miss'].includes(c.cls) ? 'bad' : '');
  el.innerHTML = `${A.clsChip(c.cls)}<span><b>${esc(c.head)}</b>${c.text ? `<p>${esc(c.text)}</p>` : ''}</span>`;
}
$('#coachBtn').onclick = () => { const u = A.ui(); u.coach = u.coach === false; K.save(); $('#coachBtn').classList.toggle('on', u.coach !== false); if (u.coach !== false) warmCoach(); drawCoach(); render(); };
/* ---------- ratings at the end of a game ---------- */
function myAcc() { const a = P.coachAcc.filter(x => x != null); return a.length >= 4 ? K.gameAcc(a) : null; }
// game rating anchors to your rating, except while it's provisional (then the moves speak for themselves)
function myGameRating() { const s = S(), R = NMRating; const before = P.eloBefore || s.elo; const prior = before ? before.r : R.START; return A.gameRating({ accs: P.coachAcc, prior, opp: botObj().r, known: !!before && !R.prov(before) }); }
const BOT_RD = 60;   // bots play at a known strength
/* NextMove Rating vs bots (Glicko-2). Online ratings are worked out on the server, never here. */
function applyElo(res) {
  P.eloBefore = null; P.eloDelta = null; P.placeN = null;
  if (P.mode !== 'bot' || botObj().pb) return;   // player bots are practice: their strength is an estimate
  const s = S(), R = NMRating; s.elo = R.ensure(s.elo || R.fresh());
  s.elo.hist = s.elo.hist || [];
  P.eloBefore = { r: s.elo.r, rd: s.elo.rd, vol: s.elo.vol, n: s.elo.n, t: s.elo.t };
  const opp = botObj().r; const score = res === '1/2-1/2' ? .5 : (res === '1-0') === (P.me === 'w') ? 1 : 0;
  R.apply(s.elo, [{ r: opp, rd: BOT_RD, s: score }]);
  if (R.placeWeight(P.eloBefore.n) > 0) P.placeN = P.eloBefore.n;   // first 5 games: how well you played counts too, once the coach has seen every move
  s.elo.hist.push({ t: Date.now(), r: s.elo.r, p0: P.eloBefore.r, rd: s.elo.rd, opp, score }); s.elo.hist = s.elo.hist.slice(-200);
  P.eloDelta = s.elo.r - P.eloBefore.r; K.save(); placement();
}
// Accuracy-informed placement: needs a verdict on every one of your moves
function placement() {
  if (P.placeN == null || !P.over || P.mode !== 'bot') return;
  const mine = P.g.history({ verbose: true }).map((m, i) => m.color === P.me ? i + 1 : 0).filter(Boolean);
  if (mine.some(ply => !P.coachLog[ply])) return;
  const gr = myGameRating(); const n = P.placeN; P.placeN = null; if (gr == null) return;
  const s = S(); const d = NMRating.place(s.elo, gr, n); if (!d) return;
  P.eloDelta += d; const h = s.elo.hist[s.elo.hist.length - 1]; if (h) h.r = s.elo.r; P.placed = { gr, d }; K.save(); showRatings(); A.refresh && A.refresh();
}
function undoRating() {
  const s = S(); if (!P.eloBefore || !s.elo) return;
  Object.assign(s.elo, P.eloBefore); (s.elo.hist || []).pop(); P.eloBefore = null; P.eloDelta = null; P.placeN = null; P.placed = null;
}
const sgn = d => d == null ? '' : d > 0 ? `+${d}` : d < 0 ? `${d}` : '±0';
function showRatings() {
  const el = $('#overRatings'); if (!el) return; const R = NMRating;
  const online = P.mode === 'online' && P.online && P.online.ranked;
  if (P.mode !== 'bot' && !online) { el.hidden = true; return; }
  el.hidden = false;
  if (online) {   // ratings for games against people come from the server once it has checked the game
    const o = P.online, m = o.ratedMsg, pool = R.POOLS[R.pool(o.tc)];
    const box = !o.rated ? `<small>${pool} rating</small><b>–</b><span>${window.NM_USER && NM_USER() ? 'Unrated: your opponent isn’t signed in' : 'Unrated: sign in to play rated games'}</span>`
      : !m ? `<small>${pool} rating</small><b>…</b><span>Checking the game…</span>`
      : m.aborted ? `<small>${pool} rating</small><b>${R.fmt(m.you)}</b><span>Game aborted, no rating change</span>`
      : `<small>${pool} rating</small><b>${R.fmt(m.you)}</b><span class="${m.you.d > 0 ? 'up' : m.you.d < 0 ? 'down' : ''}">${sgn(m.you.d)} vs ${esc(o.oppName || 'your opponent')}${m.capped ? ' · halved: 4th+ game vs them today' : ''}</span>`;
    el.innerHTML = `<div>${box}</div><div><small>Their rating</small><b>${m && !m.aborted ? R.fmt(m.opp) : '–'}</b><span>${m && !m.aborted ? sgn(m.opp.d) : ''}</span></div>`;
    return;
  }
  const acc = myAcc(); const gr = myGameRating(); const s = S(); const d = P.eloDelta;
  if (botObj().pb) { el.innerHTML = `<div><small>Game rating</small><b>${gr ?? '–'}</b><span>${gr == null ? 'Too short to rate' : `${A.ccAcc(acc)}% accuracy`}</span></div><div><small>vs ${esc(botObj().n)}</small><b>${botObj().r}</b><span>Practice game: your rating doesn't change</span></div>`; return; }
  const prov = s.elo && R.prov(s.elo), n = s.elo ? s.elo.n : 0;
  const note = P.placeN != null ? ' · placing you…' : P.placed ? ` · placed by how you played` : '';
  el.innerHTML = `<div><small>Game rating</small><b>${gr ?? '–'}</b><span>${gr == null ? (P.coachAcc.filter(x => x != null).length < 6 ? 'Too short to rate' : 'Calculating…') : `${A.ccAcc(acc)}% accuracy`}</span></div><div><small>Rating vs bots${prov && n <= 5 ? ` · game ${n} of 5` : prov ? ' · provisional' : ''}</small><b title="${s.elo ? R.fmt(s.elo, { pm: true }) : ''}">${s.elo ? R.fmt(s.elo) : '–'}</b><span class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${sgn(d)} vs ${esc(botObj().n)} (${botObj().r})${note}</span></div>`;
}
$('#shareGame').onclick = async () => {
  if (!P.g) return; const n = names(); const h = P.g.history({ verbose: true }); const s = S(); const res = P.g.header().Result;
  const log = P.coachLog.filter(Boolean); const cnt = k => log.filter(x => x === k).length;
  const acc = myAcc(); const gr = P.mode === 'bot' ? myGameRating() : null;
  const blob = await A.shareCard({ kicker: P.mode === 'bot' ? `vs ${botObj().n} (${botObj().r})` : 'Game', title: `${n.w} vs ${n.b}`, sub: $('#overText').textContent,
    fen: P.g.fen(), orient: P.me || 'w', last: h.length ? h[h.length - 1].from + h[h.length - 1].to : null,
    cols: [{ name: P.mode === 'bot' ? 'You' : n.w, acc: acc != null ? A.ccAcc(acc) : null, rating: gr, me: true }, ...(P.mode === 'bot' && s.elo ? [{ name: 'Your rating', acc: null, rating: null, me: false, big: Math.round(s.elo.r) }] : [])].slice(0, 1),
    counts: ['brilliant', 'great', 'best', 'inaccuracy', 'mistake', 'blunder'].map(cls => ({ cls, n: cnt(cls) })) });
  if (blob) A.shareBlob(blob, 'nextmove-game.png', 'Just played on NextMove');
};
function coachSummary() {
  const log = P.coachLog.filter(Boolean); if (!log.length) return '';
  const n = k => log.filter(x => k.includes(x)).length;
  const good = n(GOODC), inacc = n(['inaccuracy']), bad = n(['mistake', 'miss']), bl = n(['blunder']);
  return `Coach: ${good} good move${good === 1 ? '' : 's'}${inacc ? `, ${inacc} inaccurac${inacc === 1 ? 'y' : 'ies'}` : ''}${bad ? `, ${bad} mistake${bad === 1 ? '' : 's'}` : ''}${bl ? `, ${bl} blunder${bl === 1 ? '' : 's'}` : ''}. The full review shows where it turned and what to play instead.`;
}
function checkEnd() {
  const g = P.g;
  if (g.in_checkmate()) { endGame(g.turn() === 'w' ? '0-1' : '1-0', `Checkmate · ${g.turn() === 'w' ? 'Black' : 'White'} wins`); return true; }
  if (g.in_stalemate()) { endGame('1/2-1/2', 'Stalemate · draw'); return true; }
  if (g.in_threefold_repetition()) { endGame('1/2-1/2', 'Draw by repetition'); return true; }
  if (g.insufficient_material()) { endGame('1/2-1/2', 'Draw · insufficient material'); return true; }
  if (g.in_draw()) { endGame('1/2-1/2', 'Draw · 50-move rule'); return true; }
  return false;
}
function endGame(res, text, remote) {
  if (P.over) return;
  if (P.mode === 'online' && P.g.history().length < 2 && !/checkmate|stalemate/i.test(text)) text = `${text} · game aborted, no rating change`;
  P.over = true; P.result = text; P.g.header('Result', res);
  if (/checkmate/i.test(text) && A.ui().anim) { const st = $('#play .board') || $('#play .bd'); if (st) { st.classList.remove('slam'); void st.offsetWidth; st.classList.add('slam'); setTimeout(() => st.classList.remove('slam'), 600); } }
  const n = names();
  upsertGame(res); A.queueReview(P.gid); applyElo(res); A.track('game_' + P.mode);
  if (P.mode !== 'local' && ((res === '1-0' && P.me === 'w') || (res === '0-1' && P.me === 'b'))) A.confetti(); setTimeout(() => A.plusMoment && A.plusMoment('Nice win.'), 4000);
  if (P.mode !== 'local' && ((res === '1-0' && P.me === 'w') || (res === '0-1' && P.me === 'b'))) A.addXP && A.addXP(P.mode === 'bot' ? 10 + Math.round(botObj().r / 100) : 25, 'win');
  K.save(); A.sound('end');
  if (P.mode === 'online' && !remote) pushOnline();
  $('#overBox').hidden = false; $('#overText').textContent = text;
  $('#reportBtn').hidden = !(P.mode === 'online' && window.NM_WEB && P.online && P.online.ranked);
  const cs = coachSummary(); $('#overCoach').hidden = !cs; $('#overCoach').textContent = cs; showRatings();
  render(); A.refresh();
}
// Every game against a bot or a friend is kept as it's played, so its mistakes can be reviewed
// even if it's never finished (new game, closed tab, or you wander off to train).
// Blunder check (vs bots): warn when a move gives away a piece for nothing. Tap the square again to play it anyway.
function hangs(from, to, promo) {
  if (!P.g) return null; const g = new Chess(P.g.fen()); const m = g.move({ from, to, promotion: promo || 'q' }); if (!m) return null;
  if (g.in_checkmate()) return null;
  const moved = VALS[promo || m.piece], took = m.captured ? VALS[m.captured] : 0;
  let worst = 0;
  for (const c of g.moves({ verbose: true }).filter(x => x.to === to)) {
    const g2 = new Chess(g.fen()); g2.move(c); const att = VALS[c.piece];
    const recapture = g2.moves({ verbose: true }).some(x => x.to === to);
    const loss = recapture ? Math.max(0, moved - att) : moved;
    worst = Math.max(worst, loss - took);
  }
  return worst >= 2 ? `Careful: your ${K.NAME[m.piece] || 'piece'} on ${to} can be taken${worst >= moved ? ' for free' : ''}. Tap ${to} again to play it anyway.` : null;
}
pb.o.confirm = (f, t, pr) => {
  if (!P.g || P.over || P.g.turn() !== P.me) return null;
  const u = A.ui();
  if (u.blunder && P.mode === 'bot') { const w = hangs(f, t, pr); if (w) return w; }
  if (u.confirm && P.mode !== 'local') return `Tap ${t} again to confirm.`;
  return null;
};
pb.o.onPend = why => A.toast(why);
// Guided first games: plain tips at the right moments for brand-new players (first 2 finished games vs bots)
function guide() {
  const el = $('#guideTip'); if (!el) return;
  const s = S(); const fin = s.games.filter(g => g.result && g.result !== '*').length;
  if (P.mode !== 'bot' || !P.g || P.over || fin >= 2 || s.noGuide) { el.hidden = true; return; }
  const mine = P.g.history({ verbose: true }).filter(m => m.color === P.me), n = mine.length;
  const castled = mine.some(m => m.flags.includes('k') || m.flags.includes('q'));
  let t = '';
  if (P.g.in_check() && P.g.turn() === P.me) t = 'You’re in check. Move your king to a safe square, block the attack, or capture the piece giving check.';
  else if (n === 0) t = P.me === 'w' ? 'Your move. Tap or drag a piece. A great start is moving a centre pawn two squares: e4 or d4.' : 'Your move. Answer in the centre: e5 or d5 are classic replies.';
  else if (n < 4) t = 'Bring out your knights and bishops next. Pieces that are developed early win games; the queen can wait.';
  else if (!castled && n < 10) t = 'Castle soon: move your king two squares toward a rook and the rook jumps over. It tucks your king away safely.';
  else if (n < 14) t = 'Before every move, check: is any of my pieces undefended? Can they take something for free? The blunder check will warn you too.';
  el.hidden = !t; el.innerHTML = t ? `<b>Tip:</b> ${t}` : '';
}
function upsertGame(res) {
  if (!P.g || !P.gid) return; const s = S(); const n = names();
  P.g.header('Result', res || '*');
  const rec = { id: P.gid, pgn: P.g.pgn(), date: A.today(), white: n.w, black: n.b, result: res || '*', src: P.mode, me: P.mode === 'local' ? null : P.me, rev: 0, bot: P.mode === 'bot' ? botObj().id : undefined };
  const i = s.games.findIndex(g => g.id === P.gid); if (i >= 0) s.games[i] = rec; else s.games.push(rec);
}
function persistLive() { if (P.g && !P.over && P.mode !== 'local' && P.g.history().length >= 10) { upsertGame(null); K.save(); } }
function saveUnfinished() {
  if (P.g && !P.over && P.g.history().length >= 10) { upsertGame(null); if (P.mode !== 'local') A.queueReview(P.gid); K.save(); }
}
A.playLive = () => !!(P.g && !P.over);
$('#hintBtn').onclick = async () => {
  if (!P.g || P.over || P.thinking) return;
  const r = await K.analyse(P.g.fen(), 14); const b = r.lines[0]; if (!b || !b.move) return;
  P.hint = { from: b.move.slice(0, 2), to: b.move.slice(2, 4), c: '#e6a83a' }; render();
};
$('#undoBtn').onclick = () => {
  if (!P.g || P.thinking || P.mode === 'online') return;
  if (P.over) { P.over = false; $('#overBox').hidden = true; const s = S(); s.games = s.games.filter(g => g.id !== P.gid); undoRating(); K.save(); }
  P.g.undo(); if (P.mode === 'bot' && P.g.turn() !== P.me && P.g.history().length) P.g.undo();
  if (P.mode === 'local') pb.orient = P.g.turn();
  P.hint = null; P.coach = null; P.pre = null; drawCoach(); render();
  // taking back the bot's very first move (you're Black) hands the move back to the bot
  if (P.mode === 'bot' && !P.over && P.g.turn() !== P.me) botMove();
};
$('#flipBtn').onclick = () => { pb.flip(); render(); };
// step through the game while it's being played; making a move needs the live position
function goPly(to) {
  if (!P.g) return; const n = P.g.history().length; const cur = P.view == null ? n : P.view;
  to = Math.max(0, Math.min(n, to)); if (to === cur) return;
  P.view = to >= n ? null : to; render(to === cur + 1);
  const h = P.g.history({ verbose: true }); if (to === cur + 1 && h[to - 1]) A.sound(h[to - 1].captured ? 'capture' : 'move');
}
$('#pnav').onclick = e => { const b = e.target.closest('[data-nav]'); if (!b || !P.g) return; const n = P.g.history().length, v = P.view == null ? n : P.view; const k = b.dataset.nav; goPly(k === 'first' ? 0 : k === 'prev' ? v - 1 : k === 'next' ? v + 1 : n); };
$('#pmoves').onclick = e => { const b = e.target.closest('[data-ply]'); if (b && b.textContent) goPly(+b.dataset.ply); };
document.addEventListener('keydown', e => {
  if (A.cur() !== 'play' || !P.g || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  const n = P.g.history().length, v = P.view == null ? n : P.view;
  const to = { ArrowLeft: v - 1, ArrowRight: v + 1, ArrowUp: 0, ArrowDown: n, Home: 0, End: n }[e.key];
  if (to != null) { e.preventDefault(); goPly(to); }
});
$('#evalBtn').onclick = () => { P.showEval = !P.showEval; $('#evalBtn').classList.toggle('on', P.showEval); if (P.showEval && P.g) K.analyse(P.g.fen(), 12).then(r => { P.evalLine = r.lines[0]; render(); }); render(); };
$('#resignBtn').onclick = () => {
  if (!P.g || P.over) return;
  if (P.mode === 'local') { const c = P.g.turn(); endGame(c === 'w' ? '0-1' : '1-0', `${c === 'w' ? 'White' : 'Black'} resigned`); }
  else endGame(P.me === 'w' ? '0-1' : '1-0', P.mode === 'online' ? `${P.me === 'w' ? 'White' : 'Black'} resigned` : 'You resigned');
};
function newGame() { saveUnfinished(); stopSeek(); leaveOnline(); P.g = null; P.over = false; $('#setup').hidden = false; $('#ingame').hidden = true; $('#hostBox').hidden = true; pb.set(K.START); render(); renderSetup(); }
$('#newBtn').onclick = newGame; $('#newBtn2').onclick = newGame;
$('#rematchBtn').onclick = () => {
  if (P.mode === 'online') { if (P.online && P.online.role === 'host') { P.online.round = (P.online.round || 0) + 1; P.online.hostColor = P.online.hostColor === 'w' ? 'b' : 'w'; startGame({ color: P.online.hostColor, tc: P.online.tc }); P.online.started = true; pushOnline(); } else A.toast('Ask the host to start a rematch'); return; }
  if (P.mode === 'bot' && P.color !== 'r') P.color = P.me === 'w' ? 'b' : 'w'; startGame();
};
$('#reviewThis').onclick = () => { const g = S().games.find(x => x.id === P.gid) || S().games[S().games.length - 1]; if (g) { A.go('review'); if (A.loadReview(g.pgn, g.me)) A.reviewGid && A.reviewGid(g.id); } };

/* ---------- online play with a friend (room capability) ---------- */
let room = null, gr = null;
const CODE_CH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
async function getRoom() { if (room) return room; try { room = window.claude?.use ? await claude.use('room') : null; } catch (e) { room = null; } return room; }
function peerState(p) { const st = p && (p.presence || p.state || p.data || p); return st && st.k === 'ks' ? st : null; }
function isYou(p) { return !!(p && (p.you || p.self || p.isYou || p.me)); }
async function joinRoom(code) {
  const r = await getRoom(); if (!r) { A.toast('Online play isn’t available in this view'); return null; }
  leaveOnline();
  gr = r.join('ks-' + code);
  gr.onPeers(peers => onPeers(Array.isArray(peers) ? peers : Object.values(peers || {})));
  try { gr.on('st', d => applyRemote(d)); } catch (e) { }
  try { gr.on('rated', d => onRated(d)); } catch (e) { }
  return gr;
}
function myState() {
  const o = P.online; const nm = (S().name || 'Player').split(',')[0].trim() || 'Player';
  return { k: 'ks', role: o.role, name: nm, r: myRating(o.tc), code: o.code, hostColor: o.hostColor, tc: o.tc, round: o.round || 0, started: !!o.started, pgn: P.g ? P.g.pgn() : '', ply: P.g ? P.g.history().length : 0, clocks: P.clocks ? { w: Math.round(P.clocks.w), b: Math.round(P.clocks.b) } : null, result: P.over ? (P.g.header().Result || '') : '', resultText: P.over ? P.result : '', t: Date.now() };
}
function pushOnline() { if (!gr || !P.online) return; const st = myState(); try { gr.presence(st); } catch (e) { } try { gr.emit('st', st); } catch (e) { } }
setInterval(() => { if (gr && P.online) { try { gr.presence(myState()); } catch (e) { } } }, 4000);
function onPeers(peers) {
  const o = P.online; if (!o) return;
  const others = peers.filter(p => !isYou(p)).map(peerState).filter(Boolean);
  const opp = others.find(s => s.role !== o.role);
  if (opp && !o.ranked) o.oppName = opp.name + (opp.r ? ` (${opp.r})` : '');   // matchmade games keep the server's name and rating for them
  if (o.role === 'host') {
    if (opp && !o.started) { o.started = true; startGame({ color: o.hostColor, tc: o.tc }); pushOnline(); A.toast(`${opp.name} joined`); }
  }
  if (opp) applyRemote(opp);
  $('#pstatus') && render();
}
function applyRemote(st) {
  const o = P.online; if (!o || !st || st.k !== 'ks' || st.role === o.role || st.code !== o.code) return;
  if (o.role === 'guest' && st.started && (!o.started || st.round !== o.round)) {
    o.started = true; o.round = st.round; o.tc = st.tc; o.hostColor = st.hostColor;
    startGame({ color: st.hostColor === 'w' ? 'b' : 'w', tc: st.tc });
  }
  if (!P.g || (st.round || 0) !== (o.round || 0)) return;
  if (st.ply > P.g.history().length && st.pgn) {
    const c = new Chess(); if (!c.load_pgn(st.pgn)) return;
    const mine = P.g.history(), theirs = c.history();
    if (!mine.every((s, i) => s === theirs[i])) return;
    const last = c.history({ verbose: true }).pop();
    P.g = c; if (st.clocks && P.clocks) { P.clocks.w = st.clocks.w; P.clocks.b = st.clocks.b; P.clocks.t = performance.now(); }
    A.moveSound(last, P.g); render(true);
  }
  if (st.result && !P.over && st.ply === P.g.history().length) endGame(st.result, st.resultText || 'Game over', true);
  else if (!P.over) checkEnd();
}
// the server judged a rated game: its result and both new ratings
const REASON = { checkmate: (w, l) => `Checkmate · ${w} wins`, timeout: (w, l) => `${l} ran out of time`, resign: (w, l) => `${l} resigned`, stalemate: () => 'Stalemate · draw', repetition: () => 'Draw by repetition', insufficient: () => 'Draw · insufficient material', fifty: () => 'Draw · 50-move rule' };
function onRated(d) {
  const o = P.online; if (!o || !d || (d.round || 0) !== (o.round || 0)) return;
  o.ratedMsg = d;
  if (!d.aborted && d.you) { const s = S(); s.online = s.online || {}; s.online[d.pool] = { r: d.you.r, rd: d.you.rd, n: d.you.n, best: d.you.best, t: Date.now() }; K.save(); }
  if (!P.over && P.g && d.result) {
    const W = d.result === '1-0' ? 'White' : 'Black', L = W === 'White' ? 'Black' : 'White';
    endGame(d.result, d.result === '1/2-1/2' && d.reason === 'timeout' ? 'Out of time · draw, nothing left to mate with' : (REASON[d.reason] || (() => 'Game over'))(W, L), true);
  }
  showRatings(); A.refresh && A.refresh();
}
A.onlineRatings = () => {   // newest of what this device saw and what the server last said
  const a = S().online || {}, b = (window.NM_RATINGS && NM_RATINGS()) || {}, out = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out[k] = !a[k] ? b[k] : !b[k] ? a[k] : (a[k].n || 0) >= (b[k].n || 0) ? a[k] : b[k];
  return out;
};
function leaveOnline() { if (gr) { try { gr.leave(); } catch (e) { } } gr = null; P.online = null; }
/* ---------- matchmaking: play someone new (web build only) ---------- */
function myRating(tc) { const s = S(); const on = A.onlineRatings()[NMRating.pool(tc || P.tc)]; return on && on.n ? on.r : s.elo ? Math.round(s.elo.r) : Math.round(s.puz.r || NMRating.START); }
let lob = null, seekT = null;
function stopSeek() {
  const l = lob; lob = null; clearInterval(seekT); seekT = null;
  if (l) { l.onclose = null; try { if (l.readyState === 1) l.send('{"t":"cancel"}'); l.close(); } catch (e) { } }
  $('#seekBox').hidden = true; $('#seekBtn').hidden = false; $('#seekBot').hidden = true;
}
A.findOpponent = () => {
  if (!window.NM_WEB) { A.toast('Matchmaking works on nextmove.gg'); return; }
  if (!TCS[P.tc]) { P.tc = '5+3'; renderSetup(); }
  const tc = P.tc, r = myRating(tc), name = (S().name || '').split(',')[0].trim() || (window.NM_USER && window.NM_USER()) || 'Guest';
  stopSeek(); leaveOnline(); const t0 = Date.now();
  const ws = lob = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/lobby');
  const seek = () => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'seek', tc, r, name, tok: window.NM_TOKEN ? NM_TOKEN() : null })); };
  ws.onopen = seek;
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (er) { return; } if (m.t === 'match' && lob === ws) { stopSeek(); startMatch(m); } };
  ws.onclose = () => { if (lob === ws) { stopSeek(); A.toast('Lost the connection to matchmaking. Try again.'); } };
  seekT = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $('#seekTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (s && s % 6 === 0) seek(); if (s === 20) offerBot(tc, r); }, 1000);
  $('#seekTc').textContent = tc; $('#seekTime').textContent = '0:00'; $('#seekBox').hidden = false; $('#seekBtn').hidden = true;
};
// Nobody around after 20 seconds: offer a bot near your rating on the same clock. Always says it's a bot.
function offerBot(tc, r) {
  let bi = 0; BOTS.forEach((b, i) => { if (b.id !== 'sf' && Math.abs(b.r - r) < Math.abs(BOTS[bi].r - r)) bi = i; });
  const b = BOTS[bi], box = $('#seekBot');
  box.innerHTML = `<b>Nobody's on right now.</b><p class="small mute" style="margin:4px 0 8px">Play ${esc(b.n)}, a bot rated ${b.r}, on the same ${esc(tc)} clock while you wait? It thinks like a person, but it is a bot: the game counts toward your rating vs bots, not online.</p><div class="row"><button class="btn" type="button" id="seekBotGo">Play ${esc(b.n)}</button><button class="btn sec" type="button" id="seekBotNo">Keep waiting</button></div>`;
  box.hidden = false;
  $('#seekBotGo').onclick = () => { stopSeek(); P.tc = tc; A.quickBot(bi); };
  $('#seekBotNo').onclick = () => { box.hidden = true; };
}
async function startMatch(m) {
  if (A.blocked && A.blocked().includes(m.opp.name)) { A.findOpponent(); return; }   // paired with someone you blocked: quietly search again
  if (!(await joinRoom(m.code))) return;
  P.online = { role: m.role, code: m.code, hostColor: m.role === 'host' ? m.color : (m.color === 'w' ? 'b' : 'w'), tc: m.tc, round: 0, started: false, oppName: `${m.opp.name} (${m.opp.r})`, oppR: m.opp.r, ranked: true, rated: !!m.rated, oppGuest: !!m.opp.guest };
  try { gr.presence(myState()); } catch (e) { }
  A.toast(`Opponent found: ${m.opp.name} (${m.opp.r})${m.rated ? ` · rated ${NMRating.POOLS[NMRating.pool(m.tc)].toLowerCase()}` : ' · unrated'}`);
  setTimeout(() => { const o = P.online; if (o && o.code === m.code && !o.started) { A.toast('Your opponent didn’t connect. Searching again…'); leaveOnline(); A.findOpponent(); } }, 15000);
}
$('#seekBtn').onclick = () => A.findOpponent();
$('#seekCancel').onclick = () => stopSeek();
$('#reportBtn').onclick = () => { const o = P.online; if (o) A.reportPlayer(o.oppName || 'opponent', P.gid); };
$('#hostLink').onclick = () => { const o = P.online; if (!o) return; const url = `${location.origin}/?join=${o.code}`; (navigator.share && matchMedia('(pointer: coarse)').matches ? navigator.share({ title: 'Play me on NextMove', url }).catch(() => { }) : navigator.clipboard.writeText(url).then(() => A.toast('Invite link copied. Send it to your friend.'), () => A.toast(url))); };
A.joinCode = code => { P.mode = 'online'; newGame(); A.go('play'); renderSetup(); $('#joinCode').value = code; $('#joinBtn').click(); };
$('#hostBtn').onclick = async () => {
  let code = ''; for (let i = 0; i < 5; i++) code += CODE_CH[Math.floor(Math.random() * CODE_CH.length)];
  const hostColor = P.color === 'r' ? (Math.random() < .5 ? 'w' : 'b') : P.color;
  if (!(await joinRoom(code))) return;
  P.online = { role: 'host', code, hostColor, tc: P.tc, round: 0, started: false };
  $('#hostBox').hidden = false; $('#hostCode').textContent = code;
  try { gr.presence(myState()); } catch (e) { }
};
$('#joinBtn').onclick = async () => {
  const code = $('#joinCode').value.trim().toUpperCase(); if (code.length < 4) { A.toast('Enter the code your friend sent'); return; }
  if (!(await joinRoom(code))) return;
  P.online = { role: 'guest', code, round: 0, started: false };
  try { gr.presence(myState()); } catch (e) { }
  A.toast('Joined — waiting for the host');
};

A.views.play = { leave() { if (P.g && !P.over && P.mode !== 'local' && P.g.history().length >= 10) { persistLive(); A.queueReview(P.gid); } }, enter() { renderSetup(); render(); }, refresh() { renderSetup(); drawPlayers(); } };
A.openPlay = () => A.go('play');
}
