const db = require('./db');
const cfg = require('./config');

// "Hoy" según la zona horaria configurada (formato YYYY-MM-DD)
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
const localDay = (ts = Date.now()) => fmt.format(new Date(ts));

function weekKey(ts = Date.now()) { // semana ISO: W2026-48
  const [y, m, d] = localDay(ts).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const wk = Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
  return `W${t.getUTCFullYear()}-${String(wk).padStart(2, '0')}`;
}
const monthKey = (ts = Date.now()) => 'M' + localDay(ts).slice(0, 7);
function prevMonthKey() {
  const [y, m] = localDay().split('-').map(Number);
  return m === 1 ? `M${y - 1}-12` : `M${y}-${String(m - 1).padStart(2, '0')}`;
}

const getSetting = k => {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
  try { return r ? JSON.parse(r.value) : null; } catch { return null; }
};
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
const activeEvent = () => { const e = getSetting('event'); return e && e.until > Date.now() ? e : null; };
const activeBoost = uid => db.prepare('SELECT mult, until FROM boosts WHERE user_id = ? AND until > ? ORDER BY mult DESC LIMIT 1').get(uid, Date.now()) || null;

/** Aviso dentro de la app (la app lo muestra y lo manda a las notificaciones de Windows). */
const notify = (uid, title, body = '') =>
  db.prepare('INSERT INTO notifications(user_id, ts, title, body) VALUES(?, ?, ?, ?)').run(uid, Date.now(), title, body);

module.exports = { localDay, weekKey, monthKey, prevMonthKey, getSetting, setSetting, activeEvent, activeBoost, notify };
