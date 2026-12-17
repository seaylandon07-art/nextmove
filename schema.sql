CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS state (user_id TEXT PRIMARY KEY, json TEXT NOT NULL, t INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
-- 2026-11-27: account recovery + daily stats
ALTER TABLE users ADD COLUMN recovery_hash TEXT;
ALTER TABLE users ADD COLUMN recovery_salt TEXT;
ALTER TABLE users ADD COLUMN email TEXT;
CREATE TABLE IF NOT EXISTS daily_stats (day TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, k));

-- 2026-11-27: NextMove Plus
ALTER TABLE users ADD COLUMN plan TEXT;
ALTER TABLE users ADD COLUMN plan_until INTEGER;
ALTER TABLE users ADD COLUMN stripe_customer TEXT;
ALTER TABLE users ADD COLUMN founder INTEGER;
CREATE TABLE IF NOT EXISTS errors (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER, msg TEXT, src TEXT, ua TEXT, path TEXT);
ALTER TABLE users ADD COLUMN comp INTEGER;
CREATE TABLE IF NOT EXISTS friends (user_id TEXT NOT NULL, friend_id TEXT NOT NULL, status TEXT NOT NULL, created INTEGER, PRIMARY KEY (user_id, friend_id));
CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER, by_user TEXT, target TEXT, reason TEXT, note TEXT, gid TEXT, done INTEGER);
CREATE TABLE IF NOT EXISTS daily_results (day TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT, ms INTEGER, first INTEGER, PRIMARY KEY (day, user_id));

-- 2026-12-14: site traffic (page views + time on page) for nextmove.gg, autogatetogate.com and silentgambit.net
CREATE TABLE IF NOT EXISTS pageviews (id TEXT PRIMARY KEY, t INTEGER NOT NULL, day TEXT NOT NULL, site TEXT NOT NULL, path TEXT, src TEXT, camp TEXT, country TEXT, device TEXT, v TEXT, dur INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS pageviews_day ON pageviews (day, site);
CREATE TABLE IF NOT EXISTS pv_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL);

-- 2026-12-17: NextMove Rating (Glicko-2). Online pools (bullet, blitz, rapid) live here, judged by the game room.
CREATE TABLE IF NOT EXISTS ratings (user_id TEXT NOT NULL, pool TEXT NOT NULL, r REAL NOT NULL, rd REAL NOT NULL, vol REAL NOT NULL, n INTEGER NOT NULL DEFAULT 0, t INTEGER NOT NULL, best INTEGER, PRIMARY KEY (user_id, pool));
CREATE TABLE IF NOT EXISTS rated_games (id TEXT PRIMARY KEY, t INTEGER NOT NULL, pool TEXT NOT NULL, tc TEXT, white_id TEXT NOT NULL, black_id TEXT NOT NULL, white_name TEXT, black_name TEXT, result TEXT NOT NULL, reason TEXT, plies INTEGER, white_before INTEGER, black_before INTEGER, white_after INTEGER, black_after INTEGER, pgn TEXT);
CREATE INDEX IF NOT EXISTS rated_games_white ON rated_games (white_id, t);
CREATE INDEX IF NOT EXISTS rated_games_black ON rated_games (black_id, t);
