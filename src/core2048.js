// Simulación determinista del 2048 de TMD (la usan la app para jugar y el servidor para comprobar la partida).
// Importante: este archivo es idéntico en bot-api/src/ y en desktop/renderer/. Si lo cambias, cópialo a los dos sitios.
(function (root) {
  'use strict';
  const N = 4, MAX_MOVES = 6000;

  function rng(seed) { // mulberry32
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function spawn(st) {
    const empty = []; for (let i = 0; i < N * N; i++) if (!st.grid[i]) empty.push(i);
    if (!empty.length) return;
    st.grid[empty[Math.floor(st.rand() * empty.length)]] = st.rand() < 0.9 ? 2 : 4;
  }
  function create(seed) { const st = { grid: Array(N * N).fill(0), score: 0, rand: rng(seed), moves: 0 }; spawn(st); spawn(st); return st; }

  /** Desliza el tablero. dir: 0 arriba, 1 derecha, 2 abajo, 3 izquierda. Devuelve true si algo cambió (solo entonces sale una ficha nueva). */
  function move(st, dir) {
    if (!(dir >= 0 && dir <= 3)) return false;
    const before = st.grid.join(','); let gained = 0;
    for (let k = 0; k < N; k++) {
      const idx = []; // posiciones de la línea, en el orden en que las fichas se desplazan
      for (let j = 0; j < N; j++) idx.push(dir === 0 ? j * N + k : dir === 2 ? (N - 1 - j) * N + k : dir === 3 ? k * N + j : k * N + (N - 1 - j));
      const vals = idx.map(i => st.grid[i]).filter(Boolean), out = [];
      for (let i = 0; i < vals.length; i++) {
        if (vals[i] === vals[i + 1]) { out.push(vals[i] * 2); gained += vals[i] * 2; i++; } else out.push(vals[i]);
      }
      idx.forEach((pos, j) => { st.grid[pos] = out[j] || 0; });
    }
    if (st.grid.join(',') === before) return false;
    st.score += gained; st.moves++; spawn(st);
    return true;
  }
  function canMove(st) {
    if (st.grid.includes(0)) return true;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const v = st.grid[y * N + x]; if ((x < N - 1 && v === st.grid[y * N + x + 1]) || (y < N - 1 && v === st.grid[(y + 1) * N + x])) return true; }
    return false;
  }
  const maxTile = st => Math.max(...st.grid);

  /** Repite la partida con las teclas enviadas. Los movimientos que no cambian el tablero se ignoran, igual que en la app. */
  function replay(seed, moves) {
    if (!Array.isArray(moves) || moves.length > MAX_MOVES) return null;
    const st = create(seed);
    for (const d of moves) { if (!Number.isInteger(d) || d < 0 || d > 3) return null; move(st, d); }
    return { score: st.score, max: maxTile(st), over: !canMove(st), moves: st.moves };
  }

  const api = { N, MAX_MOVES, create, move, canMove, maxTile, replay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core2048 = api;
})(typeof window !== 'undefined' ? window : globalThis);
