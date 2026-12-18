/**
 * NextMove — Cloudflare Worker.
 * Serves the static app, plus a small API:
 *   POST /api/signup, /api/login, /api/logout   accounts (username + password)
 *   GET  /api/me                                current account
 *   GET/PUT /api/state                          the player's saved progress (one JSON blob)
 *   GET  /api/lobby                             WebSocket matchmaking: seek a game, get paired with a room code
 *   GET  /api/room/:code                        WebSocket room for an online game (Durable Object)
 *   GET  /api/ratings                           your NextMove Ratings and their history (online pools)
 */
import { DurableObject } from 'cloudflare:workers';
import '../app/chess.js';     // same move rules as the browser
import '../app/rating.js';    // same Glicko-2 as the browser
const Chess = globalThis.Chess;
const NMR = globalThis.NMRating;

const SESSION_DAYS = 90;
const MAX_STATE_BYTES = 900_000;
const PBKDF2_ITERATIONS = 100_000;
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const error = (message, status = 400) => json({ error: message }, status);

const enc = new TextEncoder();
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const randomHex = bytes => toHex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async text => toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256);
  return toHex(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Simple fixed-window limiter backed by D1 (per IP and per username).
async function allowAttempt(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT n, reset FROM attempts WHERE key = ?').bind(key).first();
  if (!row || row.reset < now) {
    await env.DB.prepare('INSERT OR REPLACE INTO attempts (key, n, reset) VALUES (?, 1, ?)').bind(key, now + windowMs).run();
    return true;
  }
  if (row.n >= limit) return false;
  await env.DB.prepare('UPDATE attempts SET n = n + 1 WHERE key = ?').bind(key).run();
  return true;
}

async function createSession(env, userId) {
  const token = randomHex(32);
  const expires = Date.now() + SESSION_DAYS * 864e5;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)').bind(await sha256(token), userId, expires).run();
  return token;
}

async function currentUser(request, env) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    'SELECT u.id, u.username, s.expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).bind(await sha256(token)).first();
  if (!row || row.expires < Date.now()) return null;
  return { id: row.id, username: row.username, tokenHash: await sha256(token) };
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}


/* ---------- recovery codes: the way back in if you forget your password ---------- */
const RC_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I
function newRecoveryCode() { const b = crypto.getRandomValues(new Uint8Array(16)); let s = ''; for (let i = 0; i < 16; i++) { s += RC_ALPHA[b[i] % 32]; if (i % 4 === 3 && i < 15) s += '-'; } return s; }
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function setRecovery(env, userId) {
  const code = newRecoveryCode(); const salt = randomHex(16);
  await env.DB.prepare('UPDATE users SET recovery_hash = ?, recovery_salt = ? WHERE id = ?').bind(await hashPassword(normCode(code), salt), salt, userId).run();
  return code;
}
async function recover(request, env) {
  const body = await readBody(request);
  const username = String(body?.username || '').trim(); const code = normCode(body?.code); const password = String(body?.password || '');
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowAttempt(env, `recover-ip:${ip}`, 10, 3600e3)) || !(await allowAttempt(env, `recover-user:${username.toLowerCase()}`, 5, 3600e3))) return error('Too many attempts. Try again in an hour.', 429);
  if (password.length < 8) return error('Use at least 8 characters for your new password.');
  if (password.length > 200) return error('That password is too long.');
  const u = await env.DB.prepare('SELECT id, username, recovery_hash, recovery_salt FROM users WHERE username = ?').bind(username).first();
  if (!u || !u.recovery_hash || !timingSafeEqual(await hashPassword(code, u.recovery_salt), u.recovery_hash)) return error('That username and recovery code don’t match.', 401);
  const salt = randomHex(16);
  await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(password, salt), salt, u.id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id).run();
  const fresh = await setRecovery(env, u.id);   // each code works once
  return json({ token: await createSession(env, u.id), user: { id: u.id, username: u.username }, recoveryCode: fresh });
}

/* ---------- daily stats: plain counters, no cookies, no IPs stored ---------- */
const STAT_KEYS = new Set(['visit', 'game_bot', 'game_online', 'game_local', 'review', 'puzzle', 'drill', 'course', 'import', 'share', 'install', 'signup', 'plus_view', 'plus_buy']);
async function bump(env, k, by = 1) { const day = new Date().toISOString().slice(0, 10); await env.DB.prepare('INSERT INTO daily_stats (day, k, n) VALUES (?, ?, ?) ON CONFLICT(day, k) DO UPDATE SET n = n + excluded.n').bind(day, k, by).run(); }
async function event(request, env) {
  const body = await readBody(request); const k = String(body?.k || '');
  if (!STAT_KEYS.has(k) || k === 'signup') return error('Unknown event.');
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowAttempt(env, `ev:${k}:${ip}`, k === 'visit' ? 5 : 300, 86400e3))) return json({ ok: true });
  await bump(env, k); return json({ ok: true });
}

/* ---------- site traffic: page views and time on page for nextmove.gg, autogatetogate.com and silentgambit.net ----------
 * Each page sends one ping when it opens and one with how long it was on screen when it's hidden or closed (web/pulse.js).
 * No cookies and nothing saved in the visitor's browser. IP addresses are never stored: a visitor is a hash of
 * IP + browser + site with a random salt that is replaced every day and deleted the next, so visits can't be linked
 * across days or traced back to a person. */
const PV_SITES = { 'nextmove.gg': 'nextmove', 'www.nextmove.gg': 'nextmove', 'autogatetogate.com': 'gatetogate', 'www.autogatetogate.com': 'gatetogate', 'silentgambit.net': 'silentgambit', 'www.silentgambit.net': 'silentgambit' };
const PV_BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|scan|python|curl|wget|httpclient|java\/|go-http|okhttp|axios|node-fetch|phantom|puppeteer|playwright|selenium/i;
const PV_MAX_MS = 4 * 3600e3;
const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const clip = (v, n, re) => { const s = String(v ?? '').slice(0, n); return re && !re.test(s) ? '' : s; };
async function pageview(request, env) {
  // The site is taken from the browser's Origin (or Referer) header, never from the message, so other sites can't post into these stats.
  const host = hostOf(request.headers.get('origin') || '') || hostOf(request.headers.get('referer') || '');
  const site = PV_SITES[host];
  const done = () => new Response(null, { status: 204, headers: site ? { 'access-control-allow-origin': 'https://' + host, 'vary': 'origin' } : {} });
  if (request.method === 'OPTIONS') return done();
  const ua = request.headers.get('user-agent') || '';
  if (!site || !ua || PV_BOT.test(ua)) return done();
  const text = await request.text();
  if (text.length > 2000) return done();
  let b; try { b = JSON.parse(text); } catch { return done(); }
  const id = clip(b?.id, 32, /^[0-9a-f]{16,32}$/);
  if (!id) return done();
  const now = Date.now();
  if (b.e === 'e') {   // time on page: keep the longest report for this view, only for views from the last 12 hours
    const d = Math.round(Number(b.d));
    if (d > 0) await env.DB.prepare('UPDATE pageviews SET dur = MAX(dur, ?) WHERE id = ? AND site = ? AND t > ?').bind(Math.min(d, PV_MAX_MS), id, site, now - 12 * 3600e3).run();
    return done();
  }
  if (b.e !== 's') return done();
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowAttempt(env, `pv:${ip}`, 500, 86400e3))) return done();
  const day = new Date(now).toISOString().slice(0, 10);
  await env.DB.prepare('INSERT OR IGNORE INTO pv_salt (day, salt) VALUES (?, ?)').bind(day, randomHex(32)).run();
  const salt = (await env.DB.prepare('SELECT salt FROM pv_salt WHERE day = ?').bind(day).first())?.salt;
  if (!salt) return done();
  const v = (await sha256(`${salt}|${ip}|${ua}|${site}`)).slice(0, 16);
  let path = clip(b.p, 150).split(/[?#]/)[0].replace(/\/index\.html$/, '/');
  if (!path.startsWith('/')) path = '/';
  const ref = hostOf(clip(b.r, 500)).replace(/^www\./, '');
  const utm = clip(b.u, 40, /^[\w.-]+$/).toLowerCase();
  const src = utm || (ref ? (PV_SITES[ref] === site ? '-' : ref) : '');   // '-' = clicked through from another page of the same site
  const camp = clip(b.c, 60, /^[\w .-]+$/);
  const country = clip(request.cf?.country, 2, /^[A-Z0-9]{2}$/);
  const device = /iPad|Tablet/i.test(ua) ? 'tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'mobile' : 'desktop';
  await env.DB.prepare('INSERT OR IGNORE INTO pageviews (id, t, day, site, path, src, camp, country, device, v, dur) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .bind(id, now, day, site, path, src, camp, country, device, v).run();
  return done();
}
async function traffic(url, env) {
  const days = Math.max(1, Math.min(90, Math.round(Number(url.searchParams.get('days'))) || 30));
  const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
  const all = sql => env.DB.prepare(sql).bind(since).all().then(r => r.results);
  const ms = 'SUM(CASE WHEN dur > 0 THEN MIN(dur, 1800000) ELSE 0 END) AS ms, SUM(dur > 0) AS timed';   // one view counts at most 30 minutes in averages
  const [daily, pages, sources, countries, devices] = await Promise.all([
    all(`SELECT day, site, COUNT(*) AS views, COUNT(DISTINCT v) AS visitors, ${ms} FROM pageviews WHERE day >= ? GROUP BY day, site`),
    all(`SELECT site, path, COUNT(*) AS views, ${ms} FROM pageviews WHERE day >= ? GROUP BY site, path ORDER BY views DESC LIMIT 300`),
    all(`SELECT site, CASE WHEN src = '' THEN '(direct)' ELSE src END AS k, COUNT(DISTINCT day || v) AS n FROM pageviews WHERE day >= ? AND src != '-' GROUP BY site, k ORDER BY n DESC LIMIT 300`),
    all(`SELECT site, CASE WHEN country = '' THEN '??' ELSE country END AS k, COUNT(DISTINCT day || v) AS n FROM pageviews WHERE day >= ? GROUP BY site, k ORDER BY n DESC LIMIT 300`),
    all(`SELECT site, device AS k, COUNT(DISTINCT day || v) AS n FROM pageviews WHERE day >= ? GROUP BY site, k ORDER BY n DESC`)
  ]);
  return json({ days, since, daily, pages, sources, countries, devices });
}

async function signup(request, env) {
  const body = await readBody(request);
  const username = String(body?.username || '').trim();
  const password = String(body?.password || '');
  if (!USERNAME_RE.test(username)) return error('Usernames are 3–20 letters, numbers, - or _.');
  if (password.length < 8) return error('Use at least 8 characters for your password.');
  if (password.length > 200) return error('That password is too long.');
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowAttempt(env, `signup:${ip}`, 10, 3600e3))) return error('Too many sign-ups from here. Try again later.', 429);
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first();
  if (exists) return error('That username is taken.', 409);
  const id = crypto.randomUUID();
  const salt = randomHex(16);
  await env.DB.prepare('INSERT INTO users (id, username, pass_hash, salt, created) VALUES (?, ?, ?, ?, ?)')
    .bind(id, username, await hashPassword(password, salt), salt, Date.now()).run();
  const recoveryCode = await setRecovery(env, id); await bump(env, 'signup').catch(() => { });
  return json({ token: await createSession(env, id), user: { id, username }, recoveryCode }, 201);
}

async function login(request, env) {
  const body = await readBody(request);
  const username = String(body?.username || '').trim();
  const password = String(body?.password || '');
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allowAttempt(env, `login-ip:${ip}`, 30, 900e3)) || !(await allowAttempt(env, `login-user:${username.toLowerCase()}`, 10, 900e3)))
    return error('Too many attempts. Wait 15 minutes and try again.', 429);
  const user = await env.DB.prepare('SELECT id, username, pass_hash, salt FROM users WHERE username = ?').bind(username).first();
  if (!user || !timingSafeEqual(await hashPassword(password, user.salt), user.pass_hash)) return error('Wrong username or password.', 401);
  return json({ token: await createSession(env, user.id), user: { id: user.id, username: user.username } });
}


/* ---------- game import (public chess.com / Lichess data) ---------- */
const UA = { 'User-Agent': 'NextMove/1.0 (+https://nextmove.gg; chess training site)' };
function pgnTag(pgn, tag) { const m = pgn.match(new RegExp('\\[' + tag + ' "([^"]*)"\\]')); return m ? m[1] : ''; }
async function importGames(url, env, ctx) {
  const site = url.searchParams.get('site'); const user = (url.searchParams.get('user') || '').trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) return error('Enter a valid username.');
  if (!['chesscom', 'lichess'].includes(site)) return error('Pick Chess.com or Lichess.');
  // ago = months back (0–24): games from around then instead of the latest, for "you from 3 months ago" bots
  const ago = Math.max(0, Math.min(24, parseInt(url.searchParams.get('ago') || '0', 10) || 0));
  const until = new Date(); until.setUTCDate(1); until.setUTCHours(0, 0, 0, 0); until.setUTCMonth(until.getUTCMonth() - ago + 1);   // start of the month after the target
  const cache = caches.default; const key = new Request(`https://cache.nextmove.gg/import/${site}/${user.toLowerCase()}${ago ? '/' + ago : ''}`);
  const hit = await cache.match(key); if (hit) return hit;
  let games = [];
  if (site === 'chesscom') {
    const ar = await fetch(`https://api.chess.com/pub/player/${user.toLowerCase()}/games/archives`, { headers: UA });
    if (ar.status === 404) return error('No Chess.com player with that username.', 404);
    if (!ar.ok) return error('Chess.com did not answer. Try again in a minute.', 502);
    const ym = a => { const m = /\/(\d{4})\/(\d{2})$/.exec(a); return m ? Date.UTC(+m[1], +m[2] - 1, 1) : 0; };
    const months = ((await ar.json()).archives || []).filter(a => !ago || ym(a) < until.getTime()).slice(-2).reverse();
    for (const m of months) {
      const r = await fetch(m, { headers: UA }); if (!r.ok) continue;
      const list = ((await r.json()).games || []).filter(g => g.pgn && (g.rules || 'chess') === 'chess').reverse();
      for (const g of list) {
        const me = g.white.username.toLowerCase() === user.toLowerCase() ? 'w' : 'b';
        const mine = me === 'w' ? g.white.result : g.black.result, theirs = me === 'w' ? g.black.result : g.white.result;
        const how = [mine, theirs].includes('checkmated') ? 'mate' : [mine, theirs].includes('resigned') ? 'resign' : [mine, theirs].includes('timeout') ? 'time' : [mine, theirs].includes('abandoned') ? 'abandon' : /agreed|repetition|stalemate|insufficient|50move|timevsinsufficient/.test(mine + theirs) ? 'draw' : 'other';
        const eco = pgnTag(g.pgn, 'ECOUrl') || ''; const opening = decodeURIComponent(eco.split('/').pop() || '').replace(/-/g, ' ').replace(/\s+\d+\.{1,3}.*$/, '').replace(/\s+(with|\d).*$/i, '').trim();
        games.push({ id: 'cc-' + (g.uuid || g.url), site, url: g.url, pgn: g.pgn, white: g.white.username, black: g.black.username, whiteElo: g.white.rating, blackElo: g.black.rating, result: pgnTag(g.pgn, 'Result') || '*', date: (pgnTag(g.pgn, 'Date') || '').replace(/\./g, '-'), time: g.time_class || '', end: g.end_time || 0, me, how, opening });
        if (games.length >= 40) break;
      }
      if (games.length >= 40) break;
    }
  } else {
    const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=40&pgnInJson=true&clocks=false&evals=false&opening=true${ago ? `&until=${until.getTime()}` : ''}`, { headers: { ...UA, Accept: 'application/x-ndjson' } });
    if (r.status === 404) return error('No Lichess player with that username.', 404);
    if (!r.ok) return error('Lichess did not answer. Try again in a minute.', 502);
    const lines = (await r.text()).split('\n').filter(Boolean);
    for (const l of lines) {
      let g; try { g = JSON.parse(l); } catch (e) { continue; }
      if (g.variant && g.variant !== 'standard' && g.variant !== 'fromPosition') continue;
      const w = g.players.white, b = g.players.black; const wn = (w.user && w.user.name) || 'Anonymous', bn = (b.user && b.user.name) || 'Anonymous';
      const me = wn.toLowerCase() === user.toLowerCase() ? 'w' : 'b';
      const how = { mate: 'mate', resign: 'resign', outoftime: 'time', timeout: 'abandon', draw: 'draw', stalemate: 'draw' }[g.status] || 'other';
      const opening = g.opening && g.opening.name ? g.opening.name.split(':')[0].trim() : '';
      games.push({ id: 'li-' + g.id, site, url: 'https://lichess.org/' + g.id, pgn: g.pgn, white: wn, black: bn, whiteElo: w.rating, blackElo: b.rating, result: pgnTag(g.pgn || '', 'Result') || '*', date: new Date(g.createdAt).toISOString().slice(0, 10), time: g.speed || '', end: g.lastMoveAt || g.createdAt, me, how, opening });
    }
  }
  const res = json({ user, site, games, ago });
  res.headers.set('Cache-Control', 'public, max-age=300');
  ctx && ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function handleApi(request, env, url, ctx) {
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/import' && method === 'GET') return importGames(url, env, ctx);
  if (path === '/api/err' && method === 'POST') {   // client error reports, so we hear about breakage without waiting for players to tell us
    const b = await request.json().catch(() => ({})); const clip = (v, n) => String(v || '').slice(0, n);
    await env.DB.prepare('INSERT INTO errors (t, msg, src, ua, path) VALUES (?, ?, ?, ?, ?)').bind(Date.now(), clip(b.msg, 500), clip(b.src, 300), clip(request.headers.get('user-agent'), 200), clip(b.path, 100)).run();
    return json({ ok: true });
  }
  if (path.startsWith('/api/u/') && method === 'GET') return profile(decodeURIComponent(path.slice(7)), env);
  if (path === '/api/daily' && method === 'GET') return dailyBoard(url, env);
  if (path === '/api/billing/config' && method === 'GET') return json({ enabled: billingOn(env), price: '$2.99', yearly: env.STRIPE_PRICE_YEAR ? '$24.99' : null, trialDays: +(env.TRIAL_DAYS || 0) });
  if (path === '/api/stripe/webhook' && method === 'POST') return stripeWebhook(request, env);
  if (path === '/api/signup' && method === 'POST') return signup(request, env);
  if (path === '/api/recover' && method === 'POST') return recover(request, env);
  if (path === '/api/ev' && method === 'POST') return event(request, env);
  if (path === '/api/pv' && (method === 'POST' || method === 'OPTIONS')) return pageview(request, env);
  if (path === '/api/login' && method === 'POST') return login(request, env);

  if (path === '/api/lobby') {
    if (request.headers.get('upgrade') !== 'websocket') return error('Expected a WebSocket.', 426);
    return env.LOBBY.get(env.LOBBY.idFromName('main')).fetch(request);
  }

  if (path.startsWith('/api/room/')) {
    const code = path.slice('/api/room/'.length);
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(code)) return error('Bad room code.');
    if (request.headers.get('upgrade') !== 'websocket') return error('Expected a WebSocket.', 426);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    return stub.fetch(request);
  }

  const user = await currentUser(request, env);
  if (!user) return error('Not signed in.', 401);

  if (path === '/api/me' && method === 'GET') {
    const row = await env.DB.prepare('SELECT email, recovery_hash, plan, plan_until, founder, comp FROM users WHERE id = ?').bind(user.id).first();
    const plus = isAdmin(env, user.username) || !!row?.comp || (row?.plan === 'plus' && (row.plan_until || 0) > Date.now());
    return json({ user: { id: user.id, username: user.username, email: row?.email || null, hasRecovery: !!row?.recovery_hash, plan: plus ? 'plus' : 'free', planUntil: row?.plan_until || null, founder: !!row?.founder, comp: !!row?.comp, admin: isAdmin(env, user.username), ratings: pubAll(await getRatings(env, user.id)) } });
  }
  if (path === '/api/ratings' && method === 'GET') return ratingsApi(env, user);
  if (path.startsWith('/api/admin/')) return admin(path, method, request, env, user);
  if (path === '/api/friends') return friends(method, request, env, user);
  if (path === '/api/report' && method === 'POST') {
    const b = await request.json().catch(() => ({})); const clip = (v, n) => String(v || '').slice(0, n);
    if (!b.username) return error('Who are you reporting?');
    await env.DB.prepare('INSERT INTO reports (t, by_user, target, reason, note, gid) VALUES (?, ?, ?, ?, ?, ?)').bind(Date.now(), user.username, clip(b.username, 40), clip(b.reason, 40), clip(b.note, 500), clip(b.gid, 60)).run();
    return json({ ok: true });
  }
  if (path === '/api/daily' && method === 'POST') {
    const b = await request.json().catch(() => ({})); const d = new Date().toISOString().slice(0, 10);
    if (b.day !== d || !(b.ms > 1500 && b.ms < 3600e3)) return error('That result doesn’t look right.');
    await env.DB.prepare('INSERT INTO daily_results (day, user_id, username, ms, first) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, user_id) DO NOTHING').bind(d, user.id, user.username, Math.round(b.ms), b.first ? 1 : 0).run();
    return json({ ok: true });
  }
  if (path === '/api/billing/checkout' && method === 'POST') return checkout(request, env, user, await request.json().catch(() => ({})));
  if (path === '/api/billing/portal' && method === 'POST') return portal(request, env, user);
  if (path === '/api/recovery' && method === 'POST') return json({ recoveryCode: await setRecovery(env, user.id) });
  if (path === '/api/email' && method === 'PUT') {
    const body = await readBody(request); const email = String(body?.email || '').trim();
    if (email && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200)) return error('That email doesn’t look right.');
    await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(email || null, user.id).run();
    return json({ ok: true, email: email || null });
  }
  if (path === '/api/stats' && method === 'GET') {
    const admins = (env.ADMINS || '').toLowerCase().split(',').map(x => x.trim());
    if (!admins.includes(user.username.toLowerCase())) return error('Not allowed.', 403);
    const since = new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10);
    const rows = await env.DB.prepare('SELECT day, k, n FROM daily_stats WHERE day >= ? ORDER BY day').bind(since).all();
    const users = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    const plus = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE plan = 'plus' AND plan_until > ?").bind(Date.now()).first();
    const comp = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE comp = 1').first();
    const errs = await env.DB.prepare('SELECT t, msg, src, path FROM errors ORDER BY id DESC LIMIT 25').all();
    return json({ rows: rows.results, users: users.n, plus: plus.n, comp: comp.n, errors: errs.results });
  }
  if (path === '/api/traffic' && method === 'GET') {
    if (!isAdmin(env, user.username)) return error('Not allowed.', 403);
    return traffic(url, env);
  }
  if (path === '/api/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
    return json({ ok: true });
  }
  if (path === '/api/state' && method === 'GET') {
    const row = await env.DB.prepare('SELECT json, t FROM state WHERE user_id = ?').bind(user.id).first();
    return json(row ? { json: row.json, t: row.t } : { json: null, t: 0 });
  }
  if (path === '/api/state' && method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_STATE_BYTES) return error('Saved data is too large.', 413);
    let body;
    try { body = JSON.parse(text); } catch { return error('Bad JSON.'); }
    if (typeof body.json !== 'string') return error('Missing json.');
    const t = Number(body.t) || Date.now();
    await env.DB.prepare('INSERT INTO state (user_id, json, t) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, t = excluded.t WHERE excluded.t >= state.t')
      .bind(user.id, body.json, t).run();
    return json({ ok: true });
  }
  return error('Not found.', 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Always use HTTPS on the real site (same as Cloudflare's "Always Use HTTPS" toggle)
    if (url.protocol === 'http:' && (url.hostname.endsWith('nextmove.gg') || url.hostname.endsWith('.workers.dev'))) {
      return new Response(null, { status: 301, headers: { Location: `https://${url.host}${url.pathname}${url.search}`, 'X-Redirect': 'https' } });
    }
    if (url.pathname.startsWith('/api/')) {
      try { return await handleApi(request, env, url, ctx); }
      catch (e) { console.error(e); return error('Server error.', 500); }
    }
    if (/^\/u\/[A-Za-z0-9_-]{2,24}\/?$/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/profile', url), request));   // public profiles
    return env.ASSETS.fetch(request);
  },
  // Daily cleanup of expired sessions and old rate-limit rows.
  async scheduled(_event, env) {
    const now = Date.now();
    await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now).run();
    await env.DB.prepare('DELETE FROM attempts WHERE reset < ?').bind(now).run();
    await env.DB.prepare('DELETE FROM errors WHERE id NOT IN (SELECT id FROM errors ORDER BY id DESC LIMIT 1000)').run();
    // traffic: yesterday's visitor salt goes (so old visits can never be re-linked), page views are kept for 400 days
    await env.DB.prepare('DELETE FROM pv_salt WHERE day < ?').bind(new Date(now).toISOString().slice(0, 10)).run();
    await env.DB.prepare('DELETE FROM pageviews WHERE t < ?').bind(now - 400 * 864e5).run();
  }
};

/* ---------- NextMove Rating (online pools: bullet, blitz, rapid) ----------
 * The server owns online ratings. The game room records every move as each player makes it, replays
 * them with the same rules as the browser, decides the result itself (board, resignation, or its own
 * clock), and only then updates both ratings. Neither browser can report a win it didn't earn. */
const clampN = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
async function userFromToken(env, token) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ''))) return null;
  const row = await env.DB.prepare('SELECT u.id, u.username, s.expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(await sha256(token)).first();
  return row && row.expires >= Date.now() ? { id: row.id, username: row.username } : null;
}
async function getRatings(env, userId) {
  const r = await env.DB.prepare('SELECT pool, r, rd, vol, n, t, best FROM ratings WHERE user_id = ?').bind(userId).all();
  const out = {}; for (const x of r.results || []) out[x.pool] = { r: x.r, rd: x.rd, vol: x.vol, n: x.n, t: x.t, best: x.best }; return out;
}
const pub = p => p ? { r: Math.round(p.r), rd: Math.round(NMR.rdNow(p)), n: p.n || 0, prov: NMR.prov(p), best: p.best || null } : null;
const pubAll = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, pub(v)]));
async function ratingsApi(env, user) {
  const rows = await env.DB.prepare(`SELECT t, pool, result, white_id, white_name, black_name, white_after, black_after, white_before, black_before FROM rated_games
    WHERE white_id = ? OR black_id = ? ORDER BY t DESC LIMIT 300`).bind(user.id, user.id).all();
  const hist = {};
  for (const g of (rows.results || []).reverse()) {
    const w = g.white_id === user.id; (hist[g.pool] = hist[g.pool] || []).push({ t: g.t, r: w ? g.white_after : g.black_after, d: w ? g.white_after - g.white_before : g.black_after - g.black_before, opp: w ? g.black_name : g.white_name, res: g.result === '1/2-1/2' ? 'd' : (g.result === '1-0') === w ? 'w' : 'l' });
  }
  return json({ ratings: pubAll(await getRatings(env, user.id)), hist });
}
// every pool for a profile; the headline is the pool with the most games in the last 30 days
async function profileRatings(env, userId, st) {
  const pools = pubAll(await getRatings(env, userId)); const since = Date.now() - 30 * 864e5;
  const c = await env.DB.prepare('SELECT pool, COUNT(*) AS n FROM rated_games WHERE t > ? AND (white_id = ? OR black_id = ?) GROUP BY pool').bind(since, userId, userId).all();
  const recent = Object.fromEntries((c.results || []).map(x => [x.pool, x.n]));
  if (st.elo && isFinite(st.elo.r)) { pools.bots = pub(NMR.ensure({ ...st.elo })); recent.bots = (st.elo.hist || []).filter(h => h.t > since).length; }
  if (st.puz && isFinite(st.puz.r) && (st.puz.hist || []).length) { pools.puzzles = pub(NMR.ensure({ ...st.puz })); recent.puzzles = (st.puz.hist || []).filter(h => h.t > since).length / 10; }
  const headline = Object.keys(pools).sort((a, b) => (recent[b] || 0) - (recent[a] || 0) || (pools[b].n || 0) - (pools[a].n || 0))[0] || null;
  return { pools, headline };
}
const flipC = c => c === 'w' ? 'b' : 'w';
const hostColorOf = (cfg, round) => round % 2 === 0 ? cfg.hostColor0 : flipC(cfg.hostColor0);
const uciOf = m => m.from + m.to + (m.promotion || '');
function replay(moves) { const c = new Chess(); for (const u of moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); return c; }
// can this side still checkmate? (a lone king, or king and one minor piece, can't)
function canMate(board, color) {
  const mine = board.board().flat().filter(p => p && p.color === color && p.type !== 'k');
  return !(mine.length === 0 || (mine.length === 1 && (mine[0].type === 'n' || mine[0].type === 'b')));
}
const GRACE = 5000;   // extra time before the server calls a flag, so lag never costs anyone a game
const LAG = 300;      // per move, time in transit isn't charged to the player

/**
 * One Durable Object per game code. Everyone connected gets the full list of
 * peers' presence whenever it changes, and "emit" messages are relayed to the others.
 * Rated games (set up by the Lobby) are also judged and rated here.
 * Uses WebSocket hibernation, so idle games cost nothing.
 */
export class GameRoom extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/__setup' && request.method === 'POST') {   // only the Lobby can reach this path; players always arrive at /api/room/…
      await this.ctx.storage.put('cfg', await request.json());
      return new Response('ok');
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: crypto.randomUUID(), presence: null, uid: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  peers(exclude) {
    return this.ctx.getWebSockets().filter(ws => ws !== exclude).map(ws => ws.deserializeAttachment()).filter(a => a && a.presence);
  }

  broadcastPeers(exclude) {
    const peers = this.peers(exclude);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const me = ws.deserializeAttachment();
      try { ws.send(JSON.stringify({ t: 'peers', peers: peers.map(p => ({ id: p.id, you: p.id === me?.id, presence: p.presence })) })); } catch { }
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 64_000) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const me = ws.deserializeAttachment() || { id: crypto.randomUUID() };
    if (msg.t === 'presence' && msg.p && typeof msg.p === 'object') {
      ws.serializeAttachment({ ...me, presence: msg.p });
      this.broadcastPeers();
      try { await this.judge(ws, msg.p); } catch (e) { console.error('judge', e); }
    } else if (msg.t === 'auth') {   // who is on this socket (for rated games)
      const u = await userFromToken(this.env, msg.tok).catch(() => null);
      ws.serializeAttachment({ ...(ws.deserializeAttachment() || me), uid: u ? u.id : null });
      const g = await this.ctx.storage.get('g');   // came back after the game ended: send the result again
      if (u && g && g.done && g.rated && g.rated[u.id]) { try { ws.send(JSON.stringify({ t: 'emit', topic: 'rated', data: g.rated[u.id] })); } catch { } }
    } else if (msg.t === 'emit' && typeof msg.topic === 'string') {
      const out = JSON.stringify({ t: 'emit', topic: msg.topic, data: msg.data });
      for (const other of this.ctx.getWebSockets()) if (other !== ws) { try { other.send(out); } catch { } }
    } else if (msg.t === 'ping') {
      ws.send('{"t":"pong"}');
    }
  }

  newRound(round, cfg) {
    const t = NMR.TC[cfg.tc];
    return { round, moves: [], clk: t ? { w: t[0] * 1000, b: t[0] * 1000 } : null, inc: t ? t[1] * 1000 : 0, turnAt: null, done: false };
  }

  // Take this player's new moves (only theirs, only legal ones), then see whether the game is over.
  async judge(ws, st) {
    const cfg = await this.ctx.storage.get('cfg'); if (!cfg || !cfg.rated) return;
    const me = ws.deserializeAttachment();
    const role = !me || !me.uid ? null : me.uid === cfg.host.id ? 'host' : me.uid === cfg.guest.id ? 'guest' : null;
    if (!role) return;
    let g = (await this.ctx.storage.get('g')) || this.newRound(0, cfg);
    const round = +st.round || 0;
    if (round !== g.round) {
      if (role !== 'host' || round !== g.round + 1) return;
      if (!g.done && g.moves.length) {   // a rematch started before this game ended: the host gave it up
        await this.finish(g, cfg, hostColorOf(cfg, g.round) === 'w' ? '0-1' : '1-0', 'resign');
      }
      g = this.newRound(round, cfg); await this.ctx.storage.put('g', g);
    }
    if (g.done || (!st.pgn && !st.result)) return;
    if ((+st.ply || 0) <= g.moves.length && !st.result) return;   // nothing new
    const color = role === 'host' ? hostColorOf(cfg, g.round) : flipC(hostColorOf(cfg, g.round));
    const sent = new Chess(); if (st.pgn && !sent.load_pgn(st.pgn)) return;
    const theirs = sent.history({ verbose: true }).map(uciOf);
    for (let i = 0; i < Math.min(theirs.length, g.moves.length); i++) if (theirs[i] !== g.moves[i]) return;   // not this game
    const now = Date.now(); let first = true, flagged = false;
    for (let i = g.moves.length; i < theirs.length; i++) {
      if ((i % 2 === 0 ? 'w' : 'b') !== color) break;   // the opponent's moves only count when the opponent sends them
      if (g.clk) {
        if (i >= 1) { g.clk[color] -= first ? Math.max(0, now - g.turnAt - LAG) : 0; if (g.clk[color] < -GRACE) { flagged = true; break; } }
        g.clk[color] += g.inc;
      }
      g.moves.push(theirs[i]); g.turnAt = now; first = false;
    }
    await this.ctx.storage.put('g', g);
    const board = replay(g.moves);
    if (flagged) return this.finish(g, cfg, canMate(board, flipC(color)) ? (color === 'w' ? '0-1' : '1-0') : '1/2-1/2', 'timeout');
    if (board.in_checkmate()) return this.finish(g, cfg, board.turn() === 'w' ? '0-1' : '1-0', 'checkmate');
    if (board.in_stalemate()) return this.finish(g, cfg, '1/2-1/2', 'stalemate');
    if (board.in_threefold_repetition()) return this.finish(g, cfg, '1/2-1/2', 'repetition');
    if (board.insufficient_material()) return this.finish(g, cfg, '1/2-1/2', 'insufficient');
    if (board.in_draw()) return this.finish(g, cfg, '1/2-1/2', 'fifty');
    // a player may end their own game (resign, or their own flag); a claimed win is checked by the server instead
    const selfLoss = (color === 'w' && st.result === '0-1') || (color === 'b' && st.result === '1-0');
    if (selfLoss) return this.finish(g, cfg, st.result, /time/i.test(st.resultText || '') ? 'timeout' : 'resign');
    if (g.clk && g.moves.length) { const to = g.moves.length % 2 ? 'b' : 'w'; await this.ctx.storage.setAlarm(g.turnAt + g.clk[to] + LAG + GRACE); }
  }

  // the server's own clock: whoever is to move and out of time loses (or draws, if the other side can't mate)
  async alarm() {
    const cfg = await this.ctx.storage.get('cfg'); const g = await this.ctx.storage.get('g');
    if (!cfg || !g || g.done || !g.moves.length || !g.clk) return;
    const to = g.moves.length % 2 ? 'b' : 'w'; const left = g.clk[to] - (Date.now() - g.turnAt - LAG);
    if (left > -GRACE) { await this.ctx.storage.setAlarm(Date.now() + left + GRACE + 50); return; }
    const board = replay(g.moves); const win = flipC(to);
    await this.finish(g, cfg, canMate(board, win) ? (win === 'w' ? '1-0' : '0-1') : '1/2-1/2', 'timeout');
  }

  async finish(g, cfg, result, reason) {
    g.done = true; g.result = result; g.reason = reason; await this.ctx.storage.put('g', g);
    await this.ctx.storage.deleteAlarm();
    const hc = hostColorOf(cfg, g.round); const W = hc === 'w' ? cfg.host : cfg.guest, B = hc === 'w' ? cfg.guest : cfg.host;
    const base = { round: g.round, result, reason, pool: cfg.pool };
    if (g.moves.length < 2) {   // abort rule: games ending before move 2 don't count
      g.rated = { [W.id]: { ...base, aborted: true }, [B.id]: { ...base, aborted: true } };
    } else {
      g.rated = await rateGame(this.env, { cfg, W, B, result, reason, moves: g.moves, base });
    }
    await this.ctx.storage.put('g', g);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment(); const d = a && a.uid && g.rated[a.uid];
      if (d) { try { ws.send(JSON.stringify({ t: 'emit', topic: 'rated', data: d })); } catch { } }
    }
  }

  async webSocketClose(ws) { try { ws.close(); } catch { } this.broadcastPeers(ws); }
  async webSocketError(ws) { this.broadcastPeers(ws); }
}

async function rateGame(env, { cfg, W, B, result, reason, moves, base }) {
  const now = Date.now(), pool = cfg.pool;
  const load = p => env.DB.prepare('SELECT r, rd, vol, n, t, best FROM ratings WHERE user_id = ? AND pool = ?').bind(p.id, pool).first();
  const [rw, rb] = await Promise.all([load(W), load(B)]);
  const pw = rw || NMR.fresh(W.seed || NMR.START), pb = rb || NMR.fresh(B.seed || NMR.START);
  const sw = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
  const nw = NMR.rate(pw, [{ r: pb.r, rd: NMR.rdNow(pb, now), s: sw }], now), nb = NMR.rate(pb, [{ r: pw.r, rd: NMR.rdNow(pw, now), s: 1 - sw }], now);
  // repeat-opponent cap: after 3 rated games against the same person in a day, half the change
  const day0 = new Date(now).setUTCHours(0, 0, 0, 0);
  const prior = await env.DB.prepare('SELECT COUNT(*) AS n FROM rated_games WHERE t >= ? AND ((white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?))').bind(day0, W.id, B.id, B.id, W.id).first();
  const capped = (prior?.n || 0) >= 3;
  for (const [n, p] of [[nw, pw], [nb, pb]]) {
    if (capped) n.r = p.r + (n.r - p.r) / 2;
    n.r = clampN(Math.round(n.r), 100, 3400); n.rd = Math.round(n.rd * 10) / 10; n.vol = Math.round(n.vol * 1e6) / 1e6;
    n.best = n.rd <= NMR.PROV_RD ? Math.max(p.best || 0, n.r) : (p.best || null);
  }
  const board = replay(moves);
  board.header('Event', 'NextMove rated game', 'Site', 'https://nextmove.gg', 'Date', new Date(now).toISOString().slice(0, 10).replace(/-/g, '.'), 'White', W.name, 'Black', B.name, 'Result', result, 'TimeControl', cfg.tc, 'WhiteElo', String(Math.round(pw.r)), 'BlackElo', String(Math.round(pb.r)));
  const up = (id, n) => env.DB.prepare(`INSERT INTO ratings (user_id, pool, r, rd, vol, n, t, best) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, pool) DO UPDATE SET r = excluded.r, rd = excluded.rd, vol = excluded.vol, n = excluded.n, t = excluded.t, best = excluded.best`).bind(id, pool, n.r, n.rd, n.vol, n.n, now, n.best);
  await env.DB.batch([up(W.id, nw), up(B.id, nb),
    env.DB.prepare(`INSERT INTO rated_games (id, t, pool, tc, white_id, black_id, white_name, black_name, result, reason, plies, white_before, black_before, white_after, black_after, pgn)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), now, pool, cfg.tc, W.id, B.id, W.name, B.name, result, reason, moves.length, Math.round(pw.r), Math.round(pb.r), nw.r, nb.r, board.pgn())]);
  // sandbagging check: many quick losses in a day get flagged in the admin Reports tab (never an automatic action)
  if (sw !== 0.5 && moves.length < 20 && (reason === 'resign' || reason === 'timeout')) {
    const L = sw === 1 ? B : W; const since = now - 864e5;
    const q = await env.DB.prepare(`SELECT COUNT(*) AS n FROM rated_games WHERE t > ? AND plies < 20 AND reason IN ('resign', 'timeout') AND ((white_id = ? AND result = '0-1') OR (black_id = ? AND result = '1-0'))`).bind(since, L.id, L.id).first();
    if ((q?.n || 0) >= 5) {
      const seen = await env.DB.prepare("SELECT id FROM reports WHERE target = ? AND reason = 'sandbagging' AND t > ?").bind(L.name, since).first();
      if (!seen) await env.DB.prepare('INSERT INTO reports (t, by_user, target, reason, note) VALUES (?, ?, ?, ?, ?)').bind(now, 'NextMove', L.name, 'sandbagging', `${q.n} quick rated losses (under 10 moves each, by resigning or running out of time) in the last 24 hours. Check before acting.`).run();
    }
  }
  const msg = (n, p, o, op) => ({ ...base, capped, you: { ...pub(n), d: n.r - Math.round(p.r) }, opp: { ...pub(o), d: o.r - Math.round(op.r) } });
  return { [W.id]: msg(nw, pw, nb, pb), [B.id]: msg(nb, pb, nw, pw) };
}

/**
 * Matchmaking. Players send {t:'seek', tc, r, name, tok}; waiting seeks live in each socket's attachment
 * (so hibernation keeps them). Signed-in players are paired on their server rating for that pool and play
 * rated; anyone not signed in plays unrated. A pair is made when the time controls match and the rating gap
 * fits a window that widens the longer either player waits. Both get the same fresh room code and a colour,
 * then play in a GameRoom exactly like a friend game.
 */
const LOBBY_TCS = ['1+0', '3+2', '5+3', '10+0'];
const ROOM_CH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ROOM_PREFIX = 'ks-';   // the app joins room 'ks-' + code (play.js joinRoom)
export class Lobby extends DurableObject {
  async fetch() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ seek: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'ping') { ws.send('{"t":"pong"}'); return; }
    if (m.t === 'cancel') { ws.serializeAttachment({ ...(ws.deserializeAttachment() || {}), seek: null }); return; }
    if (m.t !== 'seek' || !LOBBY_TCS.includes(m.tc)) return;
    // everything that waits on the database happens before pairing, so two seeks can't both take the same opponent
    let att = ws.deserializeAttachment() || {};
    const tokHash = m.tok ? await sha256(String(m.tok)) : null;
    if (att.tokHash !== tokHash) { const u = m.tok ? await userFromToken(this.env, m.tok).catch(() => null) : null; att = { ...att, tokHash, uid: u ? u.id : null, uname: u ? u.username : null, rt: null }; }
    const pool = NMR.pool(m.tc);
    if (att.uid && (!att.rt || att.rt.pool !== pool)) {
      const row = await this.env.DB.prepare('SELECT r FROM ratings WHERE user_id = ? AND pool = ?').bind(att.uid, pool).first();
      att.rt = { pool, r: row ? Math.round(row.r) : null };
    }
    const clientR = clampN(Math.round(+m.r) || NMR.START, 100, 3200);
    const r = att.uid && att.rt.r != null ? att.rt.r : clientR;
    const name = att.uname || String(m.name || 'Player').replace(/[\u0000-\u001f]/g, '').slice(0, 24) || 'Player';
    // first rated game in a pool starts from the player's rating vs bots (kept within 400–2000, wide ±)
    const seed = att.uid && att.rt.r == null ? clampN(clientR, 400, 2000) : null;
    const prev = (ws.deserializeAttachment() || {}).seek;
    const me = { tc: m.tc, r, name, uid: att.uid || null, seed, since: prev && prev.tc === m.tc ? prev.since : Date.now() };
    const now = Date.now(); let best = null, bestGap = Infinity;
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const a = other.deserializeAttachment(); if (!a || !a.seek || a.seek.tc !== me.tc) continue;
      if (me.uid && a.seek.uid === me.uid) continue;   // never against yourself in another tab
      const waited = Math.max(now - a.seek.since, now - me.since) / 1000;
      const gap = Math.abs(a.seek.r - me.r), window = 150 + waited * 25;   // ±150 at once, anyone after about a minute
      if (gap <= window && gap < bestGap) { best = other; bestGap = gap; }
    }
    if (!best) { ws.serializeAttachment({ ...att, seek: me }); ws.send('{"t":"waiting"}'); return; }
    const oa = best.deserializeAttachment(); const opp = oa.seek;
    best.serializeAttachment({ ...oa, seek: null }); ws.serializeAttachment({ ...att, seek: null });
    const bytes = crypto.getRandomValues(new Uint8Array(8)); let code = 'm';
    for (const b of bytes) code += ROOM_CH[b % ROOM_CH.length];
    const hostWhite = crypto.getRandomValues(new Uint8Array(1))[0] < 128;
    const rated = !!(me.uid && opp.uid);
    if (rated) {   // tell the room who's playing before either player gets there
      const cfg = { rated, tc: me.tc, pool, hostColor0: hostWhite ? 'w' : 'b', host: { id: opp.uid, name: opp.name, seed: opp.seed }, guest: { id: me.uid, name: me.name, seed: me.seed }, t: now };
      await this.env.ROOMS.get(this.env.ROOMS.idFromName(ROOM_PREFIX + code)).fetch('https://room/__setup', { method: 'POST', body: JSON.stringify(cfg) });
    }
    try { best.send(JSON.stringify({ t: 'match', code, role: 'host', color: hostWhite ? 'w' : 'b', tc: me.tc, rated, opp: { name: me.name, r: me.r, guest: !me.uid } })); } catch { }
    try { ws.send(JSON.stringify({ t: 'match', code, role: 'guest', color: hostWhite ? 'b' : 'w', tc: me.tc, rated, opp: { name: opp.name, r: opp.r, guest: !opp.uid } })); } catch { }
  }

  async webSocketClose(ws) { try { ws.close(); } catch { } }
  async webSocketError() { }
}

/* ---------- NextMove Plus billing (Stripe) ----------
 * Off until STRIPE_SECRET and STRIPE_PRICE are set (Cloudflare → Worker → Settings → Variables, as secrets).
 * STRIPE_WEBHOOK_SECRET verifies webhook calls. TRIAL_DAYS (optional) adds a free trial. */
const isAdmin = (env, name) => (env.ADMINS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean).includes(String(name).toLowerCase());
const billingOn = env => !!(env.STRIPE_SECRET && env.STRIPE_PRICE);
async function stripe(env, path, params) {
  const body = new URLSearchParams(); for (const [k, v] of Object.entries(params || {})) if (v != null) body.append(k, String(v));
  const r = await fetch('https://api.stripe.com/v1/' + path, { method: params ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + env.STRIPE_SECRET, 'content-type': 'application/x-www-form-urlencoded' }, body: params ? body : undefined });
  const d = await r.json(); if (!r.ok) throw new Error((d.error && d.error.message) || 'Stripe error'); return d;
}
async function checkout(request, env, user, body = {}) {
  if (!billingOn(env)) return error('NextMove Plus isn’t available yet.', 503);
  const origin = new URL(request.url).origin;
  const row = await env.DB.prepare('SELECT email, stripe_customer FROM users WHERE id = ?').bind(user.id).first();
  const price = body.period === 'year' && env.STRIPE_PRICE_YEAR ? env.STRIPE_PRICE_YEAR : env.STRIPE_PRICE;
  const p = { mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': 1, client_reference_id: user.id,
    'metadata[user_id]': user.id, 'subscription_data[metadata][user_id]': user.id, allow_promotion_codes: 'true',
    success_url: origin + '/?plus=welcome#home', cancel_url: origin + '/#home' };
  if (row?.stripe_customer) p.customer = row.stripe_customer; else if (row?.email) p.customer_email = row.email;
  if (+env.TRIAL_DAYS > 0) p['subscription_data[trial_period_days]'] = +env.TRIAL_DAYS;
  try { const s = await stripe(env, 'checkout/sessions', p); return json({ url: s.url }); } catch (e) { return error(e.message, 502); }
}
async function portal(request, env, user) {
  if (!billingOn(env)) return error('Billing isn’t set up yet.', 503);
  const row = await env.DB.prepare('SELECT stripe_customer FROM users WHERE id = ?').bind(user.id).first();
  if (!row?.stripe_customer) return error('No subscription found for this account.', 404);
  try { const s = await stripe(env, 'billing_portal/sessions', { customer: row.stripe_customer, return_url: new URL(request.url).origin + '/#progress' }); return json({ url: s.url }); } catch (e) { return error(e.message, 502); }
}
async function verifyStripe(request, env, raw) {
  const sig = request.headers.get('stripe-signature') || ''; const parts = Object.fromEntries(sig.split(',').map(x => x.split('=')));
  if (!env.STRIPE_WEBHOOK_SECRET || !parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - +parts.t) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(parts.t + '.' + raw)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  return sig.split(',').some(x => x === 'v1=' + hex);
}
async function stripeWebhook(request, env) {
  const raw = await request.text();
  if (!(await verifyStripe(request, env, raw))) return error('Bad signature.', 400);
  const ev = JSON.parse(raw); const o = ev.data && ev.data.object || {};
  const setPlan = async (where, val, until) => env.DB.prepare(`UPDATE users SET plan = ?, plan_until = ? WHERE ${where} = ?`).bind(until > Date.now() ? 'plus' : 'free', until, val).run();
  if (ev.type === 'checkout.session.completed' && o.client_reference_id) {
    await env.DB.prepare('UPDATE users SET stripe_customer = ? WHERE id = ?').bind(o.customer, o.client_reference_id).run();
    // the first 500 subscribers are Founders, for good
    const f = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE founder = 1').first();
    if ((f?.n || 0) < 500) await env.DB.prepare('UPDATE users SET founder = 1 WHERE id = ? AND founder IS NULL').bind(o.client_reference_id).run();
    if (o.subscription) { const sub = await stripe(env, 'subscriptions/' + o.subscription); await setPlan('id', o.client_reference_id, sub.current_period_end * 1000 + 3 * 864e5); }
    await bump(env, 'plus_buy');
  } else if (ev.type && ev.type.startsWith('customer.subscription.')) {
    const live = ['active', 'trialing', 'past_due'].includes(o.status) && ev.type !== 'customer.subscription.deleted';
    const until = live ? (o.current_period_end || (o.items && o.items.data && o.items.data[0] && o.items.data[0].current_period_end) || 0) * 1000 + 3 * 864e5 : Date.now() - 1;
    const uid = o.metadata && o.metadata.user_id;
    if (uid) { await env.DB.prepare('UPDATE users SET stripe_customer = COALESCE(stripe_customer, ?) WHERE id = ?').bind(o.customer, uid).run(); await setPlan('id', uid, until); }
    else await setPlan('stripe_customer', o.customer, until);
  }
  return json({ ok: true });
}

/* ---------- admin (usernames in ADMINS): see every account, grant or remove free Plus, reset, delete ---------- */
async function admin(path, method, request, env, user) {
  if (!isAdmin(env, user.username)) return error('Not allowed.', 403);
  if (path === '/api/admin/users' && method === 'GET') {
    const r = await env.DB.prepare(`SELECT u.id, u.username, u.created, u.email, u.plan, u.plan_until, u.comp, u.founder, u.stripe_customer,
      (SELECT MAX(expires) FROM sessions s WHERE s.user_id = u.id) AS last_session, (SELECT t FROM state st WHERE st.user_id = u.id) AS last_save,
      (SELECT GROUP_CONCAT(pool || ':' || CAST(ROUND(r) AS INTEGER) || ':' || n, ' ') FROM ratings rt WHERE rt.user_id = u.id) AS ratings
      FROM users u ORDER BY u.created DESC LIMIT 500`).all();
    return json({ users: r.results.map(u => ({ ...u, admin: isAdmin(env, u.username), plus: isAdmin(env, u.username) || !!u.comp || (u.plan === 'plus' && (u.plan_until || 0) > Date.now()) })) });
  }
  if (path === '/api/admin/reports' && method === 'GET') { const r = await env.DB.prepare('SELECT id, t, by_user, target, reason, note, gid, done FROM reports ORDER BY id DESC LIMIT 100').all(); return json({ reports: r.results }); }
  if (path === '/api/admin/report' && method === 'POST') { const b = await request.json().catch(() => ({})); await env.DB.prepare('UPDATE reports SET done = 1 WHERE id = ?').bind(+b.id).run(); return json({ ok: true }); }
  if (path === '/api/admin/user' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const t = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?').bind(String(b.username || '')).first();
    if (!t) return error('No account with that username.', 404);
    if (b.action === 'comp') await env.DB.prepare('UPDATE users SET comp = 1 WHERE id = ?').bind(t.id).run();
    else if (b.action === 'uncomp') await env.DB.prepare('UPDATE users SET comp = NULL WHERE id = ?').bind(t.id).run();
    else if (b.action === 'signout') await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(t.id).run();
    else if (b.action === 'recovery') return json({ ok: true, recoveryCode: await setRecovery(env, t.id) });
    else if (b.action === 'delete') {
      if (isAdmin(env, t.username)) return error('Admin accounts can’t be deleted here.', 400);
      if (b.confirm !== t.username) return error('Type the username to confirm.', 400);
      await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(t.id), env.DB.prepare('DELETE FROM state WHERE user_id = ?').bind(t.id), env.DB.prepare('DELETE FROM ratings WHERE user_id = ?').bind(t.id), env.DB.prepare('DELETE FROM users WHERE id = ?').bind(t.id)]);
    } else return error('Unknown action.', 400);
    return json({ ok: true });
  }
  return error('Not found.', 404);
}

/* ---------- public profiles ---------- */
async function profile(name, env) {
  const u = await env.DB.prepare('SELECT u.id, u.username, u.created, u.plan, u.plan_until, u.comp, u.founder, s.json FROM users u LEFT JOIN state s ON s.user_id = u.id WHERE u.username = ?').bind(name).first();
  if (!u) return error('No player with that name.', 404);
  let st = {}; try { st = JSON.parse(u.json || '{}'); } catch { }
  if (st.private) return json({ username: u.username, private: true });
  const ratings = await profileRatings(env, u.id, st);
  const fin = (st.games || []).filter(g => g.result && g.result !== '*');
  const won = fin.filter(g => g.me && ((g.result === '1-0' && g.me === 'w') || (g.result === '0-1' && g.me === 'b'))).length;
  const draws = fin.filter(g => g.result === '1/2-1/2').length;
  return json({ username: u.username, created: u.created, plus: isAdmin(env, u.username) || !!u.comp || (u.plan === 'plus' && (u.plan_until || 0) > Date.now()), founder: !!u.founder,
    xp: (st.xp && st.xp.t) || 0, banner: st.banner || 'midnight', banners: Array.isArray(st.bannersOwned) ? st.bannersOwned.slice(0, 40) : [], admin: isAdmin(env, u.username), awards: Object.keys(st.awards || {}), elo: st.elo ? Math.round(st.elo.r) : null, puzzle: st.puz ? Math.round(st.puz.r) : null, ratings: ratings.pools, headline: ratings.headline,
    games: fin.length, won, draws, lost: fin.length - won - draws, best: st.best || {},
    recent: fin.slice(-8).reverse().map(g => ({ date: g.date, white: g.white, black: g.black, result: g.result, me: g.me, src: g.src })) }, 200, { 'cache-control': 'public, max-age=60' });
}
/* ---------- friends: request, accept, remove; list with last activity ---------- */
async function friends(method, request, env, user) {
  if (method === 'GET') {
    const r = await env.DB.prepare(`SELECT f.user_id, f.friend_id, f.status, u.username, (SELECT t FROM state s WHERE s.user_id = u.id) AS last
      FROM friends f JOIN users u ON u.id = CASE WHEN f.user_id = ? THEN f.friend_id ELSE f.user_id END WHERE f.user_id = ? OR f.friend_id = ?`).bind(user.id, user.id, user.id).all();
    return json({ friends: r.results.map(x => ({ username: x.username, last: x.last, status: x.status === 'ok' ? 'friends' : x.user_id === user.id ? 'sent' : 'incoming' })) });
  }
  const b = await request.json().catch(() => ({}));
  const t = await env.DB.prepare('SELECT id, username FROM users WHERE username = ?').bind(String(b.username || '')).first();
  if (!t) return error('No player with that name.', 404);
  if (t.id === user.id) return error('That’s you.');
  const ex = await env.DB.prepare('SELECT user_id, friend_id, status FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').bind(user.id, t.id, t.id, user.id).first();
  if (method === 'POST') {
    if (ex && ex.status === 'ok') return json({ ok: true, status: 'friends' });
    if (ex && ex.user_id === t.id) { await env.DB.prepare("UPDATE friends SET status = 'ok' WHERE user_id = ? AND friend_id = ?").bind(t.id, user.id).run(); return json({ ok: true, status: 'friends' }); }
    if (!ex) { const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM friends WHERE user_id = ? OR friend_id = ?').bind(user.id, user.id).first(); if (n.n >= 300) return error('Friend list is full.'); await env.DB.prepare("INSERT INTO friends (user_id, friend_id, status, created) VALUES (?, ?, 'pending', ?)").bind(user.id, t.id, Date.now()).run(); }
    return json({ ok: true, status: 'sent' });
  }
  if (method === 'DELETE') { await env.DB.prepare('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').bind(user.id, t.id, t.id, user.id).run(); return json({ ok: true }); }
  return error('Not found.', 404);
}
/* ---------- daily puzzle leaderboard ---------- */
async function dailyBoard(url, env) {
  const d = url.searchParams.get('day') || new Date().toISOString().slice(0, 10);
  const r = await env.DB.prepare('SELECT username, ms, first FROM daily_results WHERE day = ? ORDER BY first DESC, ms ASC LIMIT 20').bind(d).all();
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM daily_results WHERE day = ?').bind(d).first();
  return json({ day: d, top: r.results, solvers: n.n }, 200, { 'cache-control': 'public, max-age=30' });
}
