export const N = 9, A = 81, PASS = -1, KOMI = 7;
export const LETTERS = 'ABCDEFGHJ';
export type Color = 1 | 2;
export const name = (p: number) => p < 0 ? 'pasa' : LETTERS[p % N] + (N - Math.floor(p / N));
export const NB: number[][] = Array.from({ length: A }, (_, p) => {
  const x = p % N, y = Math.floor(p / N), r: number[] = [];
  if (x > 0) r.push(p - 1); if (x < 8) r.push(p + 1); if (y > 0) r.push(p - N); if (y < 8) r.push(p + N);
  return r;
});
export function group(s: Uint8Array, p: number) {
  const c = s[p], stones = [p], seen = new Set([p]), libs = new Set<number>();
  for (let i = 0; i < stones.length; i++) for (const q of NB[stones[i]]) {
    if (!s[q]) libs.add(q);
    else if (s[q] === c && !seen.has(q)) { seen.add(q); stones.push(q); }
  }
  return { stones, libs };
}
export interface State { stones: Uint8Array; turn: Color; seen: Set<string>; moves: number[]; boards: Uint8Array[]; passes: number; }
export const initial = (): State => {
  const s = new Uint8Array(A);
  return { stones: s, turn: 1, seen: new Set([s.join('')]), moves: [], boards: [s], passes: 0 };
};
/** Returns the new state and captured points, or the reason the move is illegal. */
export function play(st: State, p: number): { state: State; captured: number[] } | string {
  const stones = st.stones.slice(), captured: number[] = [], me = st.turn, op = (3 - me) as Color;
  if (p !== PASS) {
    if (stones[p]) return 'ocupado';
    stones[p] = me;
    for (const q of NB[p]) if (stones[q] === op) {
      const g = group(stones, q);
      if (!g.libs.size) for (const r of g.stones) { stones[r] = 0; captured.push(r); }
    }
    if (!group(stones, p).libs.size) return 'suicidio';
    if (st.seen.has(stones.join(''))) return 'ko';
  }
  const seen = new Set(st.seen); seen.add(stones.join(''));
  return { captured, state: { stones, turn: op, seen, moves: [...st.moves, p], boards: [...st.boards, stones], passes: p === PASS ? st.passes + 1 : 0 } };
}
export function replay(moves: number[]): State {
  let st = initial();
  for (const m of moves) { const r = play(st, m); if (typeof r === 'string') break; st = r.state; }
  return st;
}
/** A point that is surely the mover's own eye: filling it is never sensible. */
export function isEye(s: Uint8Array, p: number, c: Color) {
  if (s[p] || NB[p].some(q => s[q] !== c)) return false;
  const x = p % N, y = Math.floor(p / N);
  let bad = 0, off = 0;
  for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
    const a = x + dx, b = y + dy;
    if (a < 0 || a > 8 || b < 0 || b > 8) off = 1; else if (s[b * N + a] === 3 - c) bad++;
  }
  return bad + off < 2;
}
