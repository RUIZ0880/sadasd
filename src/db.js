const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(process.env.DB_PATH || path.join(__dirname, '..', 'tmd.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, username TEXT, display_name TEXT, avatar TEXT, banner TEXT, accent INTEGER,
  roles TEXT DEFAULT '[]', joined_at INTEGER, xp INTEGER DEFAULT 0, voice_ms INTEGER DEFAULT 0,
  messages INTEGER DEFAULT 0, banner_synced INTEGER DEFAULT 0, in_guild INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS daily(
  user_id TEXT, day TEXT, voice_xp INTEGER DEFAULT 0, msg_xp INTEGER DEFAULT 0, PRIMARY KEY(user_id, day));
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, type TEXT, user_id TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS bets(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, game TEXT, bet INTEGER, delta INTEGER, ts INTEGER);
CREATE INDEX IF NOT EXISTS idx_users_xp ON users(xp DESC);
CREATE INDEX IF NOT EXISTS idx_bets_user ON bets(user_id, ts);
`);

const addCol = (t, c, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('users', 'streak', 'INTEGER DEFAULT 0');
addCol('users', 'best_streak', 'INTEGER DEFAULT 0');
addCol('users', 'last_active_day', 'TEXT');
addCol('users', 'last_daily', 'TEXT');
addCol('bets', 'day', 'TEXT');

db.exec(`
CREATE TABLE IF NOT EXISTS periods(user_id TEXT, period TEXT, xp INTEGER DEFAULT 0, voice_ms INTEGER DEFAULT 0, messages INTEGER DEFAULT 0, PRIMARY KEY(user_id, period));
CREATE INDEX IF NOT EXISTS idx_periods ON periods(period, xp DESC);
CREATE TABLE IF NOT EXISTS missions(user_id TEXT, day TEXT, id TEXT, progress INTEGER DEFAULT 0, claimed INTEGER DEFAULT 0, PRIMARY KEY(user_id, day, id));
CREATE TABLE IF NOT EXISTS badges(user_id TEXT, id TEXT, ts INTEGER, PRIMARY KEY(user_id, id));
CREATE TABLE IF NOT EXISTS awards(period TEXT PRIMARY KEY, winner TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, ts INTEGER, title TEXT, body TEXT, seen INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_notif ON notifications(user_id, seen);
CREATE TABLE IF NOT EXISTS shop_items(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, name TEXT, description TEXT, price INTEGER, role_id TEXT,
  days INTEGER DEFAULT 0, mult REAL DEFAULT 1, minutes INTEGER DEFAULT 0, stock INTEGER DEFAULT 0, sold INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, item_id INTEGER, price INTEGER, ts INTEGER,
  role_id TEXT, expires_at INTEGER DEFAULT 0, removed INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS boosts(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, mult REAL, until INTEGER);
CREATE INDEX IF NOT EXISTS idx_boosts ON boosts(user_id, until);
CREATE TABLE IF NOT EXISTS mod_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, admin_id TEXT, user_id TEXT, action TEXT, minutes INTEGER, reason TEXT);
`);

// ---- Juegos con partida en curso, comunidad (novedades, sorteos, retos) y postulaciones ----
db.exec(`
CREATE INDEX IF NOT EXISTS idx_bets_user_day ON bets(user_id, day);
CREATE TABLE IF NOT EXISTS game_sessions(id TEXT PRIMARY KEY, user_id TEXT, game TEXT, bet INTEGER, state TEXT, status TEXT DEFAULT 'active', created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_gsess ON game_sessions(user_id, status);
CREATE TABLE IF NOT EXISTS game_stats(user_id TEXT, key TEXT, value INTEGER DEFAULT 0, PRIMARY KEY(user_id, key));
CREATE TABLE IF NOT EXISTS announcements(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, author_id TEXT, title TEXT, body TEXT, pinned INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS giveaways(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, author_id TEXT, title TEXT, prize_xp INTEGER, winners INTEGER DEFAULT 1,
  ends_at INTEGER, min_level INTEGER DEFAULT 0, status TEXT DEFAULT 'open', winner_ids TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS giveaway_entries(giveaway_id INTEGER, user_id TEXT, ts INTEGER, PRIMARY KEY(giveaway_id, user_id));
CREATE TABLE IF NOT EXISTS goals(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, author_id TEXT, title TEXT, kind TEXT, target INTEGER, reward INTEGER,
  min_amount INTEGER DEFAULT 1, starts_at INTEGER, ends_at INTEGER, status TEXT DEFAULT 'active', progress INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS goal_progress(goal_id INTEGER, user_id TEXT, amount INTEGER DEFAULT 0, PRIMARY KEY(goal_id, user_id));
CREATE TABLE IF NOT EXISTS applications(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, user_id TEXT, position TEXT, answers TEXT, status TEXT DEFAULT 'pending',
  reviewer_id TEXT, note TEXT, reviewed_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_apps ON applications(status, ts);
`);

// ---- Juegos sin apuesta (arcade) y Calendario Navideño ----
db.exec(`
CREATE TABLE IF NOT EXISTS arcade_sessions(id TEXT PRIMARY KEY, user_id TEXT, game TEXT, state TEXT, status TEXT DEFAULT 'active', created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_arc_sess ON arcade_sessions(user_id, game, status);
CREATE TABLE IF NOT EXISTS arcade_daily(user_id TEXT, day TEXT, xp INTEGER DEFAULT 0, PRIMARY KEY(user_id, day));
CREATE TABLE IF NOT EXISTS wordle(user_id TEXT, day TEXT, guesses TEXT DEFAULT '[]', status TEXT DEFAULT 'playing', PRIMARY KEY(user_id, day));
CREATE TABLE IF NOT EXISTS trivia_questions(id INTEGER PRIMARY KEY AUTOINCREMENT, q TEXT, opts TEXT, correct INTEGER, author_id TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS xmas_gifts(id INTEGER PRIMARY KEY AUTOINCREMENT, day INTEGER, kind TEXT, title TEXT, descr TEXT, amount INTEGER DEFAULT 0, delivery TEXT,
  author_id TEXT, created_at INTEGER, claimed_by TEXT, claimed_at INTEGER, delivered INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_xmas_day ON xmas_gifts(day, claimed_by);
CREATE TABLE IF NOT EXISTS xmas_claims(user_id TEXT, day INTEGER, gift_id INTEGER, ts INTEGER, PRIMARY KEY(user_id, day));
CREATE TABLE IF NOT EXISTS xmas_pending(user_id TEXT, day INTEGER, ts INTEGER, PRIMARY KEY(user_id, day));
`);
module.exports = db;
