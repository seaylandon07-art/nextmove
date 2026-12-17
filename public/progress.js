/* NextMove — Progress */
{
const { esc, $ } = K; const { S } = A;
function render() {
  const s = S(); s.best = s.best || {};
  const hist = s.puz.hist; const solved = hist.filter(h => h.ok).length;
  const revs = s.reviews.filter(r => r.me); const accs = revs.map(r => r.me === 'w' ? r.accW : r.accB).filter(x => x != null).map(A.ccAcc);
  const last10 = accs.slice(-10); const avg = last10.length ? Math.round(last10.reduce((a, b) => a + b, 0) / last10.length) : null;
  $('#stats').innerHTML = [
    ...onlineTiles(),
    ['Rating vs bots', s.elo ? NMRating.fmt(s.elo) : '–', s.elo ? `±${Math.round(NMRating.rdNow(s.elo))} · ${s.elo.n} rated game${s.elo.n === 1 ? '' : 's'}` : 'finish a game vs a bot'],
    ['Puzzle rating', NMRating.fmt(s.puz), hist.length ? `±${Math.round(NMRating.rdNow(s.puz))} · ${solved} of ${hist.length} first try` : 'no puzzles yet'],
    ['Accuracy', avg ?? '–', last10.length ? `average, last ${last10.length} game${last10.length === 1 ? '' : 's'}` : 'review a game with your side set'],
    ['Drills mastered', `${s.drills.filter(d => d.box >= 4).length}/${s.drills.length}`, `${A.due().length} due now`],
    ['Streak', `${A.streak()}d`, `best rush ${s.best.rush || 0} · streak ${s.best.streak || 0}`]
  ].map(([a, b, c]) => `<div class="stat"><small>${a}</small><b>${esc(b)}</b><span>${esc(c)}</span></div>`).join('');
  ratingChart();
  line($('#achart'), accs, 'Accuracy');
  // activity calendar: as many weeks as fit the card (max a year)
  const cw = $('#cal').clientWidth || 300; const weeks = Math.max(12, Math.min(53, Math.floor((cw + 3) / 15)));
  const days = s.days || {}; const end = new Date(); const cells = []; const start = new Date(end); start.setDate(start.getDate() - (7 * weeks - 1) - end.getDay());
  let active = 0;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) { const k = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); const n = days[k] || 0; if (n) active++; cells.push(`<i class="${n >= A.GOAL ? 'l3' : n >= 5 ? 'l2' : n ? 'l1' : ''}" title="${k}: ${n} reps"></i>`); }
  $('#cal').innerHTML = cells.join(''); $('#calNote').textContent = `${active} active day${active === 1 ? '' : 's'} · goal ${A.GOAL} reps`;
  const ph = { op: 0, mid: 0, end: 0 }, nph = { op: 0, mid: 0, end: 0 };
  revs.forEach(r => { for (const k in ph) { ph[k] += r.phase[k] || 0; nph[k] += (r.nPhase && r.nPhase[k]) || 0; } });
  const rate = k => nph[k] ? ph[k] / nph[k] * 100 : 0; const mx = Math.max(1, ...['op', 'mid', 'end'].map(rate));
  $('#phases').innerHTML = [['op', 'Opening'], ['mid', 'Middlegame'], ['end', 'Endgame']].map(([k, n]) => `<div class="hb"><span>${n}</span><div><i style="width:${rate(k) / mx * 100}%"></i></div><b>${nph[k] ? rate(k).toFixed(1) + '%' : '–'}</b></div>`).join('') + `<p class="small mute">Share of your moves that were a mistake, miss or blunder${revs.length ? `, across ${revs.length} game${revs.length === 1 ? '' : 's'}` : ' (needs reviewed games)'}.</p>`;
  const boxes = [0, 0, 0, 0, 0, 0]; s.drills.forEach(d => boxes[d.box]++);
  $('#boxes').innerHTML = boxes.map((n, i) => `<div class="hb"><span>${['New / missed', '1 day', '3 days', '1 week', '16 days', 'Mastered'][i]}</span><div><i style="width:${n / Math.max(1, ...boxes) * 100}%"></i></div><b>${n}</b></div>`).join('');
  renderWeek(); renderHeat(); renderOpenings();
  $('#syncNote').textContent = K.syncState() === 'synced' ? 'Synced across your devices.' : 'Saved in this browser.';
}
/* ---------- weekly report: the last 7 days against the 7 before ---------- */
function renderWeek() {
  const s = S(); const now = Date.now(), W = 7 * A.DAY;
  const day = t => new Date(t - new Date(t).getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const from = day(now - W + A.DAY), prevFrom = day(now - 2 * W + A.DAY);
  const inW = d => d >= from, inP = d => d >= prevFrom && d < from;
  const won = g => g.me && ((g.result === '1-0' && g.me === 'w') || (g.result === '0-1' && g.me === 'b'));
  const games = s.games.filter(g => g.result && g.result !== '*' && inW(g.date || ''));
  const W_ = games.filter(won).length, D_ = games.filter(g => g.result === '1/2-1/2').length, L_ = games.length - W_ - D_;
  const acc = list => { const a = list.filter(r => r.me).map(r => A.ccAcc(r.me === 'w' ? r.accW : r.accB)).filter(x => x != null); return a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null; };
  const accW = acc(s.reviews.filter(r => inW(r.date || ''))), accP = acc(s.reviews.filter(r => inP(r.date || '')));
  const ph = s.puz.hist.filter(h => h.t > now - W); const before = s.puz.hist.filter(h => h.t <= now - W).slice(-1)[0];
  const pd = ph.length ? ph[ph.length - 1].r - (before ? before.r : ph[0].p0 ?? ph[0].r) : 0;
  const eh = (s.elo && s.elo.hist) || []; const ew = eh.filter(h => h.t > now - W); const eb = eh.filter(h => h.t <= now - W).slice(-1)[0];
  const ed = ew.length ? ew[ew.length - 1].r - (eb ? eb.r : ew[0].p0 ?? ew[0].r) : 0;
  const xpW = Object.entries((s.xp && s.xp.days) || {}).filter(([d]) => inW(d)).reduce((a, [, n]) => a + n, 0);
  const active = Object.entries(s.days || {}).filter(([d, n]) => inW(d) && n).length;
  const found = s.drills.filter(d => d.created > now - W).length;
  const sign = n => n > 0 ? `<span class="up">+${n}</span>` : n < 0 ? `<span class="dn">${n}</span>` : '';
  const cell = (a, b, c) => `<div><small>${a}</small><b>${b}</b><span>${c}</span></div>`;
  $('#week').innerHTML = [
    cell('Games', games.length, games.length ? `${W_} won · ${D_} drawn · ${L_} lost` : 'none this week'),
    cell('Accuracy', accW ?? '–', accW == null ? 'review a game to see it' : accP == null ? 'average this week' : `${accW >= accP ? '<span class="up">' : '<span class="dn">'}${accW >= accP ? '+' : ''}${accW - accP}</span> vs last week`),
    cell('Rating vs bots', s.elo ? NMRating.fmt(s.elo) : '–', ew.length ? `${sign(ed) || 'no change'} this week` : 'no rated games'),
    cell('Puzzles', ph.length, ph.length ? `${ph.filter(h => h.ok).length} first try · ${sign(Math.round(pd)) || 'rating flat'}` : 'none this week'),
    cell('New drills', found, found ? 'mistakes caught from your games' : 'no new mistakes found'),
    cell('XP earned', xpW.toLocaleString(), `${active} of 7 days active`)
  ].join('');
  $('#weekNote').textContent = `${new Date(now - W + A.DAY).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} to today`;
  // one concrete thing to do next
  const revs = s.reviews.filter(r => r.me && inW(r.date || '')); const ph3 = { op: 0, mid: 0, end: 0 }, n3 = { op: 0, mid: 0, end: 0 };
  revs.forEach(r => { for (const k in ph3) { ph3[k] += (r.phase || {})[k] || 0; n3[k] += (r.nPhase || {})[k] || 0; } });
  const worst = ['op', 'mid', 'end'].filter(k => n3[k] >= 8).sort((a, b) => ph3[b] / n3[b] - ph3[a] / n3[a])[0];
  const due = A.due().length, mine = (s.mypuz || []).filter(p => !p.solved).length;
  const tip = due >= 5 ? `You have ${due} mistake drills due. Clearing them is the fastest way to stop repeating the same errors.`
    : worst === 'op' ? 'Most of your mistakes this week came in the opening. Pick one opening course in Train and drill it until it’s clean.'
    : worst === 'end' ? 'Your endgames cost you the most this week. Try the endgame lessons in Train, then the “Convert your wins” positions.'
    : worst === 'mid' ? `The middlegame is where your games were decided this week. ${mine ? `Start with your ${mine} unsolved game puzzles,` : 'Do 10 rated puzzles a day,'} so you spot the shots your opponents leave.`
    : !games.length ? 'No games yet this week. Play one against a bot near your rating and the review will tell you exactly what to work on.'
    : accW != null && accP != null && accW > accP ? 'Your accuracy went up this week. Keep the same routine: a game, its review, then your drills.'
    : 'Review your games with your side set so the drills and this report can learn from them.';
  $('#weekFocus').textContent = tip;
}
/* ---------- opening explorer: how you do in each opening you actually play ---------- */
function gameOpening(g) {
  if (g.op !== undefined) return g.op;
  try { const c = new Chess(); if (!c.load_pgn(g.pgn || '', { sloppy: true })) return g.op = null;
    const h = c.history(); const r = new Chess(); const fens = [r.fen()]; for (const m of h.slice(0, 24)) { r.move(m); fens.push(r.fen()); }
    g.op = K.openingName(fens) || null; } catch (e) { g.op = null; }
  return g.op;
}
function renderOpenings() {
  const s = S(); const rows = {};
  const accBy = {}; for (const r of s.reviews) if (r.gid && r.me) accBy[r.gid] = A.ccAcc(r.me === 'w' ? r.accW : r.accB);
  for (const g of s.games) {
    if (!g.me || !g.result || g.result === '*') continue;
    const name = gameOpening(g); if (!name) continue; const fam = name.split(':')[0].trim();
    const k = fam + '|' + g.me; const o = rows[k] = rows[k] || { fam, side: g.me, n: 0, w: 0, d: 0, l: 0, acc: [], vars: {} };
    o.n++; const won = (g.result === '1-0') === (g.me === 'w'); if (g.result === '1/2-1/2') o.d++; else if (won) o.w++; else o.l++;
    if (accBy[g.id] != null) o.acc.push(accBy[g.id]); o.vars[name] = (o.vars[name] || 0) + 1;
  }
  const list = Object.values(rows).sort((a, b) => b.n - a.n); const sc = o => (o.w + o.d / 2) / o.n;
  if (!list.length) { $('#opTab').innerHTML = '<p class="small mute">Finish a few games (with your side set) and your openings show up here: how often you play each one, your score, and your accuracy.</p>'; $('#opIns').textContent = ''; $('#opNote').textContent = ''; return; }
  const lock = A.plus && !A.plus(), FREE_ROWS = 3;
  const row = (o, i) => { const acc = o.acc.length ? Math.round(o.acc.reduce((a, b) => a + b, 0) / o.acc.length) : null; const top = Object.entries(o.vars).sort((a, b) => b[1] - a[1])[0][0];
    return `<div class="opr${lock && i >= FREE_ROWS ? ' locked' : ''}" title="${esc(top)}"><span><b>${esc(o.fam)}</b><small>${top !== o.fam ? esc(top.split(':').slice(1).join(':').trim()) : ''}</small></span><span class="side small">${o.side === 'w' ? 'as White' : 'as Black'}</span><span class="n">${o.n}</span><span class="wdl" title="${o.w} won · ${o.d} drawn · ${o.l} lost"><i style="width:${o.w / o.n * 100}%"></i><i style="width:${o.d / o.n * 100}%"></i><i style="width:${o.l / o.n * 100}%"></i></span><span class="n"><b>${Math.round(sc(o) * 100)}%</b></span><span class="n acc">${acc ?? '–'}</span></div>`; };
  $('#opTab').innerHTML = `<div class="opr h"><span>Opening</span><span class="side">Side</span><span class="n">Games</span><span>Won · drawn · lost</span><span class="n">Score</span><span class="n acc">Accuracy</span></div>` + list.slice(0, 12).map(row).join('') + (lock && list.length > FREE_ROWS ? `<div class="oplock"><span>See all ${list.length} of your openings, with your score and accuracy in each.</span><button class="btn sec" onclick="A.showPlus('menu')">See Plus</button></div>` : '');
  $('#opNote').textContent = `${list.length} opening${list.length === 1 ? '' : 's'} from ${list.reduce((a, o) => a + o.n, 0)} games`;
  // one insight: the opening that costs you the most points, and a course to fix it
  const weak = list.filter(o => o.n >= 3).sort((a, b) => sc(a) - sc(b))[0], strong = list.filter(o => o.n >= 3).sort((a, b) => sc(b) - sc(a))[0];
  const course = weak && A.COURSES.find(c => c.name.toLowerCase().startsWith(weak.fam.toLowerCase().replace(/ (defen[cs]e|opening|game|attack|gambit)$/i, '')));
  $('#opIns').innerHTML = weak && sc(weak) < .45 ? `You score <b>${Math.round(sc(weak) * 100)}%</b> in the ${esc(weak.fam)} as ${weak.side === 'w' ? 'White' : 'Black'}, your weakest opening.${course ? ` <button class="btn sec" onclick="A.startTrain('open')">Study the ${esc(course.name)}</button>` : ''}` : strong && sc(strong) >= .6 ? `The ${esc(strong.fam)} is working: you score <b>${Math.round(sc(strong) * 100)}%</b> with it as ${strong.side === 'w' ? 'White' : 'Black'}.` : '';
  K.save();
}
function renderHeat() {
  const s = S(); const cnt = {}; for (const d of s.drills) { const t = (d.played || '').slice(2, 4); if (t) cnt[t] = (cnt[t] || 0) + 1; }
  const mx = Math.max(1, ...Object.values(cnt)); let h = '';
  for (let r = 8; r >= 1; r--) for (let f = 0; f < 8; f++) { const sq = 'abcdefgh'[f] + r, n = cnt[sq] || 0; h += `<i class="${(f + r) % 2 ? 'l' : 'd'}" style="--h:${(n / mx * .75).toFixed(2)}" title="${sq}: ${n}">${n ? `<span>${n}</span>` : ''}</i>`; }
  $('#heat').innerHTML = h;
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  $('#heatNote').textContent = top ? `most on ${top[0]}` : 'play a game to fill it';
}
// Shareable 30-day report card
async function monthCard() {
  const s = S(); const now = Date.now(), M = 30 * A.DAY; const day = t => new Date(t).toISOString().slice(0, 10); const from = day(now - M);
  const games = s.games.filter(g => g.result && g.result !== '*' && (g.date || '') >= from);
  const won = games.filter(g => g.me && ((g.result === '1-0' && g.me === 'w') || (g.result === '0-1' && g.me === 'b'))).length;
  const accs = s.reviews.filter(r => r.me && (r.date || '') >= from).map(r => A.ccAcc(r.me === 'w' ? r.accW : r.accB)).filter(x => x != null);
  const acc = accs.length ? Math.round(accs.reduce((a, b) => a + b, 0) / accs.length) : null, best = accs.length ? Math.max(...accs) : null;
  const ph = s.puz.hist.filter(h => h.t > now - M); const eh = (s.elo && s.elo.hist || []).filter(h => h.t > now - M); const eb = (s.elo && s.elo.hist || []).filter(h => h.t <= now - M).slice(-1)[0];
  const ed = eh.length ? eh[eh.length - 1].r - (eb ? eb.r : eh[0].p0 ?? eh[0].r) : 0;
  const L = A.levelInfo ? A.levelInfo() : null;
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
  await (document.fonts ? document.fonts.ready : 0);
  const F = (w, z) => x.font = `${w} ${z}px 'Instrument Sans', system-ui, sans-serif`;
  const g = x.createRadialGradient(W * .3, -100, 50, W * .3, -100, 1400); g.addColorStop(0, '#22306a'); g.addColorStop(.7, '#0a0e1c'); g.addColorStop(1, '#070a14'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = '#f1cf86'; F(700, 34); x.fillText('NextMove', 80, 110);
  x.fillStyle = '#eceefb'; F(800, 92); x.fillText(new Date().toLocaleDateString(undefined, { month: 'long' }), 80, 240); F(600, 46); x.fillStyle = '#8990b0'; x.fillText('my month in chess', 80, 300);
  const tiles = [['Games', games.length, `${won} won`], ['Accuracy', acc ?? '–', best ? `best ${best}` : 'avg'], ['Rating vs bots', s.elo ? NMRating.fmt(s.elo) : '–', ed ? `${ed > 0 ? '+' : ''}${ed} this month` : ''], ['Puzzles', ph.length, `${ph.filter(h => h.ok).length} first try`], ['Puzzle rating', NMRating.fmt(s.puz), ''], ['Level', L ? L.L : '–', L ? L.title : '']];
  tiles.forEach(([a, b, d], i) => { const cx = 80 + (i % 2) * 470, cy = 380 + Math.floor(i / 2) * 260;
    x.fillStyle = 'rgba(150,166,232,.08)'; x.beginPath(); x.roundRect(cx, cy, 440, 230, 28); x.fill();
    x.fillStyle = '#8990b0'; F(600, 30); x.fillText(a, cx + 34, cy + 60); x.fillStyle = '#eceefb'; F(800, 96); x.fillText(String(b), cx + 34, cy + 160); x.fillStyle = '#f1cf86'; F(600, 28); x.fillText(String(d), cx + 34, cy + 205); });
  x.fillStyle = '#8990b0'; F(600, 30); x.fillText('Every mistake becomes your next move · nextmove.gg', 80, H - 80);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  A.shareBlob(blob, 'nextmove-month.png', 'My month on NextMove');
}
$('#monthShare').onclick = () => monthCard();
$('#pgnExport').onclick = () => {
  const s = S(); let list = s.games.filter(g => g.pgn); const lim = A.plus && !A.plus();
  if (lim) list = list.slice(-20);
  if (!list.length) { A.toast('No games to download yet'); return; }
  const blob = new Blob([list.map(g => g.pgn.trim()).join('\n\n') + '\n'], { type: 'application/x-chess-pgn' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `nextmove-games-${A.today()}.pgn`; document.body.appendChild(a); a.click(); a.remove();
  if (lim && s.games.length > 20) A.toast('Downloaded your last 20 games. Plus downloads your whole history.');
};
/* ---------- NextMove Rating: one tile per online pool, and a chart per pool ---------- */
function onlineTiles() {
  const on = A.onlineRatings ? A.onlineRatings() : {};
  return ['bullet', 'blitz', 'rapid'].filter(k => on[k] && on[k].n).map(k => [`${NMRating.POOLS[k]} rating`, `${on[k].r}${(on[k].rd || 0) > NMRating.PROV_RD ? '?' : ''}`, `±${Math.round(on[k].rd || 0)} · ${on[k].n} rated game${on[k].n === 1 ? '' : 's'} online${on[k].best ? ` · best ${on[k].best}` : ''}`]);
}
const RC = { pool: null, online: null, loading: false };
async function loadOnlineHist() {
  if (RC.online || RC.loading || !window.NM_WEB || !window.NM_USER || !NM_USER() || !window.NM_API) return;
  RC.loading = true; try { RC.online = (await NM_API('/ratings')).hist || {}; } catch (e) { RC.online = {}; } RC.loading = false; ratingChart();
}
function ratingChart() {
  const s = S(); const series = {};
  for (const k of ['bullet', 'blitz', 'rapid']) if (RC.online && (RC.online[k] || []).length) series[k] = RC.online[k].map(h => h.r);
  if (s.elo && (s.elo.hist || []).length) series.bots = s.elo.hist.map(h => h.r);
  series.puzzles = s.puz.hist.map(h => h.r);
  const keys = Object.keys(series); if (!keys.includes(RC.pool)) RC.pool = keys.find(k => k !== 'puzzles' && series[k].length >= 2) || 'puzzles';
  const seg = $('#rpools'); if (seg) { seg.hidden = keys.length < 2; seg.innerHTML = keys.map(k => `<button type="button" class="${k === RC.pool ? 'on' : ''}" data-pool="${k}">${NMRating.POOLS[k]}</button>`).join(''); }
  const title = { puzzles: 'Puzzle rating', bots: 'Rating vs bots' }[RC.pool] || `${NMRating.POOLS[RC.pool]} rating`;
  const t = $('#rtitle'); if (t) t.textContent = title;
  line($('#rchart'), series[RC.pool], title);
  loadOnlineHist();
}
document.addEventListener('click', e => { const b = e.target.closest('#rpools [data-pool]'); if (b) { RC.pool = b.dataset.pool; ratingChart(); } });
function line(svg, vals, label) {
  const W = svg.clientWidth, H = svg.clientHeight; if (!W) return;
  if (vals.length < 2) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" class="gt">Not enough data yet</text>`; return; }
  const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * .15 || 10, a = lo - pad, b = hi + pad;
  const L = 40, Rr = 8, Tp = 10, B = 10;
  const x = i => L + i / (vals.length - 1) * (W - L - Rr), y = v => Tp + (1 - (v - a) / (b - a)) * (H - Tp - B);
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const ticks = [lo, (lo + hi) / 2, hi].map(v => Math.round(v));
  svg.innerHTML = ticks.map(t => `<line x1="${L}" x2="${W - Rr}" y1="${y(t)}" y2="${y(t)}" class="gg"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" class="gt">${t}</text>`).join('') + `<path d="${d}" class="gl"/><circle cx="${x(vals.length - 1)}" cy="${y(vals[vals.length - 1])}" r="3.5" class="gd"/>`;
}
const ro = new ResizeObserver(() => { if (A.cur() === 'progress') render(); }); ro.observe($('#rchart'));
A.views.progress = { enter: render, refresh() { if (A.cur() === 'progress') render(); } };
}
