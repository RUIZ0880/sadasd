const cfg = require('./config');
const { MessageFlags } = require('discord.js');

const recent = new Map();   // userId -> [{t, text}] últimos mensajes
const lastXp = new Map();   // userId -> timestamp del último mensaje con XP
const channelTalk = new Map(); // channelId -> [{u, t}] quién habló y cuándo
const strikes = new Map();  // userId -> [timestamps] mensajes de farmeo
const A = cfg.xp;

const clean = s => s
  .replace(/<a?:\w+:\d+>|<[@#&!]+\d+>|https?:\/\/\S+|[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();
const bigrams = s => { const o = new Set(); for (let i = 0; i < s.length - 1; i++) o.add(s.slice(i, i + 2)); return o; };
const similarity = (a, b) => {
  if (!a.size || !b.size) return 0;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
};

const hasVideo = m => [...m.attachments.values()].some(a => (a.contentType || '').startsWith('video/'));
const hasVoiceNote = m => m.flags.has(MessageFlags.IsVoiceMessage);
const isVoiceChat = m => cfg.voiceChannelIds.includes(m.channelId) || m.channel?.isVoiceBased?.();

/**
 * Evalúa un mensaje. Devuelve { valid, reason, bonus, flagged }.
 * flagged = true cuando el usuario acumula demasiados intentos de farmeo seguidos.
 */
function evaluate(m) {
  const now = Date.now(), uid = m.author.id;
  const media = hasVideo(m) || hasVoiceNote(m);
  const bonus = media || isVoiceChat(m);

  // ¿Habló otra persona en este canal hace poco? (evita monólogos para farmear)
  const talk = (channelTalk.get(m.channelId) || []).filter(x => now - x.t < A.conversationWindowMs);
  const someoneElse = talk.some(x => x.u !== uid);
  talk.push({ u: uid, t: now });
  channelTalk.set(m.channelId, talk.slice(-50));

  const text = clean(m.content || '');
  const words = text ? text.split(' ') : [];
  const hist = (recent.get(uid) || []).filter(x => now - x.t < 10 * 60_000);
  const bg = bigrams(text);
  const copied = text && hist.some(x => similarity(bg, x.bg) >= 0.8);
  hist.push({ t: now, bg }); recent.set(uid, hist.slice(-6));

  let reason = null;
  if (!media && (text.length < A.minChars || words.length < A.minWords)) reason = 'corto';
  else if (text && (new Set(text.replace(/\s/g, '')).size < 5 ||
    Math.max(...Object.values(words.reduce((o, w) => (o[w] = (o[w] || 0) + 1, o), {}))) / words.length > 0.6)) reason = 'repetitivo';
  else if (copied) reason = 'copiado';
  else if (!someoneElse) reason = 'sin_conversacion';
  else if (now - (lastXp.get(uid) || 0) < A.msgCooldownMs) reason = 'cooldown';

  let flagged = false;
  if (['corto', 'repetitivo', 'copiado'].includes(reason)) {
    const s = (strikes.get(uid) || []).filter(t => now - t < 10 * 60_000); s.push(now); strikes.set(uid, s);
    flagged = s.length >= 6;
    if (flagged) strikes.delete(uid);
  }
  if (!reason) lastXp.set(uid, now);
  return { valid: !reason, reason, bonus, media, flagged };
}

setInterval(() => { // limpieza de memoria
  const now = Date.now();
  for (const [k, v] of channelTalk) if (!v.some(x => now - x.t < A.conversationWindowMs)) channelTalk.delete(k);
  for (const [k, v] of recent) if (!v.some(x => now - x.t < 10 * 60_000)) recent.delete(k);
}, 10 * 60_000).unref();

module.exports = { evaluate };
