// Juegos sin apuesta de TMD: Palabra del día, 2048, Memoria, Secuencia y Trivia.
// Jugarlos es gratis y da un poco de XP (con tope diario) y un lugar en los récords. Todo se decide o se comprueba en el servidor.
const crypto = require('crypto');
const db = require('./db');
const cfg = require('./config');
const xp = require('./xp');
const U = require('./util');
const C2048 = require('./core2048');
const WORDS = require('./words');
const BANK = require('./triviabank');

const A = cfg.arcade, rnd = (a, b) => crypto.randomInt(a, b);
const GAMES = ['wordle', '2048', 'memory', 'simon', 'trivia'];

// ---------------------------------------------------------------- XP con tope diario y récords
const usedToday = uid => db.prepare('SELECT xp FROM arcade_daily WHERE user_id = ? AND day = ?').get(uid, U.localDay())?.xp || 0;
/** Entrega XP respetando el tope diario compartido por todos los juegos sin apuesta. Devuelve lo que realmente se dio. */
function award(uid, amount) {
  const give = Math.max(0, Math.min(Math.floor(amount), A.dailyXpCap - usedToday(uid)));
  if (give > 0) {
    db.prepare('INSERT INTO arcade_daily(user_id, day, xp) VALUES(?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET xp = xp + excluded.xp').run(uid, U.localDay(), give);
    xp.bump(uid, give);
  }
  return give;
}
const statOf = (uid, key) => db.prepare('SELECT value FROM game_stats WHERE user_id = ? AND key = ?').get(uid, key)?.value || 0;
const setStat = (uid, key, v) => db.prepare('INSERT INTO game_stats(user_id, key, value) VALUES(?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value').run(uid, key, v);
const maxStat = (uid, key, v) => { if (v > statOf(uid, key)) setStat(uid, key, v); };
const minStat = (uid, key, v) => { const cur = statOf(uid, key); if (!cur || v < cur) setStat(uid, key, v); };
function top(key, asc = false) {
  return db.prepare(`SELECT u.id, COALESCE(u.display_name, u.username) AS name, u.avatar, s.value FROM game_stats s JOIN users u ON u.id = s.user_id
    WHERE s.key = ? AND s.value > 0 AND u.in_guild = 1 ORDER BY s.value ${asc ? 'ASC' : 'DESC'}, u.id LIMIT 5`).all(key);
}
const dayNumber = () => { const [y, m, d] = U.localDay().split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 864e5); };

// ---------------------------------------------------------------- partidas (memoria, secuencia, 2048, trivia)
const sessionOf = (uid, game) => {
  const r = db.prepare("SELECT * FROM arcade_sessions WHERE user_id = ? AND game = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(uid, game);
  if (!r) return null;
  if (Date.now() - r.updated_at > A.sessionIdleMs) { db.prepare("UPDATE arcade_sessions SET status = 'expired' WHERE id = ?").run(r.id); return null; }
  return { ...r, state: JSON.parse(r.state) };
};
const saveSession = s => db.prepare('UPDATE arcade_sessions SET state = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(s.state), Date.now(), s.id);
const closeSession = s => db.prepare("UPDATE arcade_sessions SET status = 'done', updated_at = ? WHERE id = ?").run(Date.now(), s.id);
function openSession(uid, game, state) {
  db.prepare("UPDATE arcade_sessions SET status = 'replaced' WHERE user_id = ? AND game = ? AND status = 'active'").run(uid, game);
  const id = crypto.randomBytes(9).toString('hex'), now = Date.now();
  db.prepare('INSERT INTO arcade_sessions(id, user_id, game, state, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(id, uid, game, JSON.stringify(state), 'active', now, now);
  return { id, user_id: uid, game, state };
}
const finishInfo = uid => ({ xp: db.prepare('SELECT xp FROM users WHERE id = ?').get(uid)?.xp ?? 0, capUsed: usedToday(uid), cap: A.dailyXpCap });

// ---------------------------------------------------------------- Palabra del día
const WORD_ORDER = WORDS.slice().sort((a, b) => crypto.createHash('sha1').update(cfg.jwtSecret + a).digest('hex').localeCompare(crypto.createHash('sha1').update(cfg.jwtSecret + b).digest('hex')));
const wordOfDay = () => WORD_ORDER[dayNumber() % WORD_ORDER.length];
const normWord = s => String(s || '').toLowerCase().replace(/ñ/g, '\u0001').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0001/g, 'ñ').trim();
const WORDLE_XP = [0, 60, 50, 40, 30, 22, 15], WORDLE_TRIES = 6;

function evaluate(guess, answer) { // g = letra bien puesta, y = está en otro lugar, x = no está
  const res = Array(5).fill('x'), left = {};
  for (let i = 0; i < 5; i++) { if (guess[i] === answer[i]) res[i] = 'g'; else left[answer[i]] = (left[answer[i]] || 0) + 1; }
  for (let i = 0; i < 5; i++) if (res[i] === 'x' && left[guess[i]] > 0) { res[i] = 'y'; left[guess[i]]--; }
  return res.join('');
}
function wordleState(uid) {
  const row = db.prepare('SELECT guesses, status FROM wordle WHERE user_id = ? AND day = ?').get(uid, U.localDay());
  const guesses = row ? JSON.parse(row.guesses) : [], status = row?.status || 'playing';
  return { guesses, status, tries: guesses.length, max: WORDLE_TRIES, answer: status === 'lost' ? wordOfDay() : null, streak: statOf(uid, 'wordle_streak'), bestStreak: statOf(uid, 'wordle_best_streak'), wins: statOf(uid, 'wordle_wins') };
}
function wordleGuess(uid, word) {
  const w = normWord(word);
  if (!/^[a-zñ]{5}$/.test(w)) return { error: 'Escribe una palabra de 5 letras.' };
  const st = wordleState(uid);
  if (st.status !== 'playing') return { error: 'Ya terminaste la palabra de hoy. ¡Vuelve mañana!' };
  if (st.guesses.some(g => g.word === w)) return { error: 'Ya probaste esa palabra.' };
  const answer = wordOfDay(), res = evaluate(w, answer), guesses = [...st.guesses, { word: w, res }];
  const won = w === answer, lost = !won && guesses.length >= WORDLE_TRIES, status = won ? 'won' : lost ? 'lost' : 'playing';
  db.prepare('INSERT INTO wordle(user_id, day, guesses, status) VALUES(?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET guesses = excluded.guesses, status = excluded.status').run(uid, U.localDay(), JSON.stringify(guesses), status);
  let reward = 0;
  if (status !== 'playing') {
    const today = dayNumber(), last = statOf(uid, 'wordle_last_day');
    if (won) {
      const streak = last === today - 1 ? statOf(uid, 'wordle_streak') + 1 : 1;
      setStat(uid, 'wordle_streak', streak); maxStat(uid, 'wordle_best_streak', streak); setStat(uid, 'wordle_wins', statOf(uid, 'wordle_wins') + 1);
      reward = award(uid, WORDLE_XP[guesses.length] + Math.min(streak - 1, 5) * 3); // +3 XP por cada día seguido (hasta +15)
    } else setStat(uid, 'wordle_streak', 0);
    setStat(uid, 'wordle_last_day', today);
  }
  return { ...wordleState(uid), reward, ...finishInfo(uid) };
}

// ---------------------------------------------------------------- 2048
const T2048_XP = [[4096, 100], [2048, 80], [1024, 45], [512, 25], [256, 12], [128, 5]];
function finish2048(uid, sess, moves) {
  const r = C2048.replay(sess.state.seed, moves);
  if (!r) return { error: 'La partida no es válida.' };
  if (moves.length * 60 > Date.now() - sess.state.startedAt + 2000) return { error: 'La partida no es válida (demasiado rápida).' };
  closeSession(sess);
  maxStat(uid, 'best_2048', r.score);
  const tier = T2048_XP.find(([t]) => r.max >= t), reward = tier ? award(uid, tier[1]) : 0;
  return { done: true, score: r.score, max: r.max, over: r.over, reward, best: statOf(uid, 'best_2048'), ...finishInfo(uid) };
}

// ---------------------------------------------------------------- Memoria
const MEMORY = { easy: { pairs: 6, xp: 8, cols: 4 }, medium: { pairs: 8, xp: 16, cols: 4 }, hard: { pairs: 12, xp: 30, cols: 6 } };
function startMemory(uid, p) {
  const cfgM = MEMORY[p.difficulty];
  if (!cfgM) return { error: 'Elige una dificultad.' };
  const cards = []; for (let i = 0; i < cfgM.pairs; i++) cards.push(i, i);
  for (let i = cards.length - 1; i > 0; i--) { const j = rnd(0, i + 1); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  const s = openSession(uid, 'memory', { difficulty: p.difficulty, layout: cards, matched: [], first: null, moves: 0, startedAt: Date.now(), lastFlipAt: 0 });
  return { id: s.id, difficulty: p.difficulty, cards: cards.length, cols: cfgM.cols, pairs: cfgM.pairs, best: statOf(uid, `best_memory_${p.difficulty}`) };
}
function actMemory(uid, s, a) {
  if (a.type !== 'flip') return { error: 'Acción inválida.' };
  const st = s.state, i = Math.trunc(Number(a.i)), now = Date.now();
  if (!(i >= 0 && i < st.layout.length) || st.matched.includes(i) || i === st.first) return { error: 'Esa carta no se puede voltear.' };
  if (now - st.lastFlipAt < 220) return { error: 'Voltea las cartas un poco más despacio.' };
  st.lastFlipAt = now;
  const symbol = st.layout[i];
  if (st.first === null) { st.first = i; saveSession(s); return { symbol }; }
  const a1 = st.first, match = st.layout[a1] === symbol; st.moves++; st.first = null;
  if (!match) { saveSession(s); return { symbol, match: false, a: a1, b: i }; }
  st.matched.push(a1, i);
  if (st.matched.length < st.layout.length) { saveSession(s); return { symbol, match: true, a: a1, b: i }; }
  closeSession(s);
  const cfgM = MEMORY[st.difficulty], time = now - st.startedAt, efficient = st.moves <= Math.ceil(cfgM.pairs * 1.5);
  minStat(uid, `best_memory_${st.difficulty}`, time);
  const reward = award(uid, Math.round(cfgM.xp * (efficient ? 1.5 : 1)));
  return { symbol, match: true, a: a1, b: i, done: true, time, moves: st.moves, efficient, reward, best: statOf(uid, `best_memory_${st.difficulty}`), ...finishInfo(uid) };
}

// ---------------------------------------------------------------- Secuencia (Simon)
const SIMON_MAX = 50, SIMON_STEP_MS = 480; // tiempo mínimo por color (ver la secuencia + repetirla)
function actSimon(uid, s, a) {
  if (a.type !== 'input') return { error: 'Acción inválida.' };
  const st = s.state, seq = st.seq, colors = Array.isArray(a.colors) ? a.colors.map(Number) : [];
  if (Date.now() - st.sentAt < seq.length * SIMON_STEP_MS * 0.6) return { error: 'Espera a que termine la secuencia.' };
  const ok = colors.length === seq.length && colors.every((c, i) => c === seq[i]);
  if (ok && seq.length < SIMON_MAX) { seq.push(rnd(0, 4)); st.sentAt = Date.now(); saveSession(s); return { ok: true, level: seq.length, seq }; }
  closeSession(s);
  const rounds = ok ? seq.length : seq.length - 1;
  maxStat(uid, 'best_simon', rounds);
  return { done: true, ok: false, rounds, reward: award(uid, Math.min(rounds * 2, 40)), best: statOf(uid, 'best_simon'), seq, ...finishInfo(uid) };
}

// ---------------------------------------------------------------- Trivia
const TRIVIA = { total: 10, timeMs: 15000, graceMs: 1500 };
function triviaPool() {
  const custom = db.prepare('SELECT id, q, opts, correct FROM trivia_questions').all().map(r => { const o = JSON.parse(r.opts); return { key: 'c' + r.id, q: r.q, o, c: r.correct }; });
  return BANK.map((b, i) => ({ key: 'b' + i, q: b[0], o: b[1], c: b[2] })).concat(custom);
}
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(0, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function triviaAsk(st) {
  const q = st.qs[st.idx], order = shuffled([0, 1, 2, 3]);
  st.cur = { order, askedAt: Date.now() };
  return { n: st.idx + 1, total: st.qs.length, q: q.q, options: order.map(i => q.o[i]), timeMs: TRIVIA.timeMs, correctSoFar: st.correct };
}
function startTrivia(uid) {
  const pool = shuffled(triviaPool()).slice(0, TRIVIA.total);
  const st = { qs: pool, idx: 0, correct: 0, startedAt: Date.now() };
  const s = openSession(uid, 'trivia', st), q = triviaAsk(st); saveSession(s);
  return { id: s.id, question: q };
}
function actTrivia(uid, s, a) {
  if (a.type !== 'answer') return { error: 'Acción inválida.' };
  const st = s.state, q = st.qs[st.idx], pick = Math.trunc(Number(a.i)), late = Date.now() > st.cur.askedAt + TRIVIA.timeMs + TRIVIA.graceMs;
  const correctShown = st.cur.order.indexOf(q.c), ok = !late && pick === correctShown;
  if (ok) st.correct++;
  st.idx++;
  if (st.idx >= st.qs.length) {
    closeSession(s); maxStat(uid, 'best_trivia', st.correct);
    const reward = award(uid, st.correct * 3 + (st.correct === st.qs.length ? 10 : 0));
    return { ok, answer: correctShown, done: true, correct: st.correct, total: st.qs.length, reward, best: statOf(uid, 'best_trivia'), ...finishInfo(uid) };
  }
  const next = triviaAsk(st); saveSession(s);
  return { ok, answer: correctShown, late, next };
}

// ---------------------------------------------------------------- entrada desde el servidor HTTP
function info(uid) {
  return {
    cap: { used: usedToday(uid), max: A.dailyXpCap },
    wordle: wordleState(uid), best: { '2048': statOf(uid, 'best_2048'), simon: statOf(uid, 'best_simon'), trivia: statOf(uid, 'best_trivia'),
      memory: { easy: statOf(uid, 'best_memory_easy'), medium: statOf(uid, 'best_memory_medium'), hard: statOf(uid, 'best_memory_hard') } },
    top: { wordle: top('wordle_best_streak'), '2048': top('best_2048'), simon: top('best_simon'), trivia: top('best_trivia'), memory: top('best_memory_medium', true) },
    rules: { memory: MEMORY, trivia: TRIVIA, wordle: { xp: WORDLE_XP, tries: WORDLE_TRIES }, tiles: T2048_XP, bank: triviaPool().length },
  };
}

function start(uid, game, params = {}) {
  if (!GAMES.includes(game)) return { error: 'Juego inválido.' };
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND in_guild = 1').get(uid)) return { error: 'Usuario no encontrado.', status: 404 };
  switch (game) {
    case 'wordle': return { state: wordleState(uid), cap: info(uid).cap };
    case '2048': { const seed = rnd(1, 2 ** 31), s = openSession(uid, '2048', { seed, startedAt: Date.now() }); return { id: s.id, seed, best: statOf(uid, 'best_2048') }; }
    case 'memory': return startMemory(uid, params);
    case 'simon': { const seq = [rnd(0, 4)], s = openSession(uid, 'simon', { seq, sentAt: Date.now() }); return { id: s.id, level: 1, seq, best: statOf(uid, 'best_simon') }; }
    case 'trivia': return startTrivia(uid);
  }
}

function action(uid, game, a = {}) {
  if (!GAMES.includes(game)) return { error: 'Juego inválido.' };
  if (game === 'wordle') return a.type === 'guess' ? wordleGuess(uid, a.word) : { error: 'Acción inválida.' };
  const s = sessionOf(uid, game);
  if (!s || s.id !== String(a.id)) return { error: 'Esa partida ya terminó. Empieza una nueva.', status: 404 };
  if (a.type === 'abandon') { closeSession(s); return { ok: true }; }
  switch (game) {
    case '2048': return a.type === 'finish' ? finish2048(uid, s, a.moves) : { error: 'Acción inválida.' };
    case 'memory': return actMemory(uid, s, a);
    case 'simon': return actSimon(uid, s, a);
    case 'trivia': return actTrivia(uid, s, a);
  }
}

// ---------------------------------------------------------------- preguntas de la comunidad (las agrega el staff)
function triviaAdd(authorId, d) {
  const q = String(d.q || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const opts = (Array.isArray(d.options) ? d.options : []).map(o => String(o || '').replace(/\s+/g, ' ').trim().slice(0, 80));
  const correct = Math.trunc(Number(d.correct));
  if (q.length < 8) return { error: 'Escribe la pregunta completa (mínimo 8 caracteres).' };
  if (opts.length !== 4 || opts.some(o => !o)) return { error: 'Llena las 4 opciones.' };
  if (new Set(opts.map(o => o.toLowerCase())).size !== 4) return { error: 'Las opciones no pueden repetirse.' };
  if (!(correct >= 0 && correct <= 3)) return { error: 'Marca cuál opción es la correcta.' };
  const id = db.prepare('INSERT INTO trivia_questions(q, opts, correct, author_id, created_at) VALUES(?, ?, ?, ?, ?)').run(q, JSON.stringify(opts), correct, authorId, Date.now()).lastInsertRowid;
  return { ok: true, id };
}
const triviaList = () => db.prepare('SELECT id, q, opts, correct, created_at AS ts FROM trivia_questions ORDER BY id DESC LIMIT 100').all().map(r => ({ ...r, opts: JSON.parse(r.opts) }));
const triviaDelete = id => db.prepare('DELETE FROM trivia_questions WHERE id = ?').run(id).changes > 0;

module.exports = { info, start, action, triviaAdd, triviaList, triviaDelete, _t: { evaluate, normWord, wordOfDay, award, usedToday, WORD_ORDER, MEMORY, WORDLE_XP, T2048_XP, TRIVIA, triviaPool, dayNumber } };
