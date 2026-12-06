const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const path = require('path');
const cfg = require('./config');
const db = require('./db');
const xp = require('./xp');
const games = require('./games');
const U = require('./util');
const engage = require('./engage');
const community = require('./community');
const arcade = require('./arcade');
const xmas = require('./xmas');
const bot = require('./bot');

const DISCORD = 'https://discord.com/api/v10';
const codes = new Map(); // códigos de un solo uso para entregar la sesión a la app

const page = (title, body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>${title}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#07070a;color:#f4f1f1;font-family:system-ui,sans-serif">
<div style="max-width:420px;padding:32px;text-align:center;border:1px solid #2a1519;border-radius:14px;background:#0f0a0c">
<img src="/assets/logo.png" width="96" height="96" style="border-radius:20px" alt="TMD">
<h2 style="margin:16px 0 8px">${title}</h2><p style="color:#a99a9d;line-height:1.5">${body}</p></div></body></html>`;

const hits = new Map();
const limit = (max, ms) => (req, res, next) => {
  const k = req.ip + req.path, now = Date.now();
  const a = (hits.get(k) || []).filter(t => now - t < ms); a.push(now); hits.set(k, a);
  if (a.length > max) return res.status(429).json({ error: 'Demasiadas solicitudes.' });
  next();
};

function auth(req, res, next) {
  let sub;
  try {
    sub = jwt.verify((req.headers.authorization || '').replace(/^Bearer /, ''), cfg.jwtSecret).sub;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND in_guild = 1').get(sub)) throw new Error('fuera del servidor');
  } catch { return res.status(401).json({ error: 'Sesión inválida' }); }
  req.uid = sub;
  next(); // fuera del try: un error de una ruta ya no se confunde con una sesión inválida (y no cierra la sesión de nadie)
}
function admin(req, res, next) {
  if (bot.isAdmin(req.uid)) return next(); // se revisa en cada petición, con los roles actuales
  bot.alert({ type: 'acceso_admin', user: req.uid, details: `Intentó usar \`${req.method} ${req.path}\` sin tener el rol de administrador.` });
  res.status(403).json({ error: 'No tienes permiso.' });
}

function buildProfile(uid) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (!u) return null;
  const roles = bot.roleMeta(JSON.parse(u.roles));
  return {
    id: u.id, username: u.username, displayName: u.display_name || u.username,
    avatar: u.avatar, banner: u.banner,
    accent: u.accent != null ? '#' + u.accent.toString(16).padStart(6, '0') : null,
    roles, topRole: roles[0] || null,
    xp: u.xp, ...xp.progress(u.xp), rank: xp.rankOf(u.xp), total: xp.totalMembers(),
    voiceMs: u.voice_ms, messages: u.messages, todayXp: xp.todayXp(uid),
    joinedAt: u.joined_at, createdAt: Number((BigInt(u.id) >> 22n) + 1420070400000n),
    streak: xp.currentStreak(u), bestStreak: u.best_streak, dailyClaimed: u.last_daily === U.localDay(), claimable: engage.claimable(uid),
    badges: engage.badgeList(uid), event: U.activeEvent(), boost: U.activeBoost(uid),
    isAdmin: bot.isAdmin(uid), inviteUrl: cfg.inviteUrl,
  };
}

const ORDER = { general: 'xp', voice: 'voice_ms', messages: 'messages' };

function createApp() {
  if (!cfg.jwtSecret || cfg.jwtSecret.length < 32) throw new Error('Define JWT_SECRET (32+ caracteres) en el archivo .env');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10kb' }));
  app.use('/assets', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1d' }));
  app.get('/', (_q, r) => r.send('TMD API OK'));

  // ---------- login con Discord ----------
  app.get('/auth/login', limit(30, 60_000), (req, res) => {
    const port = parseInt(req.query.port, 10);
    if (!(port >= 1024 && port <= 65535)) return res.status(400).send(page('Puerto inválido', 'Abre el login desde TMD Panel.'));
    const state = jwt.sign({ port }, cfg.jwtSecret, { expiresIn: '10m' });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: cfg.clientId, response_type: 'code', scope: 'identify',
      redirect_uri: `${cfg.publicUrl}/auth/callback`, state,
    }).toString();
    res.redirect(url.toString());
  });

  app.get('/auth/callback', limit(30, 60_000), async (req, res) => {
    let port;
    try { port = jwt.verify(String(req.query.state || ''), cfg.jwtSecret).port; }
    catch { return res.status(400).send(page('Sesión caducada', 'Vuelve a TMD Panel e inicia sesión otra vez.')); }
    if (req.query.error || !req.query.code) return res.status(400).send(page('Login cancelado', 'Cierra esta pestaña y vuelve a intentarlo desde la app.'));
    try {
      const tr = await fetch(`${DISCORD}/oauth2/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'authorization_code',
          code: String(req.query.code), redirect_uri: `${cfg.publicUrl}/auth/callback` }),
      });
      if (!tr.ok) throw new Error('token ' + tr.status);
      const ur = await fetch(`${DISCORD}/users/@me`, { headers: { Authorization: `Bearer ${(await tr.json()).access_token}` } });
      if (!ur.ok) throw new Error('users/@me ' + ur.status);
      const du = await ur.json();

      const member = await bot.fetchMember(du.id);
      if (!member) return res.status(403).send(page('Únete al servidor', `Para usar TMD Panel tienes que estar en el Discord de TMD: <a style="color:#ff4040" href="${cfg.inviteUrl}">${cfg.inviteUrl}</a>`));
      bot.syncMember(member);
      await bot.refreshUser(du.id); // banner y color de acento

      const code = crypto.randomBytes(24).toString('hex');
      codes.set(code, { id: du.id, exp: Date.now() + 60_000 });
      res.redirect(`http://127.0.0.1:${port}/cb?code=${code}`);
    } catch (e) {
      console.error('auth/callback:', e.message);
      res.status(500).send(page('No se pudo iniciar sesión', 'Intenta de nuevo en unos segundos.'));
    }
  });

  app.post('/auth/exchange', limit(30, 60_000), (req, res) => {
    const key = String(req.body?.code || ''), c = codes.get(key);
    codes.delete(key);
    if (!c || c.exp < Date.now()) return res.status(400).json({ error: 'Código inválido o vencido.' });
    res.json({ token: jwt.sign({ sub: c.id }, cfg.jwtSecret, { expiresIn: '7d' }) });
  });

  // ---------- perfil y ranking ----------
  app.get('/api/me', auth, async (req, res) => {
    const row = db.prepare('SELECT banner_synced FROM users WHERE id = ?').get(req.uid);
    if (Date.now() - (row?.banner_synced || 0) > 3.6e6) await bot.refreshUser(req.uid);
    engage.checkBadges(req.uid);
    res.json(buildProfile(req.uid));
  });

  app.get('/api/ranking', auth, (req, res) => {
    const col = ORDER[req.query.tab] || 'xp';
    const period = req.query.period === 'week' ? U.weekKey() : req.query.period === 'month' ? U.monthKey() : null;
    const q = String(req.query.q || '').trim().toLowerCase();
    const all = period
      ? db.prepare(`SELECT u.*, p.xp AS pxp, p.voice_ms AS pvoice, p.messages AS pmsgs FROM periods p JOIN users u ON u.id = p.user_id
          WHERE p.period = ? AND u.in_guild = 1 ORDER BY p.${col} DESC, p.xp DESC, u.id`).all(period)
      : db.prepare(`SELECT u.*, u.xp AS pxp, u.voice_ms AS pvoice, u.messages AS pmsgs FROM users u
          WHERE u.in_guild = 1 ORDER BY u.${col} DESC, u.xp DESC, u.id`).all();
    const items = all.map((u, i) => {
      const roles = bot.roleMeta(JSON.parse(u.roles)), p = xp.progress(u.xp);
      return { rank: i + 1, id: u.id, name: u.display_name || u.username, username: u.username, avatar: u.avatar,
        topRole: roles[0] || null, roleNames: roles.map(r => r.name.toLowerCase()),
        level: p.level, pct: Math.round((p.into / p.needed) * 100), xp: u.pxp, voiceMs: u.pvoice, messages: u.pmsgs };
    });
    const me = items.find(i => i.id === req.uid) || null;
    const shown = (q ? items.filter(i => i.name.toLowerCase().includes(q) || i.username.toLowerCase().includes(q) || i.roleNames.some(r => r.includes(q))) : items)
      .slice(0, 100).map(({ roleNames, ...rest }) => rest);
    res.json({ total: items.length, me: me && { rank: me.rank }, items: shown });
  });

  const reply = (res, out) => (out.error ? res.status(out.status || 400).json({ error: out.error }) : res.json(out));

  // ---------- juegos ----------
  const gameReply = (req, res, out) => {
    if (out.error) return res.status(out.status || 400).json({ error: out.error, ...(out.active ? { active: out.active } : {}) });
    if (out.settled) {
      for (const a of out.anomalies || []) bot.alert({ type: a.type, user: req.uid, details: a.details });
      delete out.anomalies;
      if (out.bet > 0 && !out.expired && !out.abandoned) engage.addProgress(req.uid, 'bets'); // las partidas gratis de Snake no cuentan para misiones
      engage.checkBadges(req.uid);
    }
    res.json(out);
  };
  const betOf = b => (b === undefined || b === null || b === '' ? NaN : Number(b));
  app.get('/api/games', auth, (req, r) => r.json({ ...games.info(req.uid), arcade: arcade.info(req.uid) }));
  app.post('/api/games/play', auth, (req, res) => gameReply(req, res, games.play(req.uid, String(req.body?.game), betOf(req.body?.bet), req.body?.params || {})));
  app.post('/api/games/start', auth, (req, res) => gameReply(req, res, games.start(req.uid, String(req.body?.game), betOf(req.body?.bet), req.body?.params || {})));
  app.post('/api/games/action', auth, limit(900, 60_000), (req, res) => {
    const { id, ...rest } = req.body || {};
    gameReply(req, res, games.action(req.uid, String(id), rest));
  });

  // ---------- juegos sin apuesta ----------
  app.post('/api/arcade/start', auth, (req, res) => reply(res, arcade.start(req.uid, String(req.body?.game), req.body?.params || {})));
  app.post('/api/arcade/action', auth, limit(900, 60_000), (req, res) => { const { game, ...rest } = req.body || {}; reply(res, arcade.action(req.uid, String(game), rest)); });

  // ---------- Calendario Navideño ----------
  app.get('/api/xmas', auth, (req, res) => res.json({ ...xmas.stateFor(req.uid), roleName: bot.roleMeta([xmas.ROLE])[0]?.name || null }));
  app.post('/api/xmas/claim', auth, limit(30, 60_000), async (req, res) => reply(res, await xmas.claim(req.uid, req.body?.day, bot)));

  // ---------- comunidad: novedades, sorteos, retos y postulaciones ----------
  app.get('/api/community', auth, (req, res) => res.json({ news: community.newsList(), giveaways: community.giveawaysFor(req.uid), goal: community.goalView(req.uid), applications: community.applicationsFor(req.uid) }));
  app.post('/api/giveaways/join', auth, (req, res) => reply(res, community.giveawayJoin(req.uid, Math.trunc(Number(req.body?.id)))));
  app.post('/api/applications/submit', auth, limit(10, 60_000), (req, res) => reply(res, community.applicationSubmit(req.uid, req.body || {}, bot)));

  // ---------- admin (rol validado en cada petición) ----------
  app.get('/api/admin/overview', auth, admin, (req, res) => {
    const t = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(xp),0) AS xp, COALESCE(SUM(voice_ms),0) AS v, COALESCE(SUM(messages),0) AS m FROM users WHERE in_guild = 1').get();
    const b = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(delta),0) AS net FROM bets WHERE ts > ?').get(Date.now() - 864e5);
    const alerts = db.prepare('SELECT a.id, a.ts, a.type, a.user_id AS userId, a.text, u.username FROM alerts a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 25').all();
    const today = U.localDay(), week = U.localDay(Date.now() - 6 * 864e5);
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    res.json({ members: t.n, xpTotal: t.xp, voiceMs: t.v, messages: t.m, bets24h: b.n, betsNet24h: b.net, event: U.activeEvent(), alerts,
      activeToday: n('SELECT COUNT(*) AS n FROM daily d JOIN users u ON u.id = d.user_id WHERE d.day = ? AND u.in_guild = 1 AND d.voice_xp + d.msg_xp > 0', today),
      active7d: n('SELECT COUNT(DISTINCT d.user_id) AS n FROM daily d JOIN users u ON u.id = d.user_id WHERE d.day >= ? AND u.in_guild = 1 AND d.voice_xp + d.msg_xp > 0', week),
      newMembers7d: n('SELECT COUNT(*) AS n FROM users WHERE in_guild = 1 AND joined_at > ?', Date.now() - 7 * 864e5),
      pendingApps: n("SELECT COUNT(*) AS n FROM applications WHERE status = 'pending'"),
      openGiveaways: n("SELECT COUNT(*) AS n FROM giveaways WHERE status = 'open' AND ends_at > ?", Date.now()),
      goal: community.goalView(req.uid).active });
  });

  app.get('/api/admin/search', auth, admin, (req, res) => {
    const raw = String(req.query.q || '').trim(), like = `%${raw.replace(/[%_]/g, '')}%`;
    const rows = db.prepare('SELECT id, username, display_name AS name, avatar, xp FROM users WHERE in_guild = 1 AND (username LIKE ? OR display_name LIKE ? OR id = ?) ORDER BY xp DESC LIMIT 8').all(like, like, raw);
    res.json(rows);
  });

  app.post('/api/admin/xp', auth, admin, (req, res) => {
    const userId = String(req.body?.userId || ''), delta = Math.trunc(Number(req.body?.delta));
    const reason = String(req.body?.reason || '').slice(0, 200);
    if (!userId || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100_000) return res.status(400).json({ error: 'Datos inválidos.' });
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return res.status(404).json({ error: 'Usuario no encontrado.' });
    const newXp = xp.adjust(userId, delta);
    bot.alert({ type: 'admin_xp', user: userId,
      details: `${delta > 0 ? '+' : ''}${delta} XP${reason ? ` | Motivo: ${reason}` : ''}\nXP actual: ${newXp}`,
      fields: [{ name: 'Admin', value: `<@${req.uid}>\nID: \`${req.uid}\``, inline: true }] });
    res.json({ xp: newXp, level: xp.levelOf(newXp) });
  });

  // ---------- misiones, recompensa diaria, notificaciones ----------
  app.get('/api/daily', auth, (req, res) => res.json(engage.dailyStatus(req.uid)));
  app.post('/api/daily/claim', auth, (req, res) => { const out = engage.claimDaily(req.uid); engage.checkBadges(req.uid, true); reply(res, out); });
  app.post('/api/missions/claim', auth, (req, res) => { const out = engage.claimMission(req.uid, String(req.body?.id || '')); engage.checkBadges(req.uid, true); reply(res, out); });
  app.get('/api/notifications', auth, (req, res) => {
    const items = db.prepare('SELECT id, ts, title, body FROM notifications WHERE user_id = ? AND seen = 0 ORDER BY id LIMIT 20').all(req.uid);
    if (items.length) db.prepare(`UPDATE notifications SET seen = 1 WHERE id IN (${items.map(() => '?').join(',')})`).run(...items.map(i => i.id));
    res.json({ items, event: U.activeEvent(), boost: U.activeBoost(req.uid), claimable: engage.claimable(req.uid), community: community.badge(req.uid), xmas: xmas.badge(req.uid) });
  });

  // ---------- tienda ----------
  app.get('/api/shop', auth, (req, res) => res.json(engage.shopView(req.uid)));
  app.post('/api/shop/buy', auth, async (req, res) => {
    const out = await engage.buy(req.uid, Math.trunc(Number(req.body?.itemId)), bot);
    engage.checkBadges(req.uid, true);
    reply(res, out);
  });

  // ---------- admin: tienda, eventos y sanciones ----------
  const audit = (uid, details) => bot.alert({ type: 'admin_accion', user: uid, details });
  app.get('/api/admin/roles', auth, admin, (_q, res) => res.json(bot.assignableRoles()));
  app.get('/api/admin/shop', auth, admin, (_q, res) => res.json(engage.adminItems()));
  app.post('/api/admin/shop', auth, admin, (req, res) => {
    const out = engage.createItem(req.body || {}, bot);
    if (!out.error) audit(req.uid, `Creó el artículo "${out.name}" en la tienda.`);
    reply(res, out);
  });
  app.post('/api/admin/shop/toggle', auth, admin, (req, res) => {
    const id = Math.trunc(Number(req.body?.id)), active = !!req.body?.active;
    if (!engage.setItemActive(id, active)) return res.status(404).json({ error: 'No existe.' });
    audit(req.uid, `${active ? 'Activó' : 'Desactivó'} el artículo #${id} de la tienda.`);
    res.json({ ok: true });
  });
  app.post('/api/admin/shop/delete', auth, admin, (req, res) => {
    const out = engage.deleteItem(Math.trunc(Number(req.body?.id)));
    if (!out.error) audit(req.uid, `Borró el artículo #${Math.trunc(Number(req.body?.id))} de la tienda.`);
    reply(res, out);
  });

  app.post('/api/admin/event', auth, admin, (req, res) => {
    const mult = Number(req.body?.mult), hours = Math.trunc(Number(req.body?.hours));
    const label = String(req.body?.label || 'Evento de XP').trim().slice(0, 60) || 'Evento de XP';
    if (![1.5, 2, 3].includes(mult) || !(hours >= 1 && hours <= 168)) return res.status(400).json({ error: 'Multiplicador o duración inválidos.' });
    const event = { mult, label, until: Date.now() + hours * 3.6e6 };
    U.setSetting('event', event);
    audit(req.uid, `Inició "${label}": XP x${mult} durante ${hours} h.`);
    bot.announce({ title: `${label}: XP x${mult}`, description: `Durante las próximas ${hours} horas ganas x${mult} de XP en voz y chat. Entra y aprovecha.` });
    res.json({ ok: true, event });
  });
  app.post('/api/admin/event/stop', auth, admin, (req, res) => {
    U.setSetting('event', null);
    audit(req.uid, 'Terminó el evento de XP.');
    res.json({ ok: true });
  });

  app.post('/api/admin/sanction', auth, admin, async (req, res) => {
    const out = await bot.sanction({ adminId: req.uid, userId: String(req.body?.userId || ''), action: String(req.body?.action || ''),
      minutes: Math.trunc(Number(req.body?.minutes)) || 0, reason: req.body?.reason });
    reply(res, out);
  });

  // ---------- admin: miembros, registro, comunidad y postulaciones ----------
  app.get('/api/admin/users', auth, admin, (req, res) => {
    const raw = String(req.query.q || '').trim(), like = `%${raw.replace(/[%_]/g, '')}%`;
    const order = req.query.sort === 'new' ? 'joined_at DESC' : 'xp DESC';
    const rows = raw
      ? db.prepare(`SELECT * FROM users WHERE in_guild = 1 AND (username LIKE ? OR display_name LIKE ? OR id = ?) ORDER BY ${order} LIMIT 60`).all(like, like, raw)
      : db.prepare(`SELECT * FROM users WHERE in_guild = 1 ORDER BY ${order} LIMIT 60`).all();
    const warns = Object.fromEntries(db.prepare("SELECT user_id AS id, COUNT(*) AS n FROM mod_log WHERE action = 'warn' GROUP BY user_id").all().map(r => [r.id, r.n]));
    res.json({ total: db.prepare('SELECT COUNT(*) AS n FROM users WHERE in_guild = 1').get().n, items: rows.map(u => {
      const roles = bot.roleMeta(JSON.parse(u.roles));
      return { id: u.id, name: u.display_name || u.username, username: u.username, avatar: u.avatar, topRole: roles[0] || null, level: xp.levelOf(u.xp), xp: u.xp, warns: warns[u.id] || 0, isAdmin: bot.isAdmin(u.id) };
    }) });
  });

  app.get('/api/admin/user', auth, admin, (req, res) => {
    const id = String(req.query.id || ''), u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado.' });
    const roles = bot.roleMeta(JSON.parse(u.roles));
    const modLog = db.prepare('SELECT m.ts, m.action, m.minutes, m.reason, COALESCE(a.display_name, a.username) AS admin FROM mod_log m LEFT JOIN users a ON a.id = m.admin_id WHERE m.user_id = ? ORDER BY m.id DESC LIMIT 8').all(id);
    const g = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(delta), 0) AS net FROM bets WHERE user_id = ?').get(id);
    res.json({ id: u.id, name: u.display_name || u.username, username: u.username, avatar: u.avatar, roles, topRole: roles[0] || null, xp: u.xp, ...xp.progress(u.xp), rank: xp.rankOf(u.xp),
      voiceMs: u.voice_ms, messages: u.messages, joinedAt: u.joined_at, createdAt: /^\d{15,25}$/.test(u.id) ? Number((BigInt(u.id) >> 22n) + 1420070400000n) : null, streak: xp.currentStreak(u), bestStreak: u.best_streak,
      warns: db.prepare("SELECT COUNT(*) AS n FROM mod_log WHERE user_id = ? AND action = 'warn'").get(id).n, modLog, isAdmin: bot.isAdmin(u.id), games: { played: g.n, net: g.net },
      purchases: db.prepare('SELECT COUNT(*) AS n FROM purchases WHERE user_id = ?').get(id).n });
  });

  app.get('/api/admin/log', auth, admin, (_q, res) => res.json({
    alerts: db.prepare('SELECT a.id, a.ts, a.type, a.user_id AS userId, a.text, u.username FROM alerts a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 80').all(),
    mod: db.prepare(`SELECT m.id, m.ts, m.action, m.minutes, m.reason, COALESCE(u.display_name, u.username) AS name, u.username, COALESCE(a.display_name, a.username) AS admin
      FROM mod_log m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN users a ON a.id = m.admin_id ORDER BY m.id DESC LIMIT 80`).all() }));

  app.post('/api/admin/news', auth, admin, (req, res) => {
    const out = community.newsCreate(req.uid, req.body || {}, bot);
    if (!out.error) audit(req.uid, `Publicó la novedad "${String(req.body?.title || '').slice(0, 60)}".`);
    reply(res, out);
  });
  app.post('/api/admin/news/pin', auth, admin, (req, res) => (community.newsPin(Math.trunc(Number(req.body?.id)), !!req.body?.pinned) ? res.json({ ok: true }) : res.status(404).json({ error: 'No existe.' })));
  app.post('/api/admin/news/delete', auth, admin, (req, res) => {
    if (!community.newsDelete(Math.trunc(Number(req.body?.id)))) return res.status(404).json({ error: 'No existe.' });
    audit(req.uid, `Borró la novedad #${Math.trunc(Number(req.body?.id))}.`);
    res.json({ ok: true });
  });

  app.get('/api/admin/giveaways', auth, admin, (req, res) => res.json(community.giveawaysFor(req.uid)));
  app.post('/api/admin/giveaway', auth, admin, (req, res) => {
    const out = community.giveawayCreate(req.uid, req.body || {});
    if (!out.error) audit(req.uid, `Creó el sorteo "${String(req.body?.title || '').slice(0, 60)}" (${Math.trunc(Number(req.body?.prizeXp))} XP).`);
    reply(res, out);
  });
  app.post('/api/admin/giveaway/end', auth, admin, async (req, res) => {
    if (!community.giveawayEndNow(Math.trunc(Number(req.body?.id)))) return res.status(404).json({ error: 'Ese sorteo ya terminó.' });
    await community.tick(bot.announce);
    audit(req.uid, `Cerró el sorteo #${Math.trunc(Number(req.body?.id))} antes de tiempo.`);
    res.json({ ok: true });
  });
  app.post('/api/admin/giveaway/cancel', auth, admin, (req, res) => {
    if (!community.giveawayCancel(Math.trunc(Number(req.body?.id)))) return res.status(404).json({ error: 'Ese sorteo ya terminó.' });
    audit(req.uid, `Canceló el sorteo #${Math.trunc(Number(req.body?.id))}.`);
    res.json({ ok: true });
  });

  app.post('/api/admin/goal', auth, admin, (req, res) => {
    const out = community.goalCreate(req.uid, req.body || {});
    if (!out.error) audit(req.uid, `Lanzó el reto de comunidad "${String(req.body?.title || '').slice(0, 60)}".`);
    reply(res, out);
  });
  app.post('/api/admin/goal/cancel', auth, admin, (req, res) => {
    if (!community.goalCancel(Math.trunc(Number(req.body?.id)))) return res.status(404).json({ error: 'Ese reto ya terminó.' });
    audit(req.uid, `Canceló el reto de comunidad #${Math.trunc(Number(req.body?.id))}.`);
    res.json({ ok: true });
  });

  app.get('/api/admin/applications', auth, admin, (req, res) => res.json({ items: community.applicationsAdmin(String(req.query.status || '')), settings: community.appSettings() }));
  app.post('/api/admin/applications/settings', auth, admin, (req, res) => {
    const out = community.appSettingsSave(req.body || {});
    if (!out.error) audit(req.uid, `Actualizó las postulaciones (${out.settings.open ? 'abiertas' : 'cerradas'}).`);
    reply(res, out);
  });
  app.post('/api/admin/applications/review', auth, admin, (req, res) => {
    const out = community.applicationReview(req.uid, req.body || {});
    if (!out.error) bot.alert({ type: 'admin_accion', user: out.userId, details: `${req.body.decision === 'accepted' ? 'Aceptó' : 'Rechazó'} la postulación para **${out.position}**.` });
    reply(res, out);
  });

  // ---------- admin: Calendario Navideño y preguntas de Trivia ----------
  app.get('/api/admin/xmas', auth, admin, (_q, res) => res.json(xmas.adminOverview()));
  app.get('/api/admin/xmas/day', auth, admin, (req, res) => reply(res, xmas.adminDay(req.query.day)));
  app.post('/api/admin/xmas/gifts', auth, admin, async (req, res) => {
    const out = await xmas.addGifts(req.uid, req.body || {}, bot);
    if (!out.error) audit(req.uid, `Agregó ${out.added} regalo${out.added === 1 ? '' : 's'} al día ${Math.trunc(Number(req.body?.day))} del Calendario Navideño.`);
    reply(res, out);
  });
  app.post('/api/admin/xmas/gifts/delete', auth, admin, (req, res) => {
    if (!xmas.deleteGift(Math.trunc(Number(req.body?.id)))) return res.status(404).json({ error: 'Ese regalo ya fue reclamado o no existe.' });
    audit(req.uid, `Quitó un regalo del Calendario Navideño (#${Math.trunc(Number(req.body?.id))}).`);
    res.json({ ok: true });
  });
  app.post('/api/admin/xmas/resend', auth, admin, async (req, res) => reply(res, await xmas.resend(Math.trunc(Number(req.body?.id)), bot)));
  app.post('/api/admin/xmas/settings', auth, admin, (req, res) => { const out = xmas.saveSettings(req.body || {}); audit(req.uid, `Calendario Navideño: días anteriores ${out.allowLate ? 'permitidos' : 'bloqueados'}.`); res.json(out); });

  app.get('/api/admin/trivia', auth, admin, (_q, res) => res.json({ items: arcade.triviaList() }));
  app.post('/api/admin/trivia', auth, admin, (req, res) => { const out = arcade.triviaAdd(req.uid, req.body || {}); if (!out.error) audit(req.uid, 'Agregó una pregunta a la Trivia TMD.'); reply(res, out); });
  app.post('/api/admin/trivia/delete', auth, admin, (req, res) => (arcade.triviaDelete(Math.trunc(Number(req.body?.id))) ? res.json({ ok: true }) : res.status(404).json({ error: 'No existe.' })));

  return app;
}

const listen = () => createApp().listen(cfg.port, () => console.log(`API lista en ${cfg.publicUrl} (puerto ${cfg.port})`));
module.exports = { listen, createApp };
