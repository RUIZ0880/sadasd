require('dotenv').config();
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const list = s => s.split(',').map(x => x.trim()).filter(Boolean);

module.exports = {
  token: env('DISCORD_TOKEN'),
  clientId: env('DISCORD_CLIENT_ID', '1575961307310587964'),
  clientSecret: env('DISCORD_CLIENT_SECRET'),
  guildId: env('GUILD_ID', '1518487253041807472'),
  alertChannelId: env('ALERT_CHANNEL_ID', '1571677338377130044'),
  adminRoleIds: list(env('ADMIN_ROLE_IDS', '1565930774216048782')),
  voiceChannelIds: list(env('VOICE_CHANNEL_IDS',
    '1518507030220902451,1518507031089119386,1518507032809046208,1563752419303755776,1563753936203022457,1563753674252091472')),
  publicUrl: env('PUBLIC_URL', 'http://localhost:3000').replace(/\/$/, ''),
  port: Number(env('PORT', 3000)),
  jwtSecret: env('JWT_SECRET'),
  inviteUrl: 'https://discord.gg/tmd',
  // Zona horaria para "hoy", rachas y rankings semanales/mensuales (cámbiala si tu comunidad es de otro país)
  timezone: env('TIMEZONE', 'America/Mexico_City'),
  // Canal opcional para anuncios públicos (ganadores semanales, eventos de XP). Si está vacío, no se anuncia.
  announceChannelId: env('ANNOUNCE_CHANNEL_ID', ''),

  // ---- Ajusta aquí la economía de XP (valores moderados) ----
  xp: {
    levelK: 17,                 // XP para nivel L = 17 * L^2
    voicePerMin: 2,             // XP por minuto en voz
    voiceDailyCap: 480,         // tope diario de XP por voz
    msgXp: 8,                   // XP por mensaje válido
    msgDailyCap: 240,           // tope diario de XP por mensajes (30 mensajes válidos)
    msgCooldownMs: 45_000,      // mínimo entre mensajes que dan XP
    bonus: 1.2,                 // +20% voz, videos, notas de voz y chats de canales de voz
    minChars: 12,               // largo mínimo de un mensaje de texto (sin links/emojis/menciones)
    minWords: 3,
    conversationWindowMs: 10 * 60_000, // debe haber hablado otra persona en el canal en este lapso
  },
  bet: {
    min: 10, max: 250,          // apuesta mínima y máxima por partida (el Snake también deja jugar gratis con 0)
    chips: [10, 25, 50, 100, 250],
    cooldownMs: 1500,           // mínimo entre partidas
    dailyLossLimit: 1500,       // máximo de XP que se puede perder jugando por día
    rtp: 0.96,                  // retorno teórico de los juegos de azar (4% de ventaja de la casa)
    sessionIdleMs: 15 * 60_000, // una partida abandonada se da por perdida pasado este tiempo
  },
  arcade: {
    dailyXpCap: 250,            // XP máximo por día entre todos los juegos sin apuesta (Palabra, 2048, Memoria, Secuencia, Trivia)
    sessionIdleMs: 20 * 60_000, // una partida sin actividad se descarta pasado este tiempo
  },
  christmas: {
    roleId: env('CHRISTMAS_ROLE_ID', '1578437308133146684'), // solo quien tenga este rol puede abrir las puertas del Calendario Navideño
  },
  community: {
    applyMinLevel: 3,           // nivel mínimo para postularse al staff (editable desde el panel admin)
    applyCooldownDays: 7,       // espera tras una postulación rechazada
    giveawayMaxXp: 50_000,
    goalMaxReward: 5_000,
  },
  engage: {
    dailyBase: 30, dailyStep: 10, dailyStepCap: 10,   // recompensa diaria = 30 + 10 por día de racha (hasta 10)
    streakMilestones: { 7: 150, 14: 300, 30: 800 },   // bonus único al llegar a esa racha
    weeklyPrizes: [500, 300, 150],                    // premio a los 3 primeros de la semana
    monthlyPrizes: [1500, 900, 500],
    missions: [
      { id: 'voz30', title: 'Pasa 30 minutos en voz', type: 'voice_min', goal: 30, reward: 60 },
      { id: 'chat15', title: 'Escribe 15 mensajes con conversación', type: 'valid_msg', goal: 15, reward: 50 },
      { id: 'media1', title: 'Manda un video o una nota de voz', type: 'media', goal: 1, reward: 40 },
      { id: 'juega3', title: 'Juega 3 partidas en Juegos', type: 'bets', goal: 3, reward: 30 },
    ],
  },
  alerts: {
    newAccountDays: 7,
    raidJoins: 5, raidWindowMs: 60_000,
    massMentions: 6,
    longVoiceHours: 8,
    winStreak: 8,
    hourlyGameGain: 3000,
    cooldownMs: 5 * 60_000,     // no repite la misma alerta del mismo usuario antes de esto
  },
};
