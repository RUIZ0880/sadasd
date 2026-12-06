// Juegos de TMD. Todo se decide aquí en el servidor: la app solo muestra lo que el servidor le cuenta.
//  - Instantáneos (una petición): Cara o Cruz, Dados Pro, Ruleta, Plinko, Slots 777.
//  - Con partida en curso (apuesta al empezar, retiro cuando quieras): Crash X, Minas, Torre, Hi-Lo, Snake.
const crypto = require('crypto');
const db = require('./db');
const cfg = require('./config');
const xp = require('./xp');
const U = require('./util');
const Snake = require('./snakecore');

const B = cfg.bet, RTP = B.rtp;
const rnd = (a, b) => crypto.randomInt(a, b); // [a, b)
const floor2 = n => Math.floor(n * 100 + 1e-9) / 100;
const lastStart = new Map();

// ---------------------------------------------------------------- reglas y tablas de pago
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const ROULETTE = { // pago total (x2 = recuperas lo apostado y ganas lo mismo)
  rojo: { pay: 2, test: n => RED.has(n) }, negro: { pay: 2, test: n => n > 0 && !RED.has(n) },
  par: { pay: 2, test: n => n > 0 && n % 2 === 0 }, impar: { pay: 2, test: n => n % 2 === 1 },
  bajo: { pay: 2, test: n => n >= 1 && n <= 18 }, alto: { pay: 2, test: n => n >= 19 },
  doc1: { pay: 3, test: n => n >= 1 && n <= 12 }, doc2: { pay: 3, test: n => n >= 13 && n <= 24 }, doc3: { pay: 3, test: n => n >= 25 },
  verde: { pay: 36, test: n => n === 0 },
};
const COIN_CHANCE = 0.48;
const DICE = { minChance: 0.15, maxChance: 0.95 }; // el multiplicador máximo sale de aquí: 0.96 / 0.15 = 6.4x
const PLINKO = { rows: 8, tables: { // multiplicadores por casilla (de izquierda a derecha); retorno teórico ~96%
  low: [6, 1.8, 1.1, 0.9, 0.6, 0.9, 1.1, 1.8, 6],
  medium: [10, 3.2, 1.3, 0.7, 0.35, 0.7, 1.3, 3.2, 10],
  high: [10, 5.2, 1.5, 0.4, 0.2, 0.4, 1.5, 5.2, 10] } };
const SLOTS = { symbols: ['gem', 'seven', 'crown', 'star', 'coin'], weights: { gem: 3, seven: 5, crown: 8, star: 12, coin: 16 },
  triple: { gem: 15, seven: 8, crown: 5, star: 3, coin: 2 }, pair: { gem: 4, seven: 2.5, crown: 1.7, star: 1.25, coin: 1.1 } };
const CRASH = { growth: 0.1, max: 25, graceMs: 120 };           // el multiplicador sube como e^(0.1·segundos)
const MINES = { cells: 25, cap: 24, options: [1, 3, 5, 10, 15, 20] };
const TOWER = { floors: 6, modes: { normal: Array(6).fill([3, 1]), expert: [[2, 1], [2, 1], [2, 1], [3, 1], [3, 1], [3, 1]] } }; // [puertas, trampas] por piso
const HILO = { cap: 35 };

const towerMults = mode => { let p = 1; return TOWER.modes[mode].map(([d, t]) => { p *= (d - t) / d; return floor2(RTP / p); }); };
const minesMult = (m, k) => { let p = 1; for (let i = 0; i < k; i++) p *= (MINES.cells - i) / (MINES.cells - m - i); return Math.min(MINES.cap, floor2(RTP * p)); };
const crashAt = elapsedSec => floor2(Math.exp(CRASH.growth * Math.max(0, elapsedSec)));
const cardRed = c => c.s === 1 || c.s === 2;
const hiloProb = (c, g) => (g === 'higher' ? (13 - c.v) / 13 : g === 'lower' ? (c.v - 1) / 13 : 0.5);

const CATALOG = [ // el texto y el dibujo de cada juego viven en la app; aquí van los datos que mandan
  { id: 'snake', cat: 'strategy', kind: 'session', max: Snake.MAX_MULT, min: 0 },
  { id: 'crash', cat: 'jackpot', kind: 'session', max: CRASH.max },
  { id: 'plinko', cat: 'instant', kind: 'instant', max: 10 },
  { id: 'roulette', cat: 'instant', kind: 'instant', max: 36 },
  { id: 'mines', cat: 'strategy', kind: 'session', max: MINES.cap },
  { id: 'tower', cat: 'strategy', kind: 'session', max: towerMults('expert')[5] },
  { id: 'slots', cat: 'jackpot', kind: 'instant', max: Math.max(...Object.values(SLOTS.triple)) },
  { id: 'hilo', cat: 'strategy', kind: 'session', max: HILO.cap },
  { id: 'dice', cat: 'instant', kind: 'instant', max: floor2(RTP / DICE.minChance) },
  { id: 'coin', cat: 'instant', kind: 'instant', max: 2 },
];
const KIND = Object.fromEntries(CATALOG.map(g => [g.id, g.kind]));

// ---------------------------------------------------------------- utilidades de cuenta
const lossToday = uid => Math.max(0, -db.prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM bets WHERE user_id = ? AND day = ?').get(uid, U.localDay()).n);
const lossLeft = uid => Math.max(0, B.dailyLossLimit - lossToday(uid));
const xpOf = uid => db.prepare('SELECT xp FROM users WHERE id = ?').get(uid)?.xp;
const payoutOf = (bet, mult) => Math.floor(bet * mult + 1e-9); // se redondea a favor de la casa

function anomalies(uid) {
  const out = [], A = cfg.alerts;
  const last = db.prepare('SELECT delta FROM bets WHERE user_id = ? AND bet > 0 ORDER BY ts DESC, id DESC LIMIT ?').all(uid, A.winStreak);
  if (last.length === A.winStreak && last.every(b => b.delta > 0)) out.push({ type: 'racha', details: `Ganó ${A.winStreak} partidas seguidas.` });
  const hour = db.prepare('SELECT COALESCE(SUM(delta), 0) AS s FROM bets WHERE user_id = ? AND ts > ?').get(uid, Date.now() - 3.6e6).s;
  if (hour > A.hourlyGameGain) out.push({ type: 'xp_anomalo', details: `Ganó ${hour} XP jugando en la última hora.` });
  return out;
}

const maxStat = (uid, key, n) => db.prepare('INSERT INTO game_stats(user_id, key, value) VALUES(?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = MAX(value, excluded.value)').run(uid, key, n);
const statOf = (uid, key) => db.prepare('SELECT value FROM game_stats WHERE user_id = ? AND key = ?').get(uid, key)?.value || 0;

function stats(uid) {
  const r = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(delta > 0), 0) AS w, COALESCE(SUM(delta), 0) AS net FROM bets WHERE user_id = ?').get(uid);
  return { played: r.n, wins: r.w, net: r.net, snakeBest: statOf(uid, 'snake_best') };
}
const snakeTop = () => db.prepare(`SELECT u.id, COALESCE(u.display_name, u.username) AS name, u.avatar, s.value AS best FROM game_stats s JOIN users u ON u.id = s.user_id
  WHERE s.key = 'snake_best' AND s.value > 0 AND u.in_guild = 1 ORDER BY s.value DESC, u.id LIMIT 5`).all();

// ---------------------------------------------------------------- partidas en curso
const sessionRow = uid => {
  const r = db.prepare("SELECT * FROM game_sessions WHERE user_id = ? AND status = 'active'").get(uid);
  return r ? { ...r, state: JSON.parse(r.state) } : null;
};
const saveState = s => db.prepare('UPDATE game_sessions SET state = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(s.state), Date.now(), s.id);

function result(uid, game, bet, payout, extra = {}) {
  const newXp = xpOf(uid), delta = payout - bet;
  return { settled: true, game, bet, payout, delta, win: delta > 0, push: delta === 0 && bet > 0, mult: bet > 0 ? Math.round((payout / bet) * 100) / 100 : 0,
    xp: newXp, level: xp.levelOf(newXp), lossLeft: lossLeft(uid), ...extra };
}

/** Cierra una partida: devuelve el pago (0 si se perdió), anota el resultado y actualiza las estadísticas. */
function settle(sess, payout, extra = {}) {
  db.transaction(() => {
    db.prepare("UPDATE game_sessions SET status = 'done', updated_at = ? WHERE id = ?").run(Date.now(), sess.id);
    db.prepare('INSERT INTO bets(user_id, game, bet, delta, ts, day) VALUES(?, ?, ?, ?, ?, ?)').run(sess.user_id, sess.game, sess.bet, payout - sess.bet, Date.now(), U.localDay());
    if (payout > 0) xp.adjust(sess.user_id, payout);
  })();
  return result(sess.user_id, sess.game, sess.bet, payout, extra);
}

/** Una partida que se dejó abandonada (app cerrada, sin conexión...) se da por perdida: la apuesta ya se había descontado. */
function expireStale(uid) {
  const s = sessionRow(uid);
  if (!s) return;
  const idle = Date.now() - s.updated_at > B.sessionIdleMs;
  const crashed = s.game === 'crash' && Date.now() - s.state.startedAt > (Math.log(s.state.crash) / CRASH.growth) * 1000 + 8000;
  if (idle || crashed) settle(s, 0, { expired: true });
}

function publicView(s) {
  const st = s.state, base = { id: s.id, game: s.game, bet: s.bet };
  switch (s.game) {
    case 'crash': return { ...base, startedAt: st.startedAt, now: Date.now(), growth: CRASH.growth, max: CRASH.max };
    case 'mines': return { ...base, m: st.m, revealed: st.revealed, mult: st.revealed.length ? minesMult(st.m, st.revealed.length) : 1, next: st.revealed.length + 1 <= MINES.cells - st.m ? minesMult(st.m, st.revealed.length + 1) : null };
    case 'tower': { const ms = towerMults(st.mode); return { ...base, mode: st.mode, floor: st.path.length, path: st.path, mult: st.path.length ? ms[st.path.length - 1] : 1, next: ms[st.path.length] ?? null, mults: ms }; }
    case 'hilo': return { ...base, card: st.card, history: st.history, steps: st.steps, mult: st.steps ? Math.min(HILO.cap, floor2(RTP / st.P)) : 1,
      options: Object.fromEntries(['higher', 'lower', 'red', 'black'].map(g => { const p = g === 'red' || g === 'black' ? 0.5 : hiloProb(st.card, g); return [g, p > 0 ? { p, mult: Math.min(HILO.cap, floor2(RTP / (st.P * p))) } : null]; })) };
    case 'snake': return { ...base, seed: st.seed, size: Snake.SIZE, tickMs: Snake.TICK_MS, startedAt: st.startedAt, now: Date.now(), best: statOf(s.user_id, 'snake_best') };
    default: return base;
  }
}

// ---------------------------------------------------------------- información para la app
function info(uid) {
  expireStale(uid);
  const act = sessionRow(uid);
  return {
    bet: { min: B.min, max: B.max, chips: B.chips }, lossLeft: lossLeft(uid), dailyLossLimit: B.dailyLossLimit, rtp: RTP,
    stats: stats(uid), games: CATALOG, snakeTop: snakeTop(), active: act ? publicView(act) : null,
    rules: {
      coin: { chance: COIN_CHANCE, pay: 2 }, dice: DICE, roulette: Object.fromEntries(Object.entries(ROULETTE).map(([k, v]) => [k, v.pay])),
      plinko: PLINKO, slots: { symbols: SLOTS.symbols, weights: SLOTS.weights, triple: SLOTS.triple, pair: SLOTS.pair },
      crash: CRASH, mines: MINES, tower: { floors: TOWER.floors, modes: { normal: towerMults('normal'), expert: towerMults('expert') } },
      hilo: HILO, snake: { size: Snake.SIZE, tickMs: Snake.TICK_MS, cashMin: Snake.CASH_MIN, winApples: Snake.WIN_APPLES, maxMult: Snake.MAX_MULT,
        step: Math.round((Snake.payoutMult(Snake.CASH_MIN + 1) - Snake.payoutMult(Snake.CASH_MIN)) * 10000) / 10000 },
    },
  };
}

// ---------------------------------------------------------------- comprobaciones antes de jugar
function gate(uid, bet, { allowZero = false } = {}) {
  if (!Number.isInteger(bet) || bet < 0) return { error: 'Apuesta inválida.' };
  const user = db.prepare('SELECT xp FROM users WHERE id = ?').get(uid);
  if (!user) return { error: 'Usuario no encontrado.', status: 404 };
  expireStale(uid);
  const act = sessionRow(uid);
  if (act) return { error: 'Tienes una partida sin terminar. Continúala o retírate antes de empezar otra.', status: 409, active: publicView(act) };
  if (bet === 0 && allowZero) return null;
  if (bet < B.min || bet > B.max) return { error: `La apuesta va de ${B.min} a ${B.max} XP.` };
  if (user.xp < bet) return { error: `Necesitas ${bet} XP para esta apuesta.` };
  const lost = lossToday(uid);
  if (lost + bet > B.dailyLossLimit) return { error: lost >= B.dailyLossLimit ? `Llegaste a tu límite diario de pérdidas (${B.dailyLossLimit} XP). Vuelve mañana.` : `Esta apuesta superaría tu límite diario de pérdidas. Te quedan ${B.dailyLossLimit - lost} XP de margen.` };
  const now = Date.now();
  if (now - (lastStart.get(uid) || 0) < B.cooldownMs) return { error: 'Espera un momento entre partidas.', status: 429 };
  lastStart.set(uid, now);
  return null;
}

// ---------------------------------------------------------------- juegos instantáneos
const INSTANT = {
  coin(p) {
    if (!['cara', 'cruz'].includes(p.pick)) return { error: 'Elige cara o cruz.' };
    return () => { const win = rnd(0, 10000) < COIN_CHANCE * 10000; return { mult: win ? 2 : 0, result: { side: win ? p.pick : (p.pick === 'cara' ? 'cruz' : 'cara') } }; };
  },
  dice(p) {
    const t = Math.round(Number(p.threshold) * 100) / 100;
    if (!['under', 'over'].includes(p.dir) || !Number.isFinite(t) || t < 0 || t > 99.99) return { error: 'Revisa el rango del dado.' };
    const count = p.dir === 'under' ? Math.round(t * 100) : 9999 - Math.round(t * 100); // de 10,000 resultados posibles (0.00 a 99.99)
    if (count < DICE.minChance * 10000 || count > DICE.maxChance * 10000) return { error: `La probabilidad de ganar debe estar entre ${DICE.minChance * 100}% y ${DICE.maxChance * 100}%.` };
    return () => {
      const roll = rnd(0, 10000) / 100, win = p.dir === 'under' ? Math.round(roll * 100) < Math.round(t * 100) : Math.round(roll * 100) > Math.round(t * 100);
      return { mult: win ? floor2(RTP * 10000 / count) : 0, result: { roll, threshold: t, dir: p.dir, chance: count / 100 } };
    };
  },
  roulette(p) {
    const bet = ROULETTE[p.pick];
    if (!bet) return { error: 'Elige una apuesta válida.' };
    return () => { const n = rnd(0, 37), color = n === 0 ? 'verde' : RED.has(n) ? 'rojo' : 'negro'; return { mult: bet.test(n) ? bet.pay : 0, result: { n, color, pick: p.pick } }; };
  },
  plinko(p) {
    const table = PLINKO.tables[p.risk];
    if (!table) return { error: 'Elige un nivel de riesgo.' };
    return () => { const path = Array.from({ length: PLINKO.rows }, () => rnd(0, 2)), bucket = path.reduce((a, b) => a + b, 0); return { mult: table[bucket], result: { path, bucket, risk: p.risk } }; };
  },
  slots() {
    const bag = SLOTS.symbols.flatMap(s => Array(SLOTS.weights[s]).fill(s));
    return () => {
      const reels = [0, 1, 2].map(() => bag[rnd(0, bag.length)]);
      const [a, b, c] = reels;
      let mult = 0, kind = 'none', sym = null;
      if (a === b && b === c) { kind = 'triple'; sym = a; mult = SLOTS.triple[a]; }
      else if (a === b || b === c || a === c) { kind = 'pair'; sym = a === b ? a : (b === c ? b : a); mult = SLOTS.pair[sym]; }
      return { mult, result: { reels, kind, sym } };
    };
  },
};

function play(uid, game, bet, params = {}) {
  if (KIND[game] !== 'instant') return { error: 'Juego inválido.' };
  const roll = INSTANT[game](params || {});
  if (roll.error) return roll;
  const bad = gate(uid, bet);
  if (bad) return bad;
  const r = roll(), payout = payoutOf(bet, r.mult);
  db.transaction(() => {
    db.prepare('INSERT INTO bets(user_id, game, bet, delta, ts, day) VALUES(?, ?, ?, ?, ?, ?)').run(uid, game, bet, payout - bet, Date.now(), U.localDay());
    xp.adjust(uid, payout - bet);
  })();
  return { ...result(uid, game, bet, payout, { result: r.result }), anomalies: anomalies(uid) };
}

// ---------------------------------------------------------------- juegos con partida en curso
const START = {
  crash() {
    const u = rnd(1, 1_000_001) / 1_000_000;
    return { startedAt: Date.now(), crash: Math.min(CRASH.max, Math.max(1, floor2(RTP / u))) }; // P(llegar a x) = 0.96 / x
  },
  mines(p) {
    const m = Math.trunc(Number(p.mines));
    if (!MINES.options.includes(m)) return { error: 'Cantidad de minas inválida.' };
    const cells = Array.from({ length: MINES.cells }, (_, i) => i);
    for (let i = cells.length - 1; i > 0; i--) { const j = rnd(0, i + 1); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    return { m, mines: cells.slice(0, m).sort((a, b) => a - b), revealed: [] };
  },
  tower(p) {
    const mode = p.mode;
    if (!TOWER.modes[mode]) return { error: 'Elige Normal o Experto.' };
    return { mode, traps: TOWER.modes[mode].map(([doors, traps]) => { const set = new Set(); while (set.size < traps) set.add(rnd(0, doors)); return [...set]; }), path: [] };
  },
  hilo() { return { card: { v: rnd(1, 14), s: rnd(0, 4) }, P: 1, steps: 0, history: [] }; },
  snake() { return { seed: rnd(1, 2 ** 31), startedAt: Date.now() }; },
};

function start(uid, game, bet, params = {}) {
  if (KIND[game] !== 'session') return { error: 'Juego inválido.' };
  const bad = gate(uid, bet, { allowZero: game === 'snake' });
  if (bad) return bad;
  const state = START[game](params || {});
  if (state.error) return state;
  const id = crypto.randomBytes(9).toString('hex'), now = Date.now();
  db.transaction(() => {
    if (bet > 0) xp.adjust(uid, -bet);
    db.prepare('INSERT INTO game_sessions(id, user_id, game, bet, state, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(id, uid, game, bet, JSON.stringify(state), 'active', now, now);
  })();
  return { settled: false, view: publicView(sessionRow(uid)), xp: xpOf(uid), level: xp.levelOf(xpOf(uid)), lossLeft: lossLeft(uid) };
}

const ACTIONS = {
  crash(s, a) {
    const st = s.state, now = Date.now(), elapsed = (now - st.startedAt) / 1000;
    const tCrash = Math.log(st.crash) / CRASH.growth;
    if (a.type === 'tick') {
      if (st.crash >= CRASH.max && elapsed >= tCrash) return { settle: payoutOf(s.bet, CRASH.max), extra: { crash: st.crash, cashed: CRASH.max, auto: true } };
      if (st.crash < CRASH.max && elapsed >= tCrash) return { settle: 0, extra: { crash: st.crash } };
      return { view: { ...publicView(s), mult: crashAt(elapsed) } };
    }
    if (a.type === 'cashout') {
      const eff = Math.max(0, elapsed - CRASH.graceMs / 1000), m = crashAt(eff);
      if (st.crash >= CRASH.max && m >= CRASH.max) return { settle: payoutOf(s.bet, CRASH.max), extra: { crash: st.crash, cashed: CRASH.max, auto: true } };
      if (m >= st.crash) return { settle: 0, extra: { crash: st.crash } };
      return { settle: payoutOf(s.bet, m), extra: { crash: st.crash, cashed: m } };
    }
    return { error: 'Acción inválida.' };
  },

  mines(s, a) {
    const st = s.state;
    if (a.type === 'cashout') {
      if (!st.revealed.length) return { error: 'Revela al menos una casilla antes de retirarte.' };
      return { settle: payoutOf(s.bet, minesMult(st.m, st.revealed.length)), extra: { mines: st.mines, revealed: st.revealed } };
    }
    if (a.type !== 'reveal') return { error: 'Acción inválida.' };
    const i = Math.trunc(Number(a.index));
    if (!(i >= 0 && i < MINES.cells) || st.revealed.includes(i)) return { error: 'Casilla inválida.' };
    if (st.mines.includes(i)) return { settle: 0, extra: { mines: st.mines, revealed: st.revealed, boom: i } };
    st.revealed.push(i); saveState(s);
    const m = minesMult(st.m, st.revealed.length);
    if (m >= MINES.cap || st.revealed.length >= MINES.cells - st.m) return { settle: payoutOf(s.bet, m), extra: { mines: st.mines, revealed: st.revealed, auto: true } };
    return { view: publicView(s), safe: i };
  },

  tower(s, a) {
    const st = s.state, ms = towerMults(st.mode);
    if (a.type === 'cashout') {
      if (!st.path.length) return { error: 'Sube al menos un piso antes de retirarte.' };
      return { settle: payoutOf(s.bet, ms[st.path.length - 1]), extra: { traps: st.traps, path: st.path } };
    }
    if (a.type !== 'pick') return { error: 'Acción inválida.' };
    const floor = st.path.length, doors = TOWER.modes[st.mode][floor][0], d = Math.trunc(Number(a.door));
    if (!(d >= 0 && d < doors)) return { error: 'Puerta inválida.' };
    if (st.traps[floor].includes(d)) return { settle: 0, extra: { traps: st.traps, path: st.path, boom: { floor, door: d } } };
    st.path.push(d); saveState(s);
    if (st.path.length >= TOWER.floors) return { settle: payoutOf(s.bet, ms[TOWER.floors - 1]), extra: { traps: st.traps, path: st.path, auto: true } };
    return { view: publicView(s), safe: { floor, door: d } };
  },

  hilo(s, a) {
    const st = s.state;
    if (a.type === 'cashout') {
      if (!st.steps) return { error: 'Acierta al menos una carta antes de retirarte.' };
      return { settle: payoutOf(s.bet, Math.min(HILO.cap, floor2(RTP / st.P))), extra: { card: st.card, history: st.history } };
    }
    if (!['higher', 'lower', 'red', 'black'].includes(a.type)) return { error: 'Acción inválida.' };
    const p = a.type === 'red' || a.type === 'black' ? 0.5 : hiloProb(st.card, a.type);
    if (p <= 0) return { error: 'Esa opción es imposible con esta carta.' };
    const next = { v: rnd(1, 14), s: rnd(0, 4) };
    const win = a.type === 'higher' ? next.v > st.card.v : a.type === 'lower' ? next.v < st.card.v : a.type === 'red' ? cardRed(next) : !cardRed(next);
    const prev = st.card;
    if (!win) return { settle: 0, extra: { card: next, prev, history: st.history, guess: a.type } };
    st.history.push(prev); st.card = next; st.P *= p; st.steps++; saveState(s);
    const m = floor2(RTP / st.P);
    if (m >= HILO.cap) return { settle: payoutOf(s.bet, HILO.cap), extra: { card: next, prev, history: st.history, guess: a.type, auto: true } };
    return { view: publicView(s), prev, guess: a.type, hit: true };
  },

  snake(s, a) {
    const st = s.state;
    if (a.type !== 'finish') return { error: 'Acción inválida.' };
    const ticks = Math.trunc(Number(a.ticks)), r = Snake.replay(st.seed, a.moves, ticks);
    if (!r) return { error: 'La partida no es válida.' };
    // No se puede jugar más rápido que el reloj del juego (con un margen por si el equipo se atrasa o se adelanta un poco).
    if (ticks * Snake.TICK_MS * 0.85 > Date.now() - st.startedAt + 1500) return { settle: 0, extra: { apples: 0, cheat: true } };
    maxStat(s.user_id, 'snake_best', r.apples);
    const cashed = a.cashed === true && !r.dead && r.apples >= Snake.CASH_MIN;
    if (r.won || cashed) return { settle: payoutOf(s.bet, Snake.payoutMult(r.apples)), extra: { apples: r.apples, cashed: true, won: r.won } };
    return { settle: 0, extra: { apples: r.apples, dead: r.dead } };
  },
};

function action(uid, id, a = {}) {
  expireStale(uid);
  const s = sessionRow(uid);
  if (!s || s.id !== String(id)) return { error: 'Esa partida ya terminó.', status: 404 };
  if (a.type === 'abandon') return { ...settle(s, 0, { abandoned: true }), anomalies: [] };
  const out = ACTIONS[s.game](s, a || {});
  if (out.error) return out;
  if (out.settle !== undefined) return { ...settle(s, out.settle, out.extra), anomalies: s.bet > 0 ? anomalies(uid) : [] };
  const { view, ...rest } = out;
  return { settled: false, view, ...rest };
}

module.exports = { info, play, start, action, _t: { INSTANT, START, ACTIONS, towerMults, minesMult, crashAt, SLOTS, PLINKO, ROULETTE, CRASH, MINES, TOWER, HILO, DICE, COIN_CHANCE, floor2, payoutOf, hiloProb, KIND } };
