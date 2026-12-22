import { A, N, NB, LETTERS, name } from './rules';
import { createVoice, spoken } from './voice';

type Mode = 'find' | 'name';
interface Point { n: number; err: number; ms: number }
const KEY = [20, 24, 40, 56, 60];
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const load = () => { try { return JSON.parse(localStorage.getItem('goc-drill') || 'null'); } catch { return null; } };
interface Data { points: Record<Mode, Point[]>; mode: Mode; chosen: number[]; secs: number; voice: boolean; dictate: boolean }
const data: Data = { points: { find: blank(), name: blank() }, mode: 'find', chosen: KEY, secs: 120, voice: false, dictate: false, ...load() };
/** Reads the point to find aloud. */
function dictate() {
  const synth = window.speechSynthesis;
  if (!synth || !running) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(spoken(name(target), !!gameWords()));
  u.lang = 'es-ES'; synth.speak(u);
}
const gameWords = () => { try { return JSON.parse(localStorage.getItem('goc-cfg') || '{}').words; } catch { return false; } };
const voice = createVoice({
  useWords: () => false,
  problem(code) { $('dHeard').textContent = `Aviso del micrófono: ${code}`; },
  canListen: () => running && data.mode === 'name',
  listening(open) { $('dMic').textContent = open ? '● Escuchando' : ''; },
  heard(text, cmd) {
    if (!running) return;
    $('dHeard').textContent = `He oído: «${text}»`;
    // Speaking takes longer than tapping, so it should not make a point look hard.
    if (cmd?.type === 'move') answer(cmd.p, 1000);
  },
  changed(on, error) { if (!on) $('dMic').textContent = ''; if (error) $('dMsg').textContent = error; },
});
function blank(): Point[] { return Array.from({ length: A }, () => ({ n: 0, err: 0, ms: 0 })); }
const save = () => { try { localStorage.setItem('goc-drill', JSON.stringify(data)); } catch {} };

let running = false, missed = false, target = -1, wrong = -1, col: number | null = null, row: number | null = null;
let start = 0, end = 0, since = 0, ok = 0, fail = 0, total = 0, timer = 0, round = 0;

/** Slow or often-missed points come up more often. */
const weight = (p: Point) => p.n ? 1 + 4 * p.err / p.n + Math.min(3, Math.max(0, p.ms - 1500) / 1500) : 2.5;
export function pick(points: Point[], allowed: number[], previous: number, rnd = Math.random) {
  const list = allowed.filter(p => p !== previous), w = list.map(p => weight(points[p]));
  let r = rnd() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < list.length; i++) { r -= w[i]; if (r < 0) return list[i]; }
  return list[0] ?? previous;
}
function board() {
  const xy = (p: number) => [30 + (p % N) * 40, 30 + Math.floor(p / N) * 40];
  let h = '';
  for (let i = 0; i < N; i++) h += `<path class="line" d="M30 ${30 + i * 40}H350M${30 + i * 40} 30V350"/>`;
  // Letters and numbers only while choosing points, never during a round.
  if (!running) for (let i = 0; i < N; i++) h += `<text x="${30 + i * 40}" y="374">${LETTERS[i]}</text><text x="8" y="${34 + i * 40}">${N - i}</text>`;
  for (const p of KEY) h += `<circle class="star" cx="${xy(p)[0]}" cy="${xy(p)[1]}" r="3"/>`;
  const dot = (p: number, cls: string) => { const [x, y] = xy(p); return `<circle class="${cls}" cx="${x}" cy="${y}" r="14"/>`; };
  if (!running) for (const p of data.chosen) h += dot(p, 'pick');
  if (running && data.mode === 'name') h += dot(target, 'hit');
  if (running && wrong >= 0) {
    const [x, y] = xy(wrong);
    h += `<path class="miss" d="M${x - 11} ${y - 11}l22 22M${x + 11} ${y - 11}l-22 22"/>`;
  }
  return `<svg viewBox="0 0 380 380" role="img" aria-label="Tablero de 9 por 9">${h}</svg>`;
}

function render() {
  const m = data.mode;
  document.querySelectorAll<HTMLElement>('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  $('dBoard').innerHTML = board();
  const count = data.chosen.length;
  const hidden = m === 'find' && data.dictate;
  $('dDictateRow').hidden = m !== 'find';
  $('dRepeat').hidden = !running || !hidden;
  $('dPrompt').textContent = !running ? `${count} ${count === 1 ? 'punto' : 'puntos'}` : m === 'find' ? (hidden ? '♪' : name(target)) : (col === null ? '?' : LETTERS[col]) + (row === null ? '' : String(row));
  $('dHint').textContent = !running ? 'Toca el tablero para elegir qué estudiar' : m === 'find' ? 'Toca el punto en el tablero' : 'Teclea la coordenada del punto marcado';
  $('dPrompt').classList.toggle('small', !running);
  $('dSetup').hidden = running;
  $('dVoiceRow').hidden = m !== 'name';
  $<HTMLButtonElement>('dStart').disabled = !running && count < 2;
  $('dPad').hidden = m !== 'name' || !running;
  $('dStart').textContent = running ? 'Terminar' : count < 2 ? 'Elige al menos 2 puntos' : 'Empezar';
  document.querySelectorAll<HTMLElement>('[data-dcol]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.dcol! === col)));
  document.querySelectorAll<HTMLElement>('[data-drow]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.drow! === row)));
  // Without a limit the clock counts up.
  const left = !data.secs ? (running ? Math.floor((Date.now() - start) / 1000) : 0) : running ? Math.max(0, Math.ceil((end - Date.now()) / 1000)) : data.secs;
  $('dScore').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} · Aciertos ${ok} · Fallos ${fail}`;
  const hard = data.points[m].map((p, i) => ({ i, p, w: weight(p) })).filter(x => data.chosen.includes(x.i) && x.p.n && x.w > 1.2).sort((a, b) => b.w - a.w).slice(0, 5);
  $('dHard').textContent = hard.length ? `Te cuestan más: ${hard.map(x => name(x.i)).join(', ')}` : '';
}

function next() {
  target = pick(data.points[data.mode], data.chosen, target); wrong = -1; col = row = null; missed = false;
  since = Date.now(); render();
  if (data.mode === 'find' && data.dictate) dictate();
}

/** A wrong answer is marked and the same point stays until it is solved. */
function answer(p: number, allowance = 0) {
  if (!running) return;
  const right = p === target;
  // Only the first attempt at each point counts for the statistics.
  if (!missed) {
    const s = data.points[data.mode][target], ms = Math.max(0, Math.min(15000, Date.now() - since - allowance));
    // Recent answers count more, so a point stops being "hard" once it is learnt.
    if (s.n >= 6) { s.err *= 5 / s.n; s.n = 5; }
    s.ms = s.n ? s.ms + (ms - s.ms) / (s.n + 1) : ms; s.n++;
    if (right) { ok++; total += ms; } else { fail++; s.err++; missed = true; }
    save();
  }
  if (right) { $('dMsg').textContent = ''; $('dMsg').classList.remove('bad'); next(); return; }
  wrong = data.mode === 'find' ? p : -1; col = row = null;
  $('dMsg').textContent = `✕ ${data.mode === 'find' ? 'Has tocado' : 'No es'} ${name(p)}. Prueba otra vez`;
  $('dMsg').classList.add('bad');
  render();
}

export function stopDrill() {
  if (!running) return;
  running = false; round++; clearInterval(timer);
  if (voice.on) voice.stop();
  window.speechSynthesis?.cancel(); $('dMsg').classList.remove('bad');
  $('dHeard').textContent = '';
  $('dMsg').textContent = ok || fail ? `${ok} aciertos, ${fail} fallos` + (ok ? `, ${(total / ok / 1000).toFixed(1).replace('.', ',')} s por acierto` : '') : '';
  save(); render();
}

export function setupDrills() {
  $('dCols').innerHTML = [...LETTERS].map((l, i) => `<button data-dcol="${i}">${l}</button>`).join('');
  $('dRows').innerHTML = Array.from({ length: N }, (_, i) => `<button data-drow="${i + 1}">${i + 1}</button>`).join('');
  const typed = () => { if (col !== null && row !== null) answer((N - row) * N + col); else render(); };
  $('dCols').onclick = e => { const v = (e.target as HTMLElement).dataset.dcol; if (v) { col = +v; typed(); } };
  $('dRows').onclick = e => { const v = (e.target as HTMLElement).dataset.drow; if (v) { row = +v; typed(); } };
  $('dModes').onclick = e => { const v = (e.target as HTMLElement).dataset.mode as Mode; if (v) { stopDrill(); data.mode = v; ok = fail = 0; $('dMsg').textContent = ''; save(); render(); } };
  $('dStart').onclick = () => {
    if (running) return stopDrill();
    if (data.chosen.length < 2) return;
    running = true; round++; ok = fail = total = 0; target = -1; start = Date.now(); end = start + data.secs * 1000; $('dMsg').textContent = '';
    timer = window.setInterval(() => { if (data.secs && Date.now() >= end) stopDrill(); else render(); }, 500);
    $('dHeard').textContent = '';
    next();
    // Started from this click so that the browser can ask for the microphone.
    if (data.voice && data.mode === 'name') voice.start();
  };
  const say = $<HTMLInputElement>('dDictate'); say.checked = data.dictate;
  say.onchange = () => { data.dictate = say.checked; save(); };
  $('dRepeat').onclick = dictate;
  const useVoice = $<HTMLInputElement>('dVoice'); useVoice.checked = data.voice;
  useVoice.onchange = () => { data.voice = useVoice.checked; save(); };
  $('dBoard').onclick = e => {
    if (running && data.mode !== 'find') return;
    const b = $('dBoard').querySelector('svg')!.getBoundingClientRect(), k = 380 / b.width;
    const x = Math.round(((e.clientX - b.left) * k - 30) / 40), y = Math.round(((e.clientY - b.top) * k - 30) / 40);
    if (x < 0 || x >= N || y < 0 || y >= N) return;
    const p = y * N + x;
    if (running) return answer(p);
    const had = data.chosen.includes(p);
    choose(had ? data.chosen.filter(q => q !== p) : [...data.chosen, p], `${name(p)} ${had ? 'quitado' : 'añadido'}`);
  };
  const choose = (points: number[], note = '') => { data.chosen = points; ok = fail = 0; $('dMsg').textContent = note; save(); render(); };
  $('dKey').onclick = () => choose([...KEY]);
  $('dGrow').onclick = () => choose([...new Set([...data.chosen, ...data.chosen.flatMap(p => NB[p])])]);
  $('dAll').onclick = () => choose(Array.from({ length: A }, (_, i) => i));
  $('dNone').onclick = () => choose([]);
  const time = $<HTMLSelectElement>('dTime'); time.value = String(data.secs);
  time.onchange = () => { data.secs = +time.value; ok = fail = 0; $('dMsg').textContent = ''; save(); render(); };
  render();
}
