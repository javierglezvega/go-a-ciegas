// Network code from web-katrain (MIT, (c) 2026 Web KatRain Contributors). Network: KataGo g170 b6c96 (CC0).
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-webgl';
import '@tensorflow/tfjs-backend-cpu';
import { parseKataGoModelV8 } from 'wk/engine/katago/loadModelV8';
import { KataGoModelV8Tf } from 'wk/engine/katago/modelV8';
import { fillInputsV7FastForPosition } from 'wk/engine/katago/positionInputsV7';
import { setBoardSize } from 'wk/engine/katago/fastBoard';
import { gunzipBytes, isGzip } from 'wk/engine/katago/gunzip';
import { A, N, PASS, KOMI, NB, play, replay, isEye, type State } from './rules';
import { LEVELS, pickWeak, sample } from './levels';

setBoardSize(N);
let net: KataGoModelV8Tf;

const toBoard = (s: Uint8Array) => Array.from({ length: N }, (_, y) =>
  Array.from({ length: N }, (_, x) => s[y * N + x] === 1 ? 'black' : s[y * N + x] === 2 ? 'white' : null));
const colorName = (c: number) => (c === 1 ? 'black' : 'white') as 'black' | 'white';

async function evaluate(st: State, withOwnership = false) {
  const sp = new Float32Array(A * 22), gl = new Float32Array(19), n = st.boards.length;
  fillInputsV7FastForPosition({
    board: toBoard(st.stones) as any,
    previousBoard: n > 1 ? toBoard(st.boards[n - 2]) as any : undefined,
    previousPreviousBoard: n > 2 ? toBoard(st.boards[n - 3]) as any : undefined,
    currentPlayer: colorName(st.turn),
    moveHistory: st.moves.map((m, i) => ({ x: m < 0 ? -1 : m % N, y: m < 0 ? -1 : Math.floor(m / N), player: colorName(i % 2 ? 2 : 1) })),
    komi: KOMI, rules: 'chinese', conservativePassAndIsRoot: true, outSpatial: sp, outGlobal: gl,
  });
  const s = tf.tensor4d(sp, [1, N, N, 22]), g = tf.tensor2d(gl, [1, 19]);
  const out: any = withOwnership ? net.forward(s, g) : net.forwardPolicyValue(s, g);
  const [pol, pass, val, own] = await Promise.all([out.policy.data(), out.policyPass.data(), out.value.data(), withOwnership ? out.ownership.data() : null]);
  tf.dispose([s, g, ...Object.values(out) as tf.Tensor[]]);

  const legal: number[] = [];
  for (let p = 0; p < A; p++) if (!st.stones[p] && typeof play(st, p) !== 'string') legal.push(p);
  legal.push(PASS);
  const ch = net.policyOutChannels;
  const logit = (p: number) => p === PASS ? pass[0] : pol[p * ch];
  const max = Math.max(...legal.map(logit));
  const prior: number[] = new Array(A + 1).fill(0);
  let sum = 0;
  for (const p of legal) { const v = Math.exp(logit(p) - max); prior[p === PASS ? A : p] = v; sum += v; }
  for (let i = 0; i <= A; i++) prior[i] /= sum;
  const m = Math.max(val[0], val[1]), w = Math.exp(val[0] - m), l = Math.exp(val[1] - m);
  // Value in [-1, 1] for the player to move; ownership made positive for black.
  return { prior, legal, value: (w - l) / (w + l), own: own ? Array.from(own as Float32Array, v => Math.tanh(v) * (st.turn === 1 ? 1 : -1)) : null };
}

interface Node { st: State; P: number; n: number; w: number; kids?: { move: number; node: Node | null; P: number }[]; }

async function expand(node: Node): Promise<number> {
  if (node.st.passes >= 2) { node.kids = []; return finalValue(node.st); }
  const e = await evaluate(node.st);
  node.kids = e.legal
    .filter(p => p === PASS || !isEye(node.st.stones, p, node.st.turn))
    .map(p => ({ move: p, node: null, P: e.prior[p === PASS ? A : p] }));
  return e.value;
}
/** Plain area count, used only after two passes inside the search. */
function finalValue(st: State) {
  const s = st.stones, seen = new Set<number>();
  let diff = -KOMI;
  for (let p = 0; p < A; p++) {
    if (s[p]) { diff += s[p] === 1 ? 1 : -1; continue; }
    if (seen.has(p)) continue;
    const region = [p], touch = new Set<number>(); seen.add(p);
    for (let i = 0; i < region.length; i++) for (const q of NB[region[i]]) {
      if (s[q]) touch.add(s[q]); else if (!seen.has(q)) { seen.add(q); region.push(q); }
    }
    if (touch.size === 1) diff += touch.has(1) ? region.length : -region.length;
  }
  return Math.sign(diff) * (st.turn === 1 ? 1 : -1);
}

async function search(st: State, visits: number) {
  const root: Node = { st, P: 1, n: 1, w: 0 };
  root.w = await expand(root);
  const t0 = performance.now();
  for (let v = 0; v < visits && performance.now() - t0 < 8000; v++) {
    const path = [root];
    let node = root, value: number | null = null;
    while (node.kids && node.kids.length) {
      const sq = Math.sqrt(node.n);
      let best = node.kids[0], score = -Infinity;
      for (const k of node.kids) {
        const q = k.node ? -k.node.w / k.node.n : node.w / node.n - 0.2;
        const u = q + 1.4 * k.P * sq / (1 + (k.node?.n ?? 0));
        if (u > score) { score = u; best = k; }
      }
      if (!best.node) {
        const r = play(node.st, best.move) as { state: State };
        best.node = { st: r.state, P: best.P, n: 0, w: 0 };
      }
      node = best.node; path.push(node);
    }
    if (node.kids) value = finalValue(node.st); else value = await expand(node);
    for (let i = path.length - 1; i >= 0; i--) { path[i].n++; path[i].w += value!; value = -value!; }
  }
  return root;
}

async function genmove(st: State, level: number): Promise<number> {
  const L = LEVELS[level], e = await evaluate(st, true);
  const me = st.turn;
  // After the player passes, pass back when the game is decided and we are ahead.
  if (st.passes === 1) {
    const settled = e.own!.filter(o => Math.abs(o) > 0.7).length >= 70;
    if (settled) return PASS;
  }
  if (!L.visits) return pickWeak(e.prior, e.legal, st.stones, me, level);
  const root = await search(st, L.visits);
  const kids = root.kids!;
  return kids[sample(kids.map(k => k.node?.n ?? 0), L.temp)].move;
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, type, moves, level, model } = ev.data;
  try {
    let result: any;
    if (type === 'init') {
      let ok = false;
      try { ok = await tf.setBackend('webgl'); await tf.ready(); } catch { ok = false; }
      if (!ok) { await tf.setBackend('cpu'); await tf.ready(); }
      let bytes = Uint8Array.from(atob(model), c => c.charCodeAt(0));
      if (isGzip(bytes)) bytes = await gunzipBytes(bytes) as any;
      net = new KataGoModelV8Tf(parseKataGoModelV8(bytes));
      await evaluate(replay([]));
      result = tf.getBackend();
    } else if (type === 'genmove') result = await genmove(replay(moves), level);
    else if (type === 'score') result = (await evaluate(replay(moves), true)).own;
    (self as any).postMessage({ id, result });
  } catch (e: any) {
    (self as any).postMessage({ id, error: String(e?.message ?? e) });
  }
};
