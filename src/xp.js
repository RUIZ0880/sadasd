const db = require('./db');
const cfg = require('./config');
const U = require('./util');
const K = cfg.xp.levelK;

const levelOf = xp => Math.floor(Math.sqrt(Math.max(0, xp) / K));
const xpForLevel = l => K * l * l;
function progress(xp) {
  const level = levelOf(xp), a = xpForLevel(level), b = xpForLevel(level + 1);
  return { level, into: xp - a, needed: b - a };
}

/** Suma al ranking semanal y mensual (solo actividad real, no apuestas). */
function periodAdd(uid, { xp = 0, voice = 0, msgs = 0 }) {
  const q = db.prepare(`INSERT INTO periods(user_id, period, xp, voice_ms, messages) VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(user_id, period) DO UPDATE SET xp = xp + excluded.xp, voice_ms = voice_ms + excluded.voice_ms, messages = messages + excluded.messages`);
  for (const key of [U.weekKey(), U.monthKey()]) q.run(uid, key, xp, voice, msgs);
}

/** Único punto donde cambia la XP: avisa de subidas de nivel y suma al ranking de periodo si es XP ganada. */
function bump(uid, delta, { earned = false } = {}) {
  const row = db.prepare('SELECT xp FROM users WHERE id = ?').get(uid);
  if (!row) return 0;
  const after = Math.max(0, row.xp + delta);
  db.prepare('UPDATE users SET xp = ? WHERE id = ?').run(after, uid);
  if (earned && delta > 0) periodAdd(uid, { xp: delta });
  if (levelOf(after) > levelOf(row.xp)) U.notify(uid, 'Subiste de nivel', `Ahora eres nivel ${levelOf(after)}. Sigue así.`);
  return after;
}
const adjust = (uid, delta) => bump(uid, delta);

/** Multiplicador vigente: evento de XP del servidor x boost personal. */
const multiplier = uid => (U.activeEvent()?.mult || 1) * (U.activeBoost(uid)?.mult || 1);

/** Racha: un día cuenta si ganas XP por actividad o reclamas la recompensa diaria. */
function touchStreak(uid) {
  const day = U.localDay();
  const u = db.prepare('SELECT streak, best_streak, last_active_day FROM users WHERE id = ?').get(uid);
  if (!u || u.last_active_day === day) return null;
  const streak = u.last_active_day === U.localDay(Date.now() - 864e5) ? u.streak + 1 : 1;
  db.prepare('UPDATE users SET streak = ?, best_streak = ?, last_active_day = ? WHERE id = ?').run(streak, Math.max(u.best_streak, streak), day, uid);
  const bonus = cfg.engage.streakMilestones[streak];
  if (bonus) { bump(uid, bonus, { earned: true }); U.notify(uid, `Racha de ${streak} días`, `Bonus de ${bonus} XP por tu constancia.`); }
  return streak;
}
function currentStreak(u) {
  const day = U.localDay();
  return u.last_active_day === day || u.last_active_day === U.localDay(Date.now() - 864e5) ? u.streak : 0;
}

/** XP por voz o mensajes con tope diario (el tope cuenta la XP base; el evento y los boosts multiplican encima). */
function grant(uid, kind, amount) {
  const col = kind === 'voice' ? 'voice_xp' : 'msg_xp';
  const cap = kind === 'voice' ? cfg.xp.voiceDailyCap : cfg.xp.msgDailyCap;
  const day = U.localDay();
  db.prepare('INSERT OR IGNORE INTO daily(user_id, day) VALUES(?, ?)').run(uid, day);
  const used = db.prepare(`SELECT ${col} AS v FROM daily WHERE user_id = ? AND day = ?`).get(uid, day).v;
  const give = Math.min(amount, cap - used);
  if (give <= 0) return 0;
  db.prepare(`UPDATE daily SET ${col} = ${col} + ? WHERE user_id = ? AND day = ?`).run(give, uid, day);
  const total = Math.round(give * multiplier(uid));
  bump(uid, total, { earned: true });
  touchStreak(uid);
  return total;
}

const countMessage = uid => {
  db.prepare('UPDATE users SET messages = messages + 1 WHERE id = ?').run(uid);
  periodAdd(uid, { msgs: 1 });
  require('./community').track(uid, { msgs: 1 }); // suma al reto de comunidad activo (se carga aquí para evitar una dependencia circular)
};
const countVoice = (uid, ms) => {
  db.prepare('UPDATE users SET voice_ms = voice_ms + ? WHERE id = ?').run(ms, uid);
  periodAdd(uid, { voice: ms });
  require('./community').track(uid, { voiceMs: ms });
};

const rankOf = xp => db.prepare('SELECT COUNT(*) + 1 AS r FROM users WHERE in_guild = 1 AND xp > ?').get(xp).r;
const totalMembers = () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE in_guild = 1').get().n;
const todayXp = id => {
  const r = db.prepare('SELECT voice_xp + msg_xp AS t FROM daily WHERE user_id = ? AND day = ?').get(id, U.localDay());
  return r ? r.t : 0;
};

module.exports = { levelOf, xpForLevel, progress, bump, adjust, grant, multiplier, touchStreak, currentStreak, countMessage, countVoice, rankOf, totalMembers, todayXp };
