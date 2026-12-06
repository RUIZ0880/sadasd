const { Client, GatewayIntentBits: I, EmbedBuilder, PermissionFlagsBits, AuditLogEvent, Events } = require('discord.js');
const cfg = require('./config');
const db = require('./db');
const xp = require('./xp');
const U = require('./util');
const engage = require('./engage');
const community = require('./community');
const xmas = require('./xmas');
const { evaluate } = require('./antifarm');

const client = new Client({
  intents: [I.Guilds, I.GuildMembers, I.GuildMessages, I.MessageContent, I.GuildVoiceStates, I.GuildModeration],
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const guild = () => client.guilds.cache.get(cfg.guildId) || null;
const known = new Set(); // usuarios ya guardados en la base de datos

// ---------------------------------------------------------------- sincronización de perfiles
const upsert = db.prepare(`INSERT INTO users(id, username, display_name, avatar, roles, joined_at, in_guild)
  VALUES(@id, @username, @display, @avatar, @roles, @joined, 1)
  ON CONFLICT(id) DO UPDATE SET username=@username, display_name=@display, avatar=@avatar,
    roles=@roles, joined_at=@joined, in_guild=1`);

function syncMember(m) {
  if (!m || m.user.bot) return;
  upsert.run({
    id: m.id, username: m.user.username, display: m.displayName,
    avatar: m.displayAvatarURL({ extension: 'png', size: 256 }),
    roles: JSON.stringify([...m.roles.cache.keys()].filter(id => id !== cfg.guildId)),
    joined: m.joinedTimestamp || 0,
  });
  known.add(m.id);
}
const ensureMember = m => { if (m && !known.has(m.id)) syncMember(m); };

/** Trae banner y color de acento desde Discord (el banner solo viene al pedir el usuario completo). */
async function refreshUser(id) {
  if (!client.isReady()) return;
  try {
    const u = await client.users.fetch(id, { force: true });
    db.prepare('UPDATE users SET banner = ?, accent = ?, banner_synced = ? WHERE id = ?')
      .run(u.bannerURL({ extension: 'png', size: 1024 }) || null, u.accentColor ?? null, Date.now(), id);
  } catch (e) { console.warn('No pude refrescar el perfil de', id, e.message); }
}

const fetchMember = id => guild()?.members.fetch(id).catch(() => null) ?? Promise.resolve(null);

function roleMeta(ids) {
  const g = guild(); if (!g) return [];
  return ids.map(id => g.roles.cache.get(id)).filter(r => r && r.id !== g.id)
    .sort((a, b) => b.position - a.position)
    .map(r => ({ id: r.id, name: r.name, position: r.position,
      color: r.color ? '#' + r.color.toString(16).padStart(6, '0') : null }));
}

function isAdmin(id) {
  const m = guild()?.members.cache.get(id);
  if (m) return m.roles.cache.hasAny(...cfg.adminRoleIds);
  const row = db.prepare('SELECT roles FROM users WHERE id = ?').get(id);
  return !!row && JSON.parse(row.roles).some(r => cfg.adminRoleIds.includes(r));
}

// ---------------------------------------------------------------- alertas
const TYPES = {
  farmeo:         ['shield-alert', 'Posible farmeo de mensajes', 'medium'],
  mencion_masiva: ['message-square-warning', 'Menciones masivas', 'high'],
  everyone:       ['message-square-warning', 'Intento de @everyone / @here', 'high'],
  invitacion:     ['link-2', 'Invitación a otro servidor', 'medium'],
  cuenta_nueva:   ['user-plus', 'Cuenta nueva entró al servidor', 'low'],
  raid:           ['users', 'Posible raid: muchas entradas seguidas', 'high'],
  voz_larga:      ['mic', 'Sesión de voz inusualmente larga', 'medium'],
  rol_admin:      ['key-round', 'Rol de administrador asignado', 'high'],
  ban:            ['gavel', 'Usuario baneado', 'medium'],
  borrado_masivo: ['trash-2', 'Borrado masivo de mensajes', 'high'],
  xp_anomalo:     ['coins', 'Ganancia de XP anormal', 'high'],
  racha:          ['coins', 'Racha de victorias sospechosa', 'medium'],
  acceso_admin:   ['ban', 'Acceso denegado al panel admin', 'high'],
  admin_xp:       ['shield-check', 'Ajuste de XP hecho por un admin', 'low'],
  error:          ['bug', 'Error del bot', 'high'],
  sancion:        ['gavel', 'Sanción aplicada desde el panel', 'medium'],
  admin_accion:   ['shield-check', 'Acción de un admin en el panel', 'low'],
};
const NO_COOLDOWN = new Set(['admin_xp', 'admin_accion', 'sancion']);
const COLORS = { high: 0xff1f1f, medium: 0xff8a00, low: 0xf5c542 };
const lastAlert = new Map();

async function resolveUser(u) {
  if (!u) return null;
  if (typeof u === 'string') return client.users.cache.get(u) || (await client.users.fetch(u).catch(() => null));
  return u.user || u;
}

/** Envía un embed de seguridad al canal de alertas, siempre identificando a la persona. */
async function alert({ type, user, channel, details, fields = [] }) {
  const [icon, title, severity] = TYPES[type] || ['triangle-alert', type, 'medium'];
  const u = await resolveUser(user);
  const now = Date.now(), key = `${type}:${u?.id || '-'}`;
  if (!NO_COOLDOWN.has(type) && now - (lastAlert.get(key) || 0) < cfg.alerts.cooldownMs) return;
  lastAlert.set(key, now);
  db.prepare('INSERT INTO alerts(ts, type, user_id, text) VALUES(?, ?, ?, ?)').run(now, type, u?.id || null, details || title);

  const embed = new EmbedBuilder().setColor(COLORS[severity])
    .setAuthor({ name: `TMD Seguridad  |  ${title}`, iconURL: `${cfg.publicUrl}/assets/icons/${icon}.png` })
    .setFooter({ text: 'TMD Community', iconURL: `${cfg.publicUrl}/assets/logo.png` }).setTimestamp();
  if (details) embed.setDescription(details);
  if (u) {
    embed.setThumbnail(u.displayAvatarURL({ extension: 'png', size: 256 }));
    embed.addFields({ name: 'Usuario', value: `<@${u.id}>\n${u.username}\nID: \`${u.id}\``, inline: true });
  }
  if (channel) embed.addFields({ name: 'Canal', value: `<#${channel.id ?? channel}>`, inline: true });
  if (fields.length) embed.addFields(fields);
  try { await (await client.channels.fetch(cfg.alertChannelId)).send({ embeds: [embed] }); }
  catch (e) { console.error('No pude enviar la alerta:', e.message); }
}

async function executorOf(type, match) {
  await sleep(1500);
  try {
    const logs = await guild().fetchAuditLogs({ type, limit: 6 });
    return logs.entries.find(e => Date.now() - e.createdTimestamp < 20_000 && match(e))?.executor || null;
  } catch { return null; }
}
const byField = by => (by ? [{ name: 'Lo hizo', value: `<@${by.id}>\n${by.username}\nID: \`${by.id}\``, inline: true }] : []);

// ---------------------------------------------------------------- mensajes
const INVITE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([\w-]+)/gi;

function securityChecks(m) {
  if (isAdmin(m.author.id)) return;
  const text = m.content || '';
  if (m.mentions.users.size >= cfg.alerts.massMentions)
    alert({ type: 'mencion_masiva', user: m.author, channel: m.channel, details: `Mencionó a ${m.mentions.users.size} personas en un mensaje.` });
  if (/@(everyone|here)/.test(text) && !m.member?.permissions.has(PermissionFlagsBits.MentionEveryone))
    alert({ type: 'everyone', user: m.author, channel: m.channel, details: 'Intentó usar @everyone o @here sin permiso.' });
  const bad = [...text.matchAll(INVITE)].filter(x => x[1].toLowerCase() !== 'tmd');
  if (bad.length)
    alert({ type: 'invitacion', user: m.author, channel: m.channel, details: `Publicó una invitación a otro servidor: ${bad[0][0]}` });
}

client.on(Events.MessageCreate, m => {
  try {
    if (m.guildId !== cfg.guildId || m.author.bot || m.system) return;
    ensureMember(m.member);
    if (!known.has(m.author.id)) return; // aún sin perfil: se guardará con su siguiente evento
    xp.countMessage(m.author.id); // cuenta TODOS los chats
    securityChecks(m);
    const r = evaluate(m);
    if (r.valid) {
      xp.grant(m.author.id, 'msg', Math.round(cfg.xp.msgXp * (r.bonus ? cfg.xp.bonus : 1)));
      engage.addProgress(m.author.id, 'valid_msg');
      if (r.media) engage.addProgress(m.author.id, 'media');
      engage.checkBadges(m.author.id);
    }
    if (r.flagged) alert({
      type: 'farmeo', user: m.author, channel: m.channel,
      details: 'Mandó 6 o más mensajes cortos, repetidos o sin conversación en 10 minutos. Esos mensajes no dan XP.',
      fields: [{ name: 'Último mensaje', value: (m.content || '(sin texto)').slice(0, 200) }],
    });
  } catch (e) { console.error('messageCreate:', e); }
});

client.on(Events.MessageBulkDelete, async (msgs, channel) => {
  if (channel.guildId !== cfg.guildId || msgs.size < 10) return;
  const by = await executorOf(AuditLogEvent.MessageBulkDelete, () => true);
  alert({ type: 'borrado_masivo', user: by, channel, details: `Se borraron ${msgs.size} mensajes de golpe.` });
});

// ---------------------------------------------------------------- voz (cada minuto)
const sessions = new Map(), longAlerted = new Set();
function voiceTick() {
  const g = guild(); if (!g) return;
  const seen = new Set(), now = Date.now();
  for (const chId of cfg.voiceChannelIds) {
    const ch = g.channels.cache.get(chId);
    if (!ch?.members) continue;
    const humans = [...ch.members.values()].filter(m => !m.user.bot);
    for (const m of humans) {
      seen.add(m.id);
      if (!sessions.has(m.id)) sessions.set(m.id, now);
      ensureMember(m);
      // Solo cuenta con 2+ personas, sin ensordecer y fuera del canal AFK
      if (humans.length < 2 || m.voice.selfDeaf || m.voice.serverDeaf || ch.id === g.afkChannelId) continue;
      xp.countVoice(m.id, 60_000);
      xp.grant(m.id, 'voice', Math.round(cfg.xp.voicePerMin * cfg.xp.bonus));
      engage.addProgress(m.id, 'voice_min');
      engage.checkBadges(m.id);
      const hours = (now - sessions.get(m.id)) / 3.6e6;
      if (hours >= cfg.alerts.longVoiceHours && !longAlerted.has(m.id)) {
        longAlerted.add(m.id);
        alert({ type: 'voz_larga', user: m, channel: ch, details: `Lleva ${hours.toFixed(1)} horas seguidas en voz.` });
      }
    }
  }
  for (const id of [...sessions.keys()]) if (!seen.has(id)) { sessions.delete(id); longAlerted.delete(id); }
}

// ---------------------------------------------------------------- miembros
const joins = [];
client.on(Events.GuildMemberAdd, m => {
  if (m.guild.id !== cfg.guildId || m.user.bot) return;
  syncMember(m);
  const ageDays = (Date.now() - m.user.createdTimestamp) / 864e5;
  if (ageDays < cfg.alerts.newAccountDays)
    alert({ type: 'cuenta_nueva', user: m, details: `Cuenta creada hace ${ageDays.toFixed(1)} días.` });
  const now = Date.now();
  joins.push({ id: m.id, t: now });
  while (joins.length && now - joins[0].t > cfg.alerts.raidWindowMs) joins.shift();
  if (joins.length >= cfg.alerts.raidJoins)
    alert({ type: 'raid', user: m, details: `${joins.length} personas entraron en menos de un minuto:\n${joins.map(j => `<@${j.id}>`).join(' ')}` });
});
client.on(Events.GuildMemberRemove, m => {
  if (m.guild.id === cfg.guildId) db.prepare('UPDATE users SET in_guild = 0 WHERE id = ?').run(m.id);
});
client.on(Events.GuildMemberUpdate, async (oldM, newM) => {
  if (newM.guild.id !== cfg.guildId) return;
  syncMember(newM);
  if (oldM.partial) return;
  for (const role of newM.roles.cache.filter(r => !oldM.roles.cache.has(r.id)).values()) {
    if (!role.permissions.has(PermissionFlagsBits.Administrator)) continue;
    const by = await executorOf(AuditLogEvent.MemberRoleUpdate, e => e.target?.id === newM.id);
    alert({ type: 'rol_admin', user: newM, details: `Recibió el rol **${role.name}**, que tiene permiso de Administrador.`, fields: byField(by) });
  }
});
client.on(Events.GuildBanAdd, async ban => {
  if (ban.guild.id !== cfg.guildId) return;
  const by = await executorOf(AuditLogEvent.MemberBanAdd, e => e.target?.id === ban.user.id);
  alert({ type: 'ban', user: ban.user, details: ban.reason ? `Motivo: ${ban.reason}` : 'Sin motivo indicado.', fields: byField(by) });
});

// ---------------------------------------------------------------- roles de la tienda, anuncios y sanciones
const DANGEROUS = [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageMessages, PermissionFlagsBits.KickMembers, PermissionFlagsBits.BanMembers, PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.MentionEveryone, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ManageNicknames, PermissionFlagsBits.ViewAuditLog];

/** Un rol solo se puede vender si es inofensivo y está por debajo del rol del bot. */
function roleCheck(roleId) {
  const g = guild(), role = g?.roles.cache.get(roleId);
  if (!role || role.id === g.id) return { ok: false, error: 'Ese rol no existe en el servidor.' };
  if (role.managed) return { ok: false, error: 'Ese rol lo gestiona una integración.' };
  if (role.permissions.any(DANGEROUS)) return { ok: false, error: 'Ese rol tiene permisos de moderación; por seguridad no se puede vender.' };
  if (role.position >= (g.members.me?.roles.highest.position ?? 0)) return { ok: false, error: 'Sube el rol del bot por encima de ese rol en Discord.' };
  return { ok: true, role };
}
const assignableRoles = () => (guild() ? [...guild().roles.cache.values()].filter(r => roleCheck(r.id).ok).sort((a, b) => b.position - a.position)
  .map(r => ({ id: r.id, name: r.name })) : []);
const hasRole = (uid, roleId) => !!guild()?.members.cache.get(uid)?.roles.cache.has(roleId);
async function giveRole(uid, roleId, reason) {
  const m = await fetchMember(uid);
  if (!m) throw new Error('El miembro no está en el servidor');
  await m.roles.add(roleId, reason);
}
async function expireRoles() {
  const rows = db.prepare('SELECT id, user_id, role_id FROM purchases WHERE role_id IS NOT NULL AND expires_at > 0 AND expires_at < ? AND removed = 0').all(Date.now());
  for (const r of rows) {
    try { const m = await fetchMember(r.user_id); if (m) await m.roles.remove(r.role_id, 'Venció el rol de la tienda TMD'); }
    catch (e) { console.warn('No pude quitar el rol vencido:', e.message); }
    db.prepare('UPDATE purchases SET removed = 1 WHERE id = ?').run(r.id);
  }
}

/** Mensaje directo con embed a UNA persona (por ejemplo, su regalo del Calendario Navideño). Devuelve true si Discord lo entregó. */
async function dm(userId, { title, description, fields = [], footer }) {
  try {
    const u = await client.users.fetch(userId);
    const embed = new EmbedBuilder().setColor(0xff2d2d).setTitle(String(title).slice(0, 256)).setDescription(String(description).slice(0, 4000)).setTimestamp()
      .setFooter({ text: footer || 'TMD Community', iconURL: `${cfg.publicUrl}/assets/logo.png` });
    if (fields.length) embed.addFields(fields.slice(0, 10).map(f => ({ name: String(f.name).slice(0, 256), value: String(f.value).slice(0, 1024), inline: !!f.inline })));
    await u.send({ embeds: [embed] });
    return true;
  } catch (e) { console.error('No pude enviar el mensaje directo:', e.message); return false; }
}

async function announce({ title, description }) {
  if (!cfg.announceChannelId) return;
  try {
    const embed = new EmbedBuilder().setColor(0xff2d2d).setTitle(title).setDescription(description).setTimestamp()
      .setAuthor({ name: 'TMD Community', iconURL: `${cfg.publicUrl}/assets/logo.png` });
    await (await client.channels.fetch(cfg.announceChannelId)).send({ embeds: [embed] });
  } catch (e) { console.error('No pude anunciar:', e.message); }
}

const TIMEOUTS = [10, 60, 360, 1440, 10080];
/** Advertir o aislar a un miembro desde el panel. Todo queda registrado y se avisa en el canal de alertas. */
async function sanction({ adminId, userId, action, minutes, reason }) {
  reason = String(reason || '').slice(0, 300);
  if (!['warn', 'timeout', 'untimeout'].includes(action)) return { error: 'Acción inválida.' };
  if (action === 'timeout' && !TIMEOUTS.includes(minutes)) return { error: 'Duración inválida.' };
  if (adminId === userId) return { error: 'No puedes sancionarte a ti mismo.' };
  if (isAdmin(userId)) return { error: 'No puedes sancionar a otro administrador.' };
  const m = await fetchMember(userId);
  if (!m) return { error: 'Ese miembro no está en el servidor.' };
  const tag = `Panel TMD (${adminId})${reason ? ': ' + reason : ''}`.slice(0, 500);
  try {
    if (action === 'warn') {
      U.notify(userId, 'Advertencia del staff', reason || 'Recibiste una advertencia.');
      await m.send(`Recibiste una advertencia del staff de TMD${reason ? `: ${reason}` : '.'}`).catch(() => {});
    } else {
      if (!m.moderatable) return { error: 'El bot no puede aislar a este miembro (su rol está por encima del bot).' };
      await m.timeout(action === 'timeout' ? minutes * 60_000 : null, tag);
    }
  } catch (e) { return { error: `Discord rechazó la acción: ${e.message}` }; }
  db.prepare('INSERT INTO mod_log(ts, admin_id, user_id, action, minutes, reason) VALUES(?, ?, ?, ?, ?, ?)').run(Date.now(), adminId, userId, action, minutes || 0, reason);
  const warns = db.prepare("SELECT COUNT(*) AS n FROM mod_log WHERE user_id = ? AND action = 'warn'").get(userId).n;
  const label = { warn: 'Advertencia', timeout: `Aislamiento de ${minutes >= 1440 ? minutes / 1440 + ' d' : minutes >= 60 ? minutes / 60 + ' h' : minutes + ' min'}`, untimeout: 'Se quitó el aislamiento' }[action];
  alert({ type: 'sancion', user: userId, details: `${label}${reason ? `\nMotivo: ${reason}` : ''}\nAdvertencias acumuladas: ${warns}`,
    fields: [{ name: 'Admin', value: `<@${adminId}>\nID: \`${adminId}\``, inline: true }] });
  return { ok: true, label, warns };
}

// ---------------------------------------------------------------- arranque
client.once(Events.ClientReady, async () => {
  const g = guild();
  if (!g) return console.error(`El bot no está dentro del servidor ${cfg.guildId}. Invítalo primero.`);
  await Promise.all([g.members.fetch(), g.channels.fetch(), g.roles.fetch()]);
  const present = new Set();
  db.transaction(() => {
    for (const m of g.members.cache.values()) { if (m.user.bot) continue; syncMember(m); present.add(m.id); }
    for (const r of db.prepare('SELECT id FROM users WHERE in_guild = 1').all())
      if (!present.has(r.id)) db.prepare('UPDATE users SET in_guild = 0 WHERE id = ?').run(r.id);
  })();
  setInterval(voiceTick, 60_000);
  const housekeeping = () => { expireRoles().catch(e => console.error('expireRoles:', e.message)); engage.runAwards(announce).catch(e => console.error('runAwards:', e.message)); };
  housekeeping(); setInterval(housekeeping, 5 * 60_000);
  const communityTick = () => { community.tick(announce).catch(e => console.error('community:', e.message)); try { xmas.tick({ isAdmin, alert, dm }); } catch (e) { console.error('calendario:', e.message); } };
  communityTick(); setInterval(communityTick, 30_000); // sorteos y retos se cierran solos
  console.log(`Bot listo como ${client.user.tag} | ${present.size} miembros sincronizados`);
});
client.on('error', e => console.error('Discord:', e.message));
process.on('unhandledRejection', e => {
  console.error('unhandledRejection:', e);
  if (client.isReady()) alert({ type: 'error', details: '```' + String(e?.stack || e).slice(0, 900) + '```' });
});

function start() {
  if (process.env.TMD_NO_BOT) return console.log('Bot desactivado (TMD_NO_BOT): solo API.');
  if (!cfg.token) throw new Error('Falta DISCORD_TOKEN en el archivo .env');
  return client.login(cfg.token);
}

module.exports = { client, start, alert, guild, isAdmin, roleMeta, syncMember, refreshUser, fetchMember, roleCheck, assignableRoles, hasRole, giveRole, announce, dm, sanction, TIMEOUTS };
