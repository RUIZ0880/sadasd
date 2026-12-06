// Lo que hace que la comunidad se sienta unida: novedades del staff, sorteos, retos que se cumplen entre todos y postulaciones al equipo.
const crypto = require('crypto');
const db = require('./db');
const cfg = require('./config');
const U = require('./util');
const xp = require('./xp');

const C = cfg.community;
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max) => String(s ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const nameOf = id => { const u = db.prepare('SELECT COALESCE(display_name, username) AS n FROM users WHERE id = ?').get(id); return u ? u.n : 'Miembro'; };
const userCard = id => db.prepare('SELECT id, COALESCE(display_name, username) AS name, username, avatar FROM users WHERE id = ?').get(id) || { id, name: 'Miembro', username: '', avatar: null };
const notifyAll = (title, body) => db.prepare('INSERT INTO notifications(user_id, ts, title, body) SELECT id, ?, ?, ? FROM users WHERE in_guild = 1').run(Date.now(), title, body);

// ---------------------------------------------------------------- novedades
function newsList() {
  return db.prepare('SELECT id, ts, title, body, pinned FROM announcements ORDER BY pinned DESC, id DESC LIMIT 20').all();
}
function newsCreate(authorId, d, bot) {
  const title = clean(d.title, 80), body = cleanBlock(d.body, 1000);
  if (title.length < 3 || body.length < 3) return { error: 'Escribe un título y un mensaje (mínimo 3 caracteres).' };
  const id = db.prepare('INSERT INTO announcements(ts, author_id, title, body, pinned) VALUES(?, ?, ?, ?, ?)').run(Date.now(), authorId, title, body, d.pinned ? 1 : 0).lastInsertRowid;
  if (d.notify !== false) notifyAll(`Novedad: ${title}`, body.slice(0, 120));
  if (d.discord) bot?.announce?.({ title, description: body });
  return { ok: true, id };
}
const newsPin = (id, pinned) => db.prepare('UPDATE announcements SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id).changes > 0;
const newsDelete = id => db.prepare('DELETE FROM announcements WHERE id = ?').run(id).changes > 0;

// ---------------------------------------------------------------- sorteos
function giveawayView(g, uid) {
  const entries = db.prepare('SELECT COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?').get(g.id).n;
  const joined = !!db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(g.id, uid);
  return { id: g.id, title: g.title, prizeXp: g.prize_xp, winners: g.winners, endsAt: g.ends_at, minLevel: g.min_level, status: g.status, entries, joined,
    winnerList: JSON.parse(g.winner_ids || '[]').map(userCard) };
}
function giveawaysFor(uid) {
  const open = db.prepare("SELECT * FROM giveaways WHERE status = 'open' ORDER BY ends_at").all().map(g => giveawayView(g, uid));
  const done = db.prepare("SELECT * FROM giveaways WHERE status = 'done' ORDER BY id DESC LIMIT 5").all().map(g => giveawayView(g, uid));
  return { open, done };
}
function giveawayCreate(authorId, d) {
  const title = clean(d.title, 60), prize = Math.trunc(Number(d.prizeXp)), winners = Math.trunc(Number(d.winners) || 1);
  const hours = Number(d.hours), minLevel = Math.trunc(Number(d.minLevel) || 0);
  if (title.length < 3) return { error: 'Ponle un nombre al sorteo.' };
  if (!(prize >= 1 && prize <= C.giveawayMaxXp)) return { error: `El premio va de 1 a ${C.giveawayMaxXp} XP por ganador.` };
  if (!(winners >= 1 && winners <= 10)) return { error: 'Puede haber de 1 a 10 ganadores.' };
  if (!(hours >= 0.1 && hours <= 336)) return { error: 'La duración va de unos minutos a 14 días.' };
  if (!(minLevel >= 0 && minLevel <= 100)) return { error: 'El nivel mínimo va de 0 a 100.' };
  const id = db.prepare('INSERT INTO giveaways(ts, author_id, title, prize_xp, winners, ends_at, min_level) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run(Date.now(), authorId, title, prize, winners, Date.now() + Math.round(hours * 3.6e6), minLevel).lastInsertRowid;
  notifyAll(`Sorteo: ${title}`, `Premio: ${prize} XP${winners > 1 ? ` para ${winners} ganadores` : ''}. Entra a Comunidad y participa.`);
  return { ok: true, id };
}
function giveawayJoin(uid, id) {
  const g = db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id);
  if (!g || g.status !== 'open' || g.ends_at <= Date.now()) return { error: 'Este sorteo ya terminó.', status: 404 };
  const u = db.prepare('SELECT xp FROM users WHERE id = ? AND in_guild = 1').get(uid);
  if (!u) return { error: 'Usuario no encontrado.', status: 404 };
  if (xp.levelOf(u.xp) < g.min_level) return { error: `Necesitas nivel ${g.min_level} para entrar a este sorteo.` };
  if (db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(id, uid)) return { error: 'Ya estás participando.' };
  db.prepare('INSERT INTO giveaway_entries(giveaway_id, user_id, ts) VALUES(?, ?, ?)').run(id, uid, Date.now());
  return { ok: true, entries: db.prepare('SELECT COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?').get(id).n };
}
const giveawayEndNow = id => db.prepare("UPDATE giveaways SET ends_at = ? WHERE id = ? AND status = 'open'").run(Date.now(), id).changes > 0;
const giveawayCancel = id => db.prepare("UPDATE giveaways SET status = 'cancelled' WHERE id = ? AND status = 'open'").run(id).changes > 0;

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function closeGiveaways(announce) {
  for (const g of db.prepare("SELECT * FROM giveaways WHERE status = 'open' AND ends_at <= ?").all(Date.now())) {
    const pool = db.prepare('SELECT e.user_id AS id FROM giveaway_entries e JOIN users u ON u.id = e.user_id WHERE e.giveaway_id = ? AND u.in_guild = 1').all(g.id).map(r => r.id);
    const win = shuffle(pool).slice(0, g.winners);
    db.transaction(() => {
      db.prepare("UPDATE giveaways SET status = 'done', winner_ids = ? WHERE id = ?").run(JSON.stringify(win), g.id);
      for (const id of win) { xp.bump(id, g.prize_xp); U.notify(id, '¡Ganaste un sorteo!', `${g.title}: te llevas ${g.prize_xp} XP.`); }
    })();
    if (announce) await announce({ title: `Sorteo terminado: ${g.title}`, description: win.length
      ? `${win.map(id => `<@${id}>`).join(', ')} ${win.length > 1 ? 'ganaron' : 'ganó'} **${g.prize_xp} XP**${win.length > 1 ? ' cada uno' : ''}. Gracias a todos por participar.`
      : 'Nadie participó esta vez. ¡La próxima no te lo pierdas!' });
  }
}

// ---------------------------------------------------------------- retos de comunidad (todos suman a la misma meta)
const GOAL_KINDS = { voice: { unit: 'horas de voz', toAmount: n => Math.round(n * 3.6e6), minAmount: 10 * 60_000 }, messages: { unit: 'mensajes', toAmount: n => Math.round(n), minAmount: 5 } };

function goalCreate(authorId, d) {
  const kind = d.kind, K = GOAL_KINDS[kind], title = clean(d.title, 60), target = Number(d.target), reward = Math.trunc(Number(d.reward)), days = Number(d.days);
  if (!K) return { error: 'Elige si el reto es de voz o de mensajes.' };
  if (title.length < 3) return { error: 'Ponle un nombre al reto.' };
  if (!(target >= 1 && target <= 1_000_000)) return { error: 'La meta debe ser un número entre 1 y 1,000,000.' };
  if (!(reward >= 1 && reward <= C.goalMaxReward)) return { error: `La recompensa va de 1 a ${C.goalMaxReward} XP por persona.` };
  if (!(days >= 1 && days <= 30)) return { error: 'La duración va de 1 a 30 días.' };
  if (db.prepare("SELECT 1 FROM goals WHERE status = 'active' AND ends_at > ?").get(Date.now())) return { error: 'Ya hay un reto activo. Cancélalo o espera a que termine.' };
  const now = Date.now();
  const id = db.prepare('INSERT INTO goals(ts, author_id, title, kind, target, reward, min_amount, starts_at, ends_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(now, authorId, title, kind, K.toAmount(target), reward, K.minAmount, now, now + days * 864e5).lastInsertRowid;
  notifyAll(`Nuevo reto: ${title}`, `Entre todos: ${target.toLocaleString('en-US')} ${K.unit}. Cada persona que aporte gana ${reward} XP.`);
  return { ok: true, id };
}

/** Suma la actividad de una persona al reto activo. Se llama cada vez que cuenta un mensaje o un minuto de voz. */
function track(uid, { voiceMs = 0, msgs = 0 }) {
  const g = db.prepare("SELECT id, kind FROM goals WHERE status = 'active' AND starts_at <= ? AND ends_at > ?").get(Date.now(), Date.now());
  if (!g) return;
  const amount = g.kind === 'voice' ? voiceMs : msgs;
  if (!amount) return;
  db.prepare(`INSERT INTO goal_progress(goal_id, user_id, amount) VALUES(?, ?, ?) ON CONFLICT(goal_id, user_id) DO UPDATE SET amount = amount + excluded.amount`).run(g.id, uid, amount);
  db.prepare('UPDATE goals SET progress = progress + ? WHERE id = ?').run(amount, g.id);
}

function goalView(uid) {
  const g = db.prepare("SELECT * FROM goals WHERE status = 'active' ORDER BY id DESC LIMIT 1").get();
  const completed = db.prepare("SELECT COUNT(*) AS n FROM goals WHERE status = 'done'").get().n;
  const last = db.prepare("SELECT id, title, status, reward FROM goals WHERE status IN ('done', 'failed') ORDER BY id DESC LIMIT 1").get() || null;
  if (!g) return { active: null, completed, last };
  const K = GOAL_KINDS[g.kind];
  const mine = db.prepare('SELECT amount FROM goal_progress WHERE goal_id = ? AND user_id = ?').get(g.id, uid)?.amount || 0;
  const top = db.prepare(`SELECT p.user_id AS id, p.amount, COALESCE(u.display_name, u.username) AS name, u.avatar FROM goal_progress p JOIN users u ON u.id = p.user_id
    WHERE p.goal_id = ? ORDER BY p.amount DESC LIMIT 5`).all(g.id);
  const contributors = db.prepare('SELECT COUNT(*) AS n FROM goal_progress WHERE goal_id = ?').get(g.id).n;
  return { completed, last, active: { id: g.id, title: g.title, kind: g.kind, unit: K.unit, target: g.target, progress: Math.min(g.progress, g.target), reward: g.reward,
    minAmount: g.min_amount, endsAt: g.ends_at, mine, contributors, top } };
}
function goalCancel(id) { return db.prepare("UPDATE goals SET status = 'cancelled' WHERE id = ? AND status = 'active'").run(id).changes > 0; }

async function closeGoals(announce) {
  for (const g of db.prepare("SELECT * FROM goals WHERE status = 'active'").all()) {
    if (g.progress >= g.target) {
      const who = db.prepare('SELECT p.user_id AS id FROM goal_progress p JOIN users u ON u.id = p.user_id WHERE p.goal_id = ? AND p.amount >= ? AND u.in_guild = 1').all(g.id, g.min_amount).map(r => r.id);
      db.transaction(() => {
        db.prepare("UPDATE goals SET status = 'done' WHERE id = ?").run(g.id);
        for (const id of who) { xp.bump(id, g.reward); U.notify(id, '¡Reto de comunidad cumplido!', `${g.title}: ganaste ${g.reward} XP por aportar.`); }
      })();
      if (announce) await announce({ title: `¡Reto cumplido: ${g.title}!`, description: `Entre todos lo lograron. ${who.length} ${who.length === 1 ? 'persona recibió' : 'personas recibieron'} **${g.reward} XP**. Gracias por hacer grande a TMD.` });
    } else if (g.ends_at <= Date.now()) {
      db.prepare("UPDATE goals SET status = 'failed' WHERE id = ?").run(g.id);
      if (announce) await announce({ title: `El reto "${g.title}" no se completó`, description: `Se quedaron en el ${Math.round((g.progress / g.target) * 100)}%. La próxima vez lo logramos.` });
    }
  }
}

// ---------------------------------------------------------------- postulaciones al staff
const DEFAULT_APPS = { open: false, minLevel: C.applyMinLevel, positions: ['Moderador', 'Soporte', 'Eventos'],
  questions: ['¿Por qué quieres formar parte del equipo?', '¿Cuánto tiempo a la semana puedes dedicarle?', '¿Tienes experiencia moderando o ayudando a una comunidad?'] };
const appSettings = () => ({ ...DEFAULT_APPS, ...(U.getSetting('applications') || {}) });

function appSettingsSave(d) {
  const positions = (Array.isArray(d.positions) ? d.positions : []).map(p => clean(p, 40)).filter(Boolean).slice(0, 10);
  const questions = (Array.isArray(d.questions) ? d.questions : []).map(q => clean(q, 160)).filter(Boolean).slice(0, 8);
  const minLevel = Math.trunc(Number(d.minLevel) || 0);
  if (!positions.length) return { error: 'Agrega al menos un puesto.' };
  if (!questions.length) return { error: 'Agrega al menos una pregunta.' };
  if (!(minLevel >= 0 && minLevel <= 100)) return { error: 'El nivel mínimo va de 0 a 100.' };
  const s = { open: !!d.open, minLevel, positions, questions };
  U.setSetting('applications', s);
  return { ok: true, settings: s };
}

function applicationsFor(uid) {
  const s = appSettings();
  const mine = db.prepare('SELECT id, ts, position, status, note, reviewed_at AS reviewedAt FROM applications WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(uid) || null;
  const lvl = xp.levelOf(db.prepare('SELECT xp FROM users WHERE id = ?').get(uid)?.xp || 0);
  let blocked = null;
  if (!s.open) blocked = 'Las postulaciones están cerradas por ahora.';
  else if (mine?.status === 'pending') blocked = 'Ya tienes una postulación en revisión.';
  else if (lvl < s.minLevel) blocked = `Necesitas nivel ${s.minLevel} para postularte (vas en el ${lvl}).`;
  else if (mine?.status === 'rejected' && Date.now() - mine.reviewedAt < C.applyCooldownDays * 864e5)
    blocked = `Podrás volver a postularte el ${new Date(mine.reviewedAt + C.applyCooldownDays * 864e5).toLocaleDateString('es')}.`;
  return { open: s.open, positions: s.positions, questions: s.questions, minLevel: s.minLevel, mine, blocked };
}

function applicationSubmit(uid, d, bot) {
  const st = applicationsFor(uid);
  if (st.blocked) return { error: st.blocked };
  const position = clean(d.position, 40);
  if (!st.positions.includes(position)) return { error: 'Elige un puesto de la lista.' };
  const answers = Array.isArray(d.answers) ? d.answers.map(a => cleanBlock(a, 600)) : [];
  if (answers.length !== st.questions.length) return { error: 'Responde todas las preguntas.' };
  if (answers.some(a => a.length < 10)) return { error: 'Cada respuesta necesita al menos 10 caracteres.' };
  const id = db.prepare('INSERT INTO applications(ts, user_id, position, answers) VALUES(?, ?, ?, ?)').run(Date.now(), uid, position, JSON.stringify(answers.map((a, i) => ({ q: st.questions[i], a })))).lastInsertRowid;
  bot?.alert?.({ type: 'admin_accion', user: uid, details: `Envió una postulación para **${position}**. Revísala en la sección Postulaciones del panel.` });
  return { ok: true, id };
}

function applicationsAdmin(status) {
  const where = ['pending', 'accepted', 'rejected'].includes(status) ? 'WHERE a.status = ?' : '';
  const rows = db.prepare(`SELECT a.id, a.ts, a.user_id AS userId, a.position, a.answers, a.status, a.note, a.reviewed_at AS reviewedAt, a.reviewer_id AS reviewerId,
      COALESCE(u.display_name, u.username) AS name, u.username, u.avatar, u.xp FROM applications a LEFT JOIN users u ON u.id = a.user_id ${where}
      ORDER BY (a.status = 'pending') DESC, a.id DESC LIMIT 60`).all(...(where ? [status] : []));
  return rows.map(r => ({ ...r, level: xp.levelOf(r.xp || 0), answers: JSON.parse(r.answers), reviewer: r.reviewerId ? nameOf(r.reviewerId) : null }));
}
function applicationReview(adminId, d) {
  const id = Math.trunc(Number(d.id)), decision = d.decision, note = clean(d.note, 300);
  if (!['accepted', 'rejected'].includes(decision)) return { error: 'Decisión inválida.' };
  const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
  if (!a) return { error: 'No existe esa postulación.', status: 404 };
  if (a.status !== 'pending') return { error: 'Esta postulación ya fue revisada.' };
  db.prepare('UPDATE applications SET status = ?, reviewer_id = ?, note = ?, reviewed_at = ? WHERE id = ?').run(decision, adminId, note, Date.now(), id);
  U.notify(a.user_id, decision === 'accepted' ? `¡Te aceptaron para ${a.position}!` : `Tu postulación para ${a.position}`,
    note || (decision === 'accepted' ? 'El staff se pondrá en contacto contigo por Discord.' : 'Esta vez no fue seleccionada. Puedes intentarlo de nuevo más adelante.'));
  return { ok: true, userId: a.user_id, position: a.position };
}

// ---------------------------------------------------------------- tareas periódicas y resumen
async function tick(announce) {
  await closeGiveaways(announce).catch(e => console.error('sorteos:', e.message));
  await closeGoals(announce).catch(e => console.error('retos:', e.message));
}

/** Datos que la app pide cada pocos segundos para mostrar puntitos de novedades. */
function badge(uid) {
  const open = db.prepare("SELECT id FROM giveaways WHERE status = 'open' AND ends_at > ?").all(Date.now());
  const joined = new Set(db.prepare('SELECT giveaway_id AS id FROM giveaway_entries WHERE user_id = ?').all(uid).map(r => r.id));
  return open.filter(g => !joined.has(g.id)).length;
}

module.exports = { newsList, newsCreate, newsPin, newsDelete, giveawaysFor, giveawayCreate, giveawayJoin, giveawayEndNow, giveawayCancel, goalCreate, goalView, goalCancel, track,
  appSettings, appSettingsSave, applicationsFor, applicationSubmit, applicationsAdmin, applicationReview, tick, badge, GOAL_KINDS };
