// Calendario Navideño de TMD: 31 puertas (diciembre). Solo quien tiene el rol navideño puede abrirlas.
// Cada puerta tiene su propia reserva de regalos: cada regalo se entrega a UNA sola persona, y un regalo personalizado
// no se le repite a la misma persona. Si faltan regalos, SOLO el staff recibe el aviso (y los miembros en espera
// reciben su regalo solos en cuanto el staff lo rellena).
const db = require('./db');
const cfg = require('./config');
const U = require('./util');
const xp = require('./xp');

const ROLE = cfg.christmas.roleId;
const clean = (s, max) => String(s ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
const settings = () => ({ allowLate: false, year: null, ...(U.getSetting('xmas') || {}) });

function calendar() {
  const [y, m, d] = U.localDay().split('-').map(Number), year = settings().year || y;
  const phase = y * 12 + m < year * 12 + 12 ? 'before' : y * 12 + m === year * 12 + 12 ? 'during' : 'after';
  return { year, today: phase === 'during' ? d : 0, phase, allowLate: !!settings().allowLate };
}
function hasRole(uid) {
  const r = db.prepare('SELECT roles FROM users WHERE id = ? AND in_guild = 1').get(uid);
  try { return !!r && JSON.parse(r.roles).includes(ROLE); } catch { return false; }
}
const holders = () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE in_guild = 1 AND roles LIKE ?').get(`%"${ROLE}"%`).n;
const nameOf = id => db.prepare('SELECT COALESCE(display_name, username) AS n FROM users WHERE id = ?').get(id)?.n || 'Miembro';

/** Avisa SOLO al staff: notificación dentro de la app para cada admin y un mensaje en el canal de alertas. */
function notifyAdmins(title, body, bot) {
  for (const { id } of db.prepare('SELECT id FROM users WHERE in_guild = 1').all()) if (bot.isAdmin(id)) U.notify(id, title, body);
  bot.alert?.({ type: 'admin_accion', details: `${title}\n${body}` });
}

// ---------------------------------------------------------------- lo que ve cada miembro
const giftView = g => ({ kind: g.kind, title: g.title, descr: g.descr, amount: g.amount, delivered: g.delivered });
function stateFor(uid) {
  const cal = calendar(), eligible = hasRole(uid);
  const claims = new Map(db.prepare('SELECT c.day, g.kind, g.title, g.descr, g.amount, g.delivered FROM xmas_claims c JOIN xmas_gifts g ON g.id = c.gift_id WHERE c.user_id = ?').all(uid).map(r => [r.day, r]));
  const pend = new Set(db.prepare('SELECT day FROM xmas_pending WHERE user_id = ?').all(uid).map(r => r.day));
  const days = Array.from({ length: 31 }, (_, i) => {
    const day = i + 1, got = claims.get(day);
    const state = got ? 'claimed' : cal.phase === 'after' ? 'missed' : cal.phase === 'before' ? 'locked' : day === cal.today ? 'today' : day < cal.today ? 'missed' : 'locked';
    return { day, state, canClaim: eligible && !got && (state === 'today' || (state === 'missed' && cal.allowLate)), pending: pend.has(day), gift: got ? giftView(got) : null };
  });
  return { year: cal.year, today: cal.today, phase: cal.phase, allowLate: cal.allowLate, eligible, roleId: ROLE, firstWeekday: new Date(Date.UTC(cal.year, 11, 1)).getUTCDay(), days,
    opened: days.filter(d => d.gift).length };
}
/** 1 si hoy hay un regalo esperando a este miembro (para el puntito del menú). */
function badge(uid) {
  const cal = calendar(); if (cal.phase !== 'during' || !hasRole(uid)) return 0;
  return db.prepare('SELECT 1 FROM xmas_claims WHERE user_id = ? AND day = ?').get(uid, cal.today) ? 0 : 1;
}

// ---------------------------------------------------------------- abrir una puerta
const assign = db.transaction((uid, day) => {
  // Un regalo que nadie se ha llevado y, si es personalizado, uno que esta persona no haya recibido ya (mismo nombre).
  const row = db.prepare(`SELECT id FROM xmas_gifts WHERE day = ? AND claimed_by IS NULL AND (kind = 'xp' OR LOWER(title) NOT IN
    (SELECT LOWER(g.title) FROM xmas_claims c JOIN xmas_gifts g ON g.id = c.gift_id WHERE c.user_id = ? AND g.kind = 'custom')) ORDER BY RANDOM() LIMIT 1`).get(day, uid);
  if (!row) return null;
  if (!db.prepare('UPDATE xmas_gifts SET claimed_by = ?, claimed_at = ? WHERE id = ? AND claimed_by IS NULL').run(uid, Date.now(), row.id).changes) return null;
  db.prepare('INSERT INTO xmas_claims(user_id, day, gift_id, ts) VALUES(?, ?, ?, ?)').run(uid, day, row.id, Date.now());
  db.prepare('DELETE FROM xmas_pending WHERE user_id = ? AND day = ?').run(uid, day);
  return db.prepare('SELECT * FROM xmas_gifts WHERE id = ?').get(row.id);
});

/** Manda el regalo personalizado por mensaje directo (embed de Discord) solo a quien lo ganó. */
async function deliver(giftId, bot) {
  const g = db.prepare('SELECT * FROM xmas_gifts WHERE id = ?').get(giftId);
  if (!g || !g.claimed_by) return false;
  const ok = await bot.dm(g.claimed_by, { title: `🎁 Calendario Navideño · Día ${g.day}`, description: g.delivery || g.descr || g.title,
    fields: [{ name: 'Tu regalo', value: g.title }], footer: 'TMD Community · Feliz Navidad' });
  db.prepare('UPDATE xmas_gifts SET delivered = ? WHERE id = ?').run(ok ? 1 : 2, giftId);
  if (!ok) notifyAdmins('Entrega pendiente del Calendario Navideño', `No se pudo enviar por mensaje directo el regalo "${g.title}" (día ${g.day}) a ${nameOf(g.claimed_by)}. Pídele que abra sus mensajes directos y reenvíalo desde Admin → Calendario.`, bot);
  return ok;
}
async function give(uid, g, bot) {
  if (g.kind === 'xp') { xp.bump(uid, g.amount); db.prepare('UPDATE xmas_gifts SET delivered = 1 WHERE id = ?').run(g.id); U.notify(uid, `Calendario Navideño: +${g.amount} XP`, `Abriste la puerta del día ${g.day}.`); return true; }
  return deliver(g.id, bot);
}

const lastShortNotice = new Map();
async function claim(uid, day, bot) {
  day = Math.trunc(Number(day));
  if (!(day >= 1 && day <= 31)) return { error: 'Día inválido.' };
  if (!hasRole(uid)) return { error: 'Este calendario es solo para quienes tienen el rol navideño.' };
  const st = stateFor(uid).days[day - 1];
  if (st.gift) return { error: 'Ya abriste esta puerta.' };
  if (!st.canClaim) return { error: st.state === 'locked' ? 'Esta puerta todavía no se abre.' : 'El plazo para abrir esta puerta ya pasó.' };
  const gift = assign(uid, day);
  if (!gift) {
    db.prepare('INSERT OR IGNORE INTO xmas_pending(user_id, day, ts) VALUES(?, ?, ?)').run(uid, day, Date.now());
    if (Date.now() - (lastShortNotice.get(day) || 0) > 3_600_000) { // máximo un aviso por hora y por día
      lastShortNotice.set(day, Date.now());
      const waiting = db.prepare('SELECT COUNT(*) AS n FROM xmas_pending WHERE day = ?').get(day).n;
      notifyAdmins(`Calendario Navideño: faltan regalos del día ${day}`, `${waiting} persona${waiting === 1 ? '' : 's'} abrió la puerta del día ${day} y ya no quedan regalos. Agrega más en Admin → Calendario: se les entregarán solos.`, bot);
    }
    return { pending: true, message: 'Estamos preparando tu regalo. Vuelve en un rato: el staff ya fue avisado.' };
  }
  const delivered = await give(uid, gift, bot);
  return { ok: true, gift: { ...giftView(gift), delivered: delivered ? 1 : 2 }, delivered };
}

// ---------------------------------------------------------------- panel de administración
function adminOverview() {
  const cal = calendar(), h = holders(), totals = new Map(db.prepare('SELECT day, COUNT(*) AS total, SUM(claimed_by IS NOT NULL) AS claimed FROM xmas_gifts GROUP BY day').all().map(r => [r.day, r]));
  const pend = new Map(db.prepare('SELECT day, COUNT(*) AS n FROM xmas_pending GROUP BY day').all().map(r => [r.day, r.n]));
  const failed = db.prepare('SELECT COUNT(*) AS n FROM xmas_gifts WHERE delivered = 2').get().n;
  return { ...cal, roleId: ROLE, holders: h, failed, firstWeekday: new Date(Date.UTC(cal.year, 11, 1)).getUTCDay(),
    days: Array.from({ length: 31 }, (_, i) => { const t = totals.get(i + 1), total = t?.total || 0, claimed = t?.claimed || 0;
      return { day: i + 1, total, claimed, available: total - claimed, pending: pend.get(i + 1) || 0, short: Math.max(0, h - total) }; }) };
}
function adminDay(day) {
  day = Math.trunc(Number(day));
  if (!(day >= 1 && day <= 31)) return { error: 'Día inválido.' };
  const gifts = db.prepare(`SELECT g.id, g.kind, g.title, g.descr, g.amount, g.delivery, g.claimed_by AS claimedBy, g.claimed_at AS claimedAt, g.delivered, COALESCE(u.display_name, u.username) AS claimer
    FROM xmas_gifts g LEFT JOIN users u ON u.id = g.claimed_by WHERE g.day = ? ORDER BY g.id`).all(day);
  const waiting = db.prepare('SELECT p.user_id AS id, COALESCE(u.display_name, u.username) AS name FROM xmas_pending p LEFT JOIN users u ON u.id = p.user_id WHERE p.day = ? ORDER BY p.ts').all(day);
  return { day, holders: holders(), gifts, waiting };
}

async function fulfillPending(day, bot) {
  let n = 0;
  for (const { user_id } of db.prepare('SELECT user_id FROM xmas_pending WHERE day = ? ORDER BY ts').all(day)) {
    if (!hasRole(user_id) || db.prepare('SELECT 1 FROM xmas_claims WHERE user_id = ? AND day = ?').get(user_id, day)) { db.prepare('DELETE FROM xmas_pending WHERE user_id = ? AND day = ?').run(user_id, day); continue; }
    const g = assign(user_id, day); if (!g) continue;
    await give(user_id, g, bot); n++;
    U.notify(user_id, '¡Tu regalo del Calendario Navideño ya está listo!', `Era el de la puerta del día ${day}. Ábrelo en la sección Calendario Navideño.`);
  }
  return n;
}

async function addGifts(adminId, d, bot) {
  const day = Math.trunc(Number(d.day));
  if (!(day >= 1 && day <= 31)) return { error: 'Día inválido.' };
  const rows = [];
  if (d.kind === 'xp') {
    const amount = Math.trunc(Number(d.amount)), qty = Math.trunc(Number(d.quantity));
    if (!(amount >= 1 && amount <= 20000)) return { error: 'La cantidad de XP va de 1 a 20,000.' };
    if (!(qty >= 1 && qty <= 500)) return { error: 'La cantidad de regalos va de 1 a 500.' };
    for (let i = 0; i < qty; i++) rows.push({ kind: 'xp', title: `${amount} XP`, descr: `${amount} XP directo a tu cuenta`, amount, delivery: '' });
  } else if (d.kind === 'custom') {
    const title = clean(d.title, 60), descr = clean(d.descr, 200), delivery = clean(d.delivery, 1500);
    const codes = (Array.isArray(d.codes) ? d.codes : String(d.codes || '').split('\n')).map(c => clean(c, 200)).filter(Boolean);
    const qty = codes.length || Math.trunc(Number(d.quantity));
    if (title.length < 3) return { error: 'Ponle un nombre al regalo (ej. "Rockstar de FiveM").' };
    if (!descr) return { error: 'Escribe lo que verá el miembro en la app al abrir la puerta.' };
    if (delivery.length < 3) return { error: 'Escribe el mensaje que el bot le enviará por Discord (ahí va el regalo de verdad).' };
    if (!(qty >= 1 && qty <= 500)) return { error: 'Indica cuántos regalos hay (o pega un código por línea). Máximo 500.' };
    for (let i = 0; i < qty; i++) {
      const code = codes[i]; let msg = delivery;
      if (code) msg = delivery.includes('{codigo}') ? delivery.split('{codigo}').join(code) : `${delivery}\n\nTu código: ${code}`;
      rows.push({ kind: 'custom', title, descr, amount: 0, delivery: msg });
    }
  } else return { error: 'Elige si el regalo es de XP o personalizado.' };
  db.transaction(() => { const ins = db.prepare('INSERT INTO xmas_gifts(day, kind, title, descr, amount, delivery, author_id, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of rows) ins.run(day, r.kind, r.title, r.descr, r.amount, r.delivery, adminId, Date.now()); })();
  const fulfilled = await fulfillPending(day, bot);
  const total = db.prepare('SELECT COUNT(*) AS n FROM xmas_gifts WHERE day = ?').get(day).n, h = holders();
  return { ok: true, added: rows.length, fulfilled, total, holders: h, warning: total < h ? `Hay ${h} personas con el rol y solo ${total} regalos cargados para el día ${day}: faltan ${h - total}.` : null };
}
const deleteGift = id => db.prepare('DELETE FROM xmas_gifts WHERE id = ? AND claimed_by IS NULL').run(id).changes > 0;
async function resend(id, bot) { const g = db.prepare('SELECT claimed_by FROM xmas_gifts WHERE id = ?').get(id); if (!g?.claimed_by) return { error: 'Ese regalo todavía no lo reclamó nadie.' }; return (await deliver(id, bot)) ? { ok: true } : { error: 'Discord no dejó enviar el mensaje (¿tiene los mensajes directos cerrados?).' }; }
function saveSettings(d) { const s = settings(); s.allowLate = !!d.allowLate; U.setSetting('xmas', s); return { ok: true, allowLate: s.allowLate }; }

/** Cada 30 s: si a los próximos 3 días les faltan regalos, avisa al staff (una vez por día de calendario). */
function tick(bot) {
  const cal = calendar(); if (cal.phase !== 'during') return;
  const h = holders(); if (!h) return;
  const store = U.getSetting('xmas_warn') || {}, key = U.localDay(); let changed = false;
  for (let d = cal.today; d <= Math.min(31, cal.today + 2); d++) {
    const total = db.prepare('SELECT COUNT(*) AS n FROM xmas_gifts WHERE day = ?').get(d).n;
    if (total < h && store[d] !== key) {
      notifyAdmins(`Calendario Navideño: faltan regalos para el día ${d}`, `Hay ${h} personas con el rol y solo ${total} regalo${total === 1 ? '' : 's'} cargado${total === 1 ? '' : 's'} para el día ${d} (faltan ${h - total}). Rellénalos en Admin → Calendario.`, bot);
      store[d] = key; changed = true;
    }
  }
  if (changed) U.setSetting('xmas_warn', store);
}

module.exports = { stateFor, badge, claim, adminOverview, adminDay, addGifts, deleteGift, resend, saveSettings, tick, hasRole, holders, ROLE };
