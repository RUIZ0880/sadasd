// Todo lo que hace que la gente vuelva: misiones, recompensa diaria, insignias, tienda y premios semanales/mensuales.
const db = require('./db');
const cfg = require('./config');
const U = require('./util');
const xp = require('./xp');
const E = cfg.engage;

// ---------------------------------------------------------------- misiones diarias
function missionRows(uid) {
  const by = Object.fromEntries(db.prepare('SELECT id, progress, claimed FROM missions WHERE user_id = ? AND day = ?').all(uid, U.localDay()).map(r => [r.id, r]));
  return E.missions.map(m => {
    const p = Math.min(m.goal, by[m.id]?.progress || 0);
    return { id: m.id, title: m.title, goal: m.goal, reward: m.reward, progress: p, done: p >= m.goal, claimed: !!by[m.id]?.claimed };
  });
}

function addProgress(uid, type, n = 1) {
  const day = U.localDay();
  for (const m of E.missions.filter(x => x.type === type)) {
    const before = db.prepare('SELECT progress FROM missions WHERE user_id = ? AND day = ? AND id = ?').get(uid, day, m.id)?.progress || 0;
    if (before >= m.goal) continue;
    const after = Math.min(m.goal, before + n);
    db.prepare(`INSERT INTO missions(user_id, day, id, progress, claimed) VALUES(?, ?, ?, ?, 0)
      ON CONFLICT(user_id, day, id) DO UPDATE SET progress = excluded.progress`).run(uid, day, m.id, after);
    if (after >= m.goal) U.notify(uid, 'Misión completada', `${m.title}. Reclama tus ${m.reward} XP en Misiones.`);
  }
}

function claimMission(uid, id) {
  const m = E.missions.find(x => x.id === id);
  const r = m && missionRows(uid).find(x => x.id === id);
  if (!r) return { error: 'Misión no encontrada.', status: 404 };
  if (!r.done) return { error: 'Todavía no completas esta misión.' };
  if (r.claimed) return { error: 'Ya reclamaste esta misión hoy.' };
  db.prepare('UPDATE missions SET claimed = 1 WHERE user_id = ? AND day = ? AND id = ?').run(uid, U.localDay(), id);
  xp.bump(uid, m.reward, { earned: true });
  xp.touchStreak(uid);
  return { ok: true, reward: m.reward };
}

// ---------------------------------------------------------------- recompensa diaria y racha
const rewardFor = s => E.dailyBase + E.dailyStep * Math.min(s, E.dailyStepCap);
const projectedStreak = u => (u.last_active_day === U.localDay() ? u.streak : u.last_active_day === U.localDay(Date.now() - 864e5) ? u.streak + 1 : 1);

function dailyStatus(uid) {
  const u = db.prepare('SELECT streak, best_streak, last_active_day, last_daily FROM users WHERE id = ?').get(uid);
  const streak = xp.currentStreak(u), claimed = u.last_daily === U.localDay();
  const next = Object.entries(E.streakMilestones).map(([d, b]) => ({ days: +d, bonus: b })).sort((a, b) => a.days - b.days).find(m => m.days > streak) || null;
  return { streak, best: u.best_streak, claimed, reward: rewardFor(claimed ? streak : projectedStreak(u)), nextMilestone: next, missions: missionRows(uid) };
}

function claimDaily(uid) {
  const u = db.prepare('SELECT last_daily FROM users WHERE id = ?').get(uid);
  if (!u) return { error: 'Usuario no encontrado.', status: 404 };
  if (u.last_daily === U.localDay()) return { error: 'Ya reclamaste tu recompensa de hoy.' };
  xp.touchStreak(uid);
  const streak = xp.currentStreak(db.prepare('SELECT streak, last_active_day FROM users WHERE id = ?').get(uid));
  const reward = rewardFor(streak);
  db.prepare('UPDATE users SET last_daily = ? WHERE id = ?').run(U.localDay(), uid);
  xp.bump(uid, reward, { earned: true });
  return { ok: true, reward, streak };
}

function claimable(uid) {
  const u = db.prepare('SELECT last_daily FROM users WHERE id = ?').get(uid);
  return (u && u.last_daily !== U.localDay() ? 1 : 0) + missionRows(uid).filter(m => m.done && !m.claimed).length;
}

// ---------------------------------------------------------------- insignias
const BADGES = [
  { id: 'voz10', name: 'Voz activa', desc: '10 horas en voz', icon: 'mic', test: s => s.voiceH >= 10 },
  { id: 'voz50', name: 'Voz veterana', desc: '50 horas en voz', icon: 'mic', test: s => s.voiceH >= 50 },
  { id: 'voz200', name: 'Leyenda de voz', desc: '200 horas en voz', icon: 'mic', test: s => s.voiceH >= 200 },
  { id: 'msg100', name: 'Conversador', desc: '100 mensajes', icon: 'message-square', test: s => s.messages >= 100 },
  { id: 'msg1000', name: 'Imparable', desc: '1,000 mensajes', icon: 'message-square', test: s => s.messages >= 1000 },
  { id: 'lvl10', name: 'Nivel 10', desc: 'Llegar al nivel 10', icon: 'star', test: s => s.level >= 10 },
  { id: 'lvl25', name: 'Nivel 25', desc: 'Llegar al nivel 25', icon: 'star', test: s => s.level >= 25 },
  { id: 'lvl50', name: 'Nivel 50', desc: 'Llegar al nivel 50', icon: 'award', test: s => s.level >= 50 },
  { id: 'racha7', name: 'Constante', desc: 'Racha de 7 días', icon: 'flame', test: s => s.bestStreak >= 7 },
  { id: 'racha30', name: 'Inquebrantable', desc: 'Racha de 30 días', icon: 'flame', test: s => s.bestStreak >= 30 },
  { id: 'misiones25', name: 'Cumplidor', desc: '25 misiones completadas', icon: 'target', test: s => s.missionsDone >= 25 },
  { id: 'apostador', name: 'Apostador', desc: '50 partidas jugadas', icon: 'dice-5', test: s => s.bets >= 50 },
  { id: 'comprador', name: 'Comprador', desc: 'Tu primera compra en la tienda', icon: 'shopping-bag', test: s => s.purchases >= 1 },
  { id: 'podio', name: 'Podio', desc: 'Entrar al top 3 del ranking', icon: 'medal', test: s => s.rank <= 3 && s.xp >= 500 },
  { id: 'campeon', name: 'Campeón', desc: 'Ganar un ranking semanal', icon: 'crown', test: s => s.weeklyWins >= 1 },
];

function statsOf(uid) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  return {
    xp: u.xp, voiceH: u.voice_ms / 3.6e6, messages: u.messages, level: xp.levelOf(u.xp), bestStreak: u.best_streak, rank: xp.rankOf(u.xp),
    missionsDone: n('SELECT COUNT(*) AS n FROM missions WHERE user_id = ? AND claimed = 1', uid),
    bets: n('SELECT COUNT(*) AS n FROM bets WHERE user_id = ? AND bet > 0', uid),
    purchases: n('SELECT COUNT(*) AS n FROM purchases WHERE user_id = ?', uid),
    weeklyWins: n("SELECT COUNT(*) AS n FROM awards WHERE winner = ? AND period LIKE 'W%'", uid),
  };
}

const lastCheck = new Map();
function checkBadges(uid, force = false) {
  const now = Date.now();
  if (!force && now - (lastCheck.get(uid) || 0) < 300_000) return [];
  lastCheck.set(uid, now);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid)) return [];
  const have = new Set(db.prepare('SELECT id FROM badges WHERE user_id = ?').all(uid).map(r => r.id));
  const s = statsOf(uid), fresh = [];
  for (const b of BADGES) {
    if (have.has(b.id) || !b.test(s)) continue;
    db.prepare('INSERT OR IGNORE INTO badges(user_id, id, ts) VALUES(?, ?, ?)').run(uid, b.id, now);
    U.notify(uid, `Nueva insignia: ${b.name}`, b.desc);
    fresh.push(b);
  }
  return fresh;
}
function badgeList(uid) {
  const have = Object.fromEntries(db.prepare('SELECT id, ts FROM badges WHERE user_id = ?').all(uid).map(r => [r.id, r.ts]));
  return BADGES.map(b => ({ id: b.id, name: b.name, desc: b.desc, icon: b.icon, unlocked: b.id in have, ts: have[b.id] || null }));
}

// ---------------------------------------------------------------- tienda de XP
function seedShop() {
  if (db.prepare('SELECT COUNT(*) AS n FROM shop_items').get().n) return;
  db.prepare("INSERT INTO shop_items(kind, name, description, price, mult, minutes) VALUES('boost', 'Boost de XP x2', 'Duplica la XP que ganes durante 1 hora.', 150, 2, 60)").run();
}
seedShop();

function shopView(uid) {
  const now = Date.now();
  const items = db.prepare('SELECT * FROM shop_items WHERE active = 1 AND (stock = 0 OR sold < stock) ORDER BY price').all().map(i => ({
    id: i.id, kind: i.kind, name: i.name, description: i.description, price: i.price, days: i.days, mult: i.mult, minutes: i.minutes,
    left: i.stock > 0 ? i.stock - i.sold : null,
    owned: i.kind === 'role' && !!db.prepare('SELECT 1 FROM purchases WHERE user_id = ? AND item_id = ? AND removed = 0 AND (expires_at = 0 OR expires_at > ?)').get(uid, i.id, now),
  }));
  return { xp: db.prepare('SELECT xp FROM users WHERE id = ?').get(uid)?.xp ?? 0, boost: U.activeBoost(uid), items };
}

async function buy(uid, itemId, bot) {
  const it = db.prepare('SELECT * FROM shop_items WHERE id = ? AND active = 1').get(itemId);
  if (!it) return { error: 'Ese artículo ya no está disponible.', status: 404 };
  if (it.stock > 0 && it.sold >= it.stock) return { error: 'Agotado.' };
  const u = db.prepare('SELECT xp FROM users WHERE id = ?').get(uid);
  if (!u || u.xp < it.price) return { error: `Necesitas ${it.price} XP para comprar esto.` };
  if (it.kind === 'role') {
    if (bot.hasRole(uid, it.role_id)) return { error: 'Ya tienes este rol.' };
    if (!bot.roleCheck(it.role_id).ok) return { error: 'Este artículo no está disponible ahora mismo.' };
  }
  const now = Date.now();
  const pid = db.transaction(() => {
    xp.bump(uid, -it.price);
    db.prepare('UPDATE shop_items SET sold = sold + 1 WHERE id = ?').run(it.id);
    const exp = it.kind === 'role' && it.days > 0 ? now + it.days * 864e5 : 0;
    const r = db.prepare('INSERT INTO purchases(user_id, item_id, price, ts, role_id, expires_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(uid, it.id, it.price, now, it.kind === 'role' ? it.role_id : null, exp);
    if (it.kind === 'boost') db.prepare('INSERT INTO boosts(user_id, mult, until) VALUES(?, ?, ?)').run(uid, it.mult, now + it.minutes * 60_000);
    return r.lastInsertRowid;
  })();
  if (it.kind === 'role') {
    try { await bot.giveRole(uid, it.role_id, `Compra en la tienda TMD: ${it.name}`); }
    catch (e) {
      console.error('No pude dar el rol comprado:', e.message);
      db.transaction(() => {
        xp.bump(uid, it.price);
        db.prepare('UPDATE shop_items SET sold = sold - 1 WHERE id = ?').run(it.id);
        db.prepare('DELETE FROM purchases WHERE id = ?').run(pid);
      })();
      return { error: 'No pude darte el rol, así que se te devolvió la XP.', status: 500 };
    }
  }
  return { ok: true, item: it.name, xp: db.prepare('SELECT xp FROM users WHERE id = ?').get(uid).xp };
}

const adminItems = () => db.prepare('SELECT * FROM shop_items ORDER BY active DESC, price').all();

function createItem(d, bot) {
  const kind = d.kind, name = String(d.name || '').trim().slice(0, 40), description = String(d.description || '').trim().slice(0, 120);
  const price = Math.trunc(Number(d.price)), stock = Math.trunc(Number(d.stock) || 0);
  if (!['role', 'boost'].includes(kind) || name.length < 2) return { error: 'Revisa el tipo y el nombre.' };
  if (!(price >= 1 && price <= 1_000_000) || stock < 0 || stock > 9999) return { error: 'Precio o stock inválido.' };
  if (kind === 'role') {
    const chk = bot.roleCheck(String(d.roleId || ''));
    const days = Math.trunc(Number(d.days) || 0);
    if (!chk.ok) return { error: chk.error };
    if (days < 0 || days > 365) return { error: 'Los días deben estar entre 0 y 365.' };
    db.prepare("INSERT INTO shop_items(kind, name, description, price, role_id, days, stock) VALUES('role', ?, ?, ?, ?, ?, ?)").run(name, description, price, chk.role.id, days, stock);
  } else {
    const mult = Number(d.mult), minutes = Math.trunc(Number(d.minutes));
    if (![1.25, 1.5, 2, 3].includes(mult) || !(minutes >= 5 && minutes <= 1440)) return { error: 'Multiplicador o duración inválidos.' };
    db.prepare("INSERT INTO shop_items(kind, name, description, price, mult, minutes, stock) VALUES('boost', ?, ?, ?, ?, ?, ?)").run(name, description, price, mult, minutes, stock);
  }
  return { ok: true, name };
}
const setItemActive = (id, active) => db.prepare('UPDATE shop_items SET active = ? WHERE id = ?').run(active ? 1 : 0, id).changes > 0;
function deleteItem(id) {
  const it = db.prepare('SELECT sold FROM shop_items WHERE id = ?').get(id);
  if (!it) return { error: 'No existe.' };
  if (it.sold > 0) return { error: 'Ya tiene compras: desactívalo en vez de borrarlo.' };
  db.prepare('DELETE FROM shop_items WHERE id = ?').run(id);
  return { ok: true };
}

// ---------------------------------------------------------------- premios semanales y mensuales
async function runAwards(announce) {
  const jobs = [
    [U.weekKey(Date.now() - 7 * 864e5), E.weeklyPrizes, 'semanal'],
    [U.prevMonthKey(), E.monthlyPrizes, 'mensual'],
  ];
  for (const [key, prizes, label] of jobs) {
    if (db.prepare('SELECT 1 FROM awards WHERE period = ?').get(key)) continue;
    const top = db.prepare('SELECT p.user_id AS id, p.xp, u.display_name AS name FROM periods p JOIN users u ON u.id = p.user_id WHERE p.period = ? AND u.in_guild = 1 AND p.xp > 0 ORDER BY p.xp DESC LIMIT 3').all(key);
    db.prepare('INSERT INTO awards(period, winner, ts) VALUES(?, ?, ?)').run(key, top[0]?.id || null, Date.now());
    top.forEach((t, i) => {
      xp.bump(t.id, prizes[i]);
      U.notify(t.id, `Puesto ${i + 1} del ranking ${label}`, `Ganaste ${prizes[i]} XP de premio.`);
    });
    top.forEach(t => checkBadges(t.id, true));
    if (top.length && announce) await announce({
      title: `Ganadores del ranking ${label}`,
      description: top.map((t, i) => `**${i + 1}.** <@${t.id}> con ${t.xp.toLocaleString('en-US')} XP (+${prizes[i]} XP de premio)`).join('\n'),
    });
  }
  db.prepare('DELETE FROM notifications WHERE ts < ?').run(Date.now() - 30 * 864e5);
}

module.exports = { addProgress, claimMission, dailyStatus, claimDaily, claimable, checkBadges, badgeList, shopView, buy, adminItems, createItem, setItemActive, deleteItem, runAwards };
