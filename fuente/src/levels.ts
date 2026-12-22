import { A, NB, PASS, isEye, type Color } from './rules';
export const LEVELS = [
  { random: 0.45, temp: 2.0, visits: 0 }, { random: 0.25, temp: 1.7, visits: 0 },
  { random: 0.10, temp: 1.4, visits: 0 }, { random: 0, temp: 1.1, visits: 0 },
  { random: 0, temp: 0.6, visits: 0 }, { random: 0, temp: 0.15, visits: 16 },
  { random: 0, temp: 0.1, visits: 64 }, { random: 0, temp: 0, visits: 200 },
];
export function sample(w: number[], temp: number, rnd = Math.random): number {
  let best = 0; for (let i = 1; i < w.length; i++) if (w[i] > w[best]) best = i;
  if (temp <= 0) return best;
  const max = w[best]; if (!(max > 0)) return best;
  const q = w.map(v => v > 0 ? Math.pow(v / max, 1 / temp) : 0);
  let r = rnd() * q.reduce((a, b) => a + b, 0);
  for (let i = 0; i < q.length; i++) { r -= q[i]; if (r <= 0 && q[i] > 0) return i; }
  return best;
}
/** Weak levels: pick from the raw policy, sometimes any non-silly point. */
export function pickWeak(prior: number[], legal: number[], stones: Uint8Array, me: Color, level: number): number {
  const L = LEVELS[level];
  const sensible = legal.filter(p => p !== PASS && !isEye(stones, p, me));
  if (!sensible.length || prior[A] > 0.5) return PASS;
  // Random moves stay off the first line unless they touch a stone.
  const loose = sensible.filter(p => NB[p].length === 4 || NB[p].some(q => stones[q]));
  if (loose.length && Math.random() < L.random) return loose[Math.floor(Math.random() * loose.length)];
  // Ignore the long tail so high temperatures do not produce nonsense only.
  return sensible[sample(sensible.map(p => prior[p] > 0.005 ? prior[p] : 1e-6), L.temp)];
}
