// Simulación determinista del Snake de TMD.
// La usan el servidor (para comprobar que una partida fue real) y la app (para jugarla): mismo código, mismo resultado.
// Importante: este archivo es idéntico en bot-api/src/ y en desktop/renderer/. Si lo cambias, cópialo a los dos sitios.
(function (root) {
  'use strict';
  const SIZE = 18, TICK_MS = 120, START_LEN = 3, WIN_APPLES = 20, CASH_MIN = 5, MAX_TICKS = 5000, MAX_MULT = 4;
  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // 0 arriba, 1 derecha, 2 abajo, 3 izquierda

  // Generador pseudoaleatorio con semilla (mulberry32): la manzana siempre aparece donde toca, en el cliente y en el servidor.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function placeApple(st) {
    const taken = new Set(st.snake.map(c => c[1] * SIZE + c[0])), free = [];
    for (let i = 0; i < SIZE * SIZE; i++) if (!taken.has(i)) free.push(i);
    if (!free.length) return null;
    const i = free[Math.floor(st.rand() * free.length)];
    return [i % SIZE, Math.floor(i / SIZE)];
  }

  function create(seed) {
    const mid = Math.floor(SIZE / 2), snake = [];
    for (let i = 0; i < START_LEN; i++) snake.push([mid - i, mid]); // la cabeza va primero
    const st = { size: SIZE, snake, dir: 1, apples: 0, dead: false, won: false, tick: 0, apple: null, rand: rng(seed) };
    st.apple = placeApple(st);
    return st;
  }

  /** Avanza un tick. `dir` es la dirección pedida antes de este tick (o undefined). Dar la vuelta de golpe se ignora. */
  function step(st, dir) {
    if (st.dead || st.won) return st;
    if (Number.isInteger(dir) && dir >= 0 && dir <= 3 && dir !== (st.dir + 2) % 4) st.dir = dir;
    const head = st.snake[0], d = DIRS[st.dir], nx = head[0] + d[0], ny = head[1] + d[1];
    st.tick++;
    if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) { st.dead = true; return st; }
    const eating = !!st.apple && st.apple[0] === nx && st.apple[1] === ny;
    const body = eating ? st.snake : st.snake.slice(0, -1); // la cola se mueve, así que esa casilla queda libre
    if (body.some(c => c[0] === nx && c[1] === ny)) { st.dead = true; return st; }
    st.snake.unshift([nx, ny]);
    if (eating) {
      st.apples++;
      if (st.apples >= WIN_APPLES) { st.won = true; st.apple = null; }
      else st.apple = placeApple(st);
    } else st.snake.pop();
    return st;
  }

  /** Repite una partida entera a partir de la semilla y las teclas. Devuelve null si el registro no es válido. */
  function replay(seed, moves, ticks) {
    if (!Array.isArray(moves) || moves.length > 4000 || !Number.isInteger(ticks) || ticks < 1 || ticks > MAX_TICKS) return null;
    const at = new Map();
    let prev = 0;
    for (const m of moves) {
      if (!Array.isArray(m) || m.length !== 2 || !Number.isInteger(m[0]) || !Number.isInteger(m[1])) return null;
      if (m[0] <= prev || m[1] < 0 || m[1] > 3) return null;
      prev = m[0];
      if (m[0] <= ticks) at.set(m[0], m[1]); // una tecla pulsada después del último tick simplemente no cuenta
    }
    const st = create(seed);
    for (let t = 1; t <= ticks && !st.dead && !st.won; t++) step(st, at.get(t));
    return { apples: st.apples, dead: st.dead, won: st.won, tick: st.tick };
  }

  /** Multiplicador al cobrar con `a` manzanas: 0 si no llegas al mínimo; de 1.19x (5 manzanas) a 4x (20 manzanas). */
  const payoutMult = a => (a < CASH_MIN ? 0 : Math.min(MAX_MULT, Math.round((1 + (a - (CASH_MIN - 1)) * 0.1875) * 10000) / 10000));

  const api = { SIZE, TICK_MS, WIN_APPLES, CASH_MIN, MAX_TICKS, MAX_MULT, DIRS, create, step, replay, payoutMult };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SnakeCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
