import { A, N, PASS, KOMI, LETTERS, name, play, replay, initial, group, type State } from './rules';
import { LEVELS } from './levels';
import { setupDrills, stopDrill } from './drills';
import { createVoice, type Command } from './voice';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const load = (k: string) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

const cfg = { view: 'full', lastN: 1, input: 'tap', level: 2, human: 1, auto: true, labels: true, confirm: true, words: false, ...load('goc-cfg') };
let st: State = initial();
let over: string | null = null;
let stats = { peeks: 0, queries: 0, errors: 0 };
let busy = false, ready = false, peeking = false, gameId = 0;
let col: number | null = null, row: number | null = null, pending: number | null = null;
let reviewAt: number | null = null;
/** Replaying the game from memory: i is the next move to remember. */
let recall: { i: number; missed: boolean; ok: number; firstMiss: number; flash: number | null } | null = null;

/* engine */
let worker: Worker, seq = 0;
const calls = new Map<number, [(v: any) => void, (e: Error) => void]>();
const ask = (type: string, extra: object = {}) => new Promise<any>((ok, bad) => {
  calls.set(++seq, [ok, bad]); worker.postMessage({ id: seq, type, ...extra });
});
async function boot() {
  try {
    const [code, model] = await Promise.all([
      fetch('engine.js').then(r => { if (!r.ok) throw new Error('engine.js'); return r.text(); }),
      fetch('model.json').then(r => { if (!r.ok) throw new Error('model.json'); return r.json(); }),
    ]);
    worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    worker.onmessage = e => { const c = calls.get(e.data.id); calls.delete(e.data.id); e.data.error ? c?.[1](new Error(e.data.error)) : c?.[0](e.data.result); };
    worker.onerror = e => { calls.forEach(c => c[1](new Error(e.message))); calls.clear(); };
    await ask('init', { model: model.b64 });
    ready = true; say(''); 
    if (!over && st.turn !== cfg.human) await reply(); else render();
  } catch (e) {
    console.error(e);
    say('No se ha podido cargar el motor. Recarga la página para reintentarlo.', true); render();
  }
}

let message = 'Cargando el motor…', bad = false;
function say(m: string, isError = false) { voice.speak(m); message = m; bad = isError; $('msg').textContent = m; $('msg').classList.toggle('bad', isError); }
const persist = () => save('goc-game', { moves: st.moves, over, stats });

const list = (ps: number[]) => ps.map(name).join(', ');

function submit(p: number) {
  if (!ready || busy || over || st.turn !== cfg.human) return;
  const r = play(st, p);
  if (typeof r === 'string') {
    stats.errors++; persist();
    say(r === 'ocupado' ? `${name(p)} está ocupado` : r === 'ko' ? `${name(p)} repite una posición (ko)` : `${name(p)} sería suicidio`, true);
    render(); return;
  }
  st = r.state; col = row = pending = asked = null;
  say(r.captured.length ? `Capturas ${list(r.captured)}` : '');
  persist();
  if (st.passes >= 2) finish(); else reply();
}

async function reply() {
  busy = true; render();
  const game = gameId;
  try {
    const [m] = await Promise.all([ask('genmove', { moves: st.moves, level: cfg.level }), new Promise(f => setTimeout(f, 350))]);
    if (game !== gameId) return;
    let r = play(st, m);
    if (typeof r === 'string') r = play(st, PASS) as Exclude<typeof r, string>;
    st = r.state;
    lastSpoken = describe(st.moves[st.moves.length - 1]);
    if (r.captured.length) lastSpoken += `. Captura ${list(r.captured)}`;
    voice.speak(lastSpoken);
    if (r.captured.length) { message = `La IA captura ${list(r.captured)}`; bad = false; $('msg').textContent = message; $('msg').classList.remove('bad'); }
    persist();
    if (st.passes >= 2) await finish();
  } catch (e) {
    console.error(e); say('El motor ha fallado. Recarga la página: la partida está guardada.', true);
  }
  busy = false; render();
}

function end(text: string, won: boolean) {
  over = text; busy = false; reviewAt = st.moves.length;
  if (cfg.auto && st.moves.length > 10) {
    cfg.level = Math.max(0, Math.min(LEVELS.length - 1, cfg.level + (won ? 1 : -1)));
    over += `. Siguiente partida: nivel ${cfg.level + 1}`;
    save('goc-cfg', cfg);
  }
  say(''); voice.speak(over); persist(); render();
}

async function finish() {
  busy = true; say('Contando…'); render();
  const game = gameId, own: number[] = await ask('score', { moves: st.moves });
  if (game !== gameId) return;
  // Area count using the network's ownership, so dead stones need not be removed by hand.
  const diff = own.reduce((a, o) => a + (o > 0.3 ? 1 : o < -0.3 ? -1 : 0), 0) - KOMI;
  const winner = diff > 0 ? 1 : 2;
  const text = diff === 0 ? 'Empate' : `${winner === cfg.human ? 'Ganas' : 'Pierdes'} por ${Math.abs(diff)} (estimado)`;
  end(text, diff !== 0 && winner === cfg.human);
}

function newGame() {
  lastSpoken = ''; asked = null; recall = null; gameId++; st = initial(); over = null; reviewAt = null; busy = false; col = row = pending = null;
  stats = { peeks: 0, queries: 0, errors: 0 };
  say(ready ? '' : message); persist(); render();
  if (ready && cfg.human !== 1) reply();
}

function query(p: number) {
  stats.queries++; persist();
  const c = st.stones[p];
  if (!c) return say(`${name(p)}: vacío`);
  const g = group(st.stones, p);
  say(`${name(p)}: ${c === 1 ? 'negra' : 'blanca'}, grupo de ${g.stones.length} con ${g.libs.size} ${g.libs.size === 1 ? 'libertad' : 'libertades'}`);
}

/* recall */
const realMoves = (upTo = st.moves.length) => st.moves.slice(0, upTo).filter(m => m !== PASS).length;
/** Passes are not asked: there is no point on the board to remember. */
const skipPasses = () => { while (recall && st.moves[recall.i] === PASS) recall.i++; };
function startRecall() {
  if (!realMoves()) return;
  recall = { i: 0, missed: false, ok: 0, firstMiss: 0, flash: null };
  skipPasses(); say(''); render();
}
function missMove() {
  if (!recall || recall.missed) return;
  recall.missed = true; recall.firstMiss ||= realMoves(recall.i) + 1;
}
function advance() {
  if (!recall) return;
  if (!recall.missed) recall.ok++;
  recall.i++; recall.missed = false; recall.flash = null; skipPasses();
  if (recall.i < st.moves.length) return render();
  const { ok, firstMiss } = recall;
  recall = null; reviewAt = st.moves.length;
  say(`Partida completa. ${ok} de ${realMoves()} a la primera` + (firstMiss ? `. Primer fallo en la jugada ${firstMiss}` : ''));
  render();
}
function recallAnswer(p: number) {
  if (!recall) return;
  const target = st.moves[recall.i];
  if (p === target) { say(''); return advance(); }
  // Touching a stone that is already placed is a slip, not a memory mistake.
  if (st.boards[recall.i][p]) return say(`${name(p)} ya está ocupado`, true);
  missMove(); recall.flash = p;
  say(`No es ${name(p)}. Prueba otra vez`, true); render();
}

/* voice */
let asked: number | null = null, lastSpoken = '';
const voice = createVoice({
  canListen: () => ready && !busy && (!!over || st.turn === cfg.human),
  heard,
  useWords: () => cfg.words,
  problem(code) { $('heard').textContent = `Aviso del micrófono: ${code}`; },
  listening(open) { $('mic').textContent = open ? '● Escuchando' : ''; },
  changed(on, error) {
    $('voice').textContent = on ? 'Voz activada · Parar' : 'Jugar por voz';
    $('voice').setAttribute('aria-pressed', String(on));
    $('heard').textContent = $('mic').textContent = ''; asked = null;
    if (error) say(error, true);
  },
});
const describe = (p: number) => p === PASS ? 'La IA pasa' : `La IA juega ${name(p)}`;
function heard(text: string, cmd: Command | null) {
  $('heard').textContent = `He oído: «${text}»`;
  if (!cmd) return voice.speak('No te he entendido');
  if (cmd.type === 'new') { if (over) newGame(); return; }
  if (recall) { if (cmd.type === 'move') recallAnswer(cmd.p); return; }
  if (cmd.type === 'repeat') return voice.speak(lastSpoken || 'Aún no hay jugadas de la IA');
  if (over) return;
  if (cmd.type === 'query') { asked = null; return query(cmd.p); }
  if (cmd.type === 'no') { asked = null; return say('Cancelado'); }
  if (cmd.type === 'yes') { if (asked !== null) { const p = asked; asked = null; submit(p); } return; }
  const p = cmd.type === 'pass' ? PASS : cmd.p;
  // Saying the same move again also confirms it.
  if (asked === p) { asked = null; return submit(p); }
  // An illegal point is reported at once, without asking to confirm it.
  if (!cfg.confirm || typeof play(st, p) === 'string') { asked = null; return submit(p); }
  asked = p; say(p === PASS ? '¿Pasar?' : `¿${name(p)}?`);
}

/* rendering */
function boardSvg() {
  const review = reviewAt !== null, at = recall ? recall.i : review ? reviewAt! : st.moves.length;
  const stones = st.boards[at];
  const mode = review || peeking ? 'full' : cfg.view;
  const xy = (p: number) => [30 + (p % N) * 40, 30 + Math.floor(p / N) * 40];
  let h = '';
  for (let i = 0; i < N; i++) {
    const c = 30 + i * 40;
    h += `<path class="line" d="M30 ${c}H350M${c} 30V350"/>`;
    if (cfg.labels) h += `<text x="${c}" y="380">${LETTERS[i]}</text><text x="4" y="${c + 4}">${N - i}</text>`;
  }
  for (const p of [20, 24, 40, 56, 60]) h += `<circle class="star" cx="${xy(p)[0]}" cy="${xy(p)[1]}" r="4.3"/>`;
  const shown = new Set<number>();
  if (mode === 'full') for (let p = 0; p < A; p++) shown.add(p);
  if (mode === 'last') st.moves.slice(Math.max(0, at - cfg.lastN), at).forEach(p => p >= 0 && shown.add(p));
  const last = at ? st.moves[at - 1] : PASS;
  for (const p of shown) if (stones[p]) {
    const [x, y] = xy(p);
    h += `<circle class="${stones[p] === 1 ? 'b' : 'w'}" cx="${x}" cy="${y}" r="17"/>`;
    if (p === last) h += `<circle class="mark" cx="${x}" cy="${y}" r="6"/>`;
  }
  if (pending !== null) { const [x, y] = xy(pending); h += `<circle class="ghost" cx="${x}" cy="${y}" r="17"/>`; }
  if (recall && recall.flash !== null) {
    const [x, y] = xy(recall.flash);
    h += `<circle class="wrong" cx="${x}" cy="${y}" r="14"/><path class="miss" d="M${x - 11} ${y - 11}l22 22M${x + 11} ${y - 11}l-22 22"/>`;
  }
  return `<svg viewBox="0 0 380 390" role="img" aria-label="Tablero de 9 por 9">${h}</svg>`;
}

function render() {
  const review = reviewAt !== null;
  const hidden = !review && !peeking && cfg.view === 'none';
  $('board').hidden = hidden;
  if (!hidden) $('board').innerHTML = boardSvg();

  const n = review ? reviewAt! : st.moves.length;
  const last = n ? st.moves[n - 1] : null;
  const mine = n > 0 && ((n - 1) % 2) + 1 === cfg.human;
  $('who').textContent = over && !review ? '' : n === 0 ? (cfg.human === 1 ? 'Juegas con negras' : 'Juegas con blancas') : `${n}. ${mine ? 'Tú' : 'IA'}`;
  $('coord').textContent = last === null ? '—' : name(last);
  $('turn').textContent = over ?? (!ready ? '' : busy ? 'La IA está pensando…' : 'Tu turno');

  const can = ready && !busy && !over;
  $('pad').hidden = !!over || (cfg.input !== 'keys' && cfg.view !== 'none');
  document.querySelectorAll<HTMLButtonElement>('[data-col]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.col! === col)));
  document.querySelectorAll<HTMLButtonElement>('[data-row]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.row! === row)));
  const sel = col !== null && row !== null ? (N - row) * N + col : null;
  const isKeys = !$('pad').hidden;
  const chosen = isKeys ? sel : pending;
  $<HTMLButtonElement>('go').disabled = !can || chosen === null;
  $('go').textContent = chosen === null ? 'Jugar' : `Jugar ${name(chosen)}`;
  $<HTMLButtonElement>('query').disabled = !ready || !!over || chosen === null;
  $<HTMLButtonElement>('pass').disabled = !can;
  $<HTMLButtonElement>('resign').disabled = !can || !st.moves.length;
  $('play').hidden = !!over;
  $('after').hidden = !over;
  $('review').textContent = `Jugada ${n} de ${st.moves.length}`;
  $('stats').textContent = `Miradas ${stats.peeks} · Consultas ${stats.queries} · Errores ${stats.errors}`;
  $('levelName').textContent = `Nivel ${cfg.level + 1}`;

  $('endRecall').hidden = !!over;
  $<HTMLButtonElement>('endRecall').disabled = !ready || busy || realMoves() < 2;
  $('recallBox').hidden = !recall;
  $<HTMLButtonElement>('recall').disabled = !realMoves();
  if (recall) {
    const mover = recall.i % 2 ? 2 : 1;
    $('after').hidden = true;
    $('who').textContent = `Jugada ${realMoves(recall.i) + 1} de ${realMoves()} · ${mover === 1 ? 'Negras' : 'Blancas'} (${mover === cfg.human ? 'tú' : 'IA'})`;
    $('coord').textContent = '?';
    $('turn').textContent = '¿Dónde se jugó?';
    $('stats').textContent = `A la primera: ${recall.ok}`;
  }
}

/* controls */
function setup() {
  $('cols').innerHTML = [...LETTERS].map((l, i) => `<button data-col="${i}">${l}</button>`).join('');
  $('rows').innerHTML = Array.from({ length: N }, (_, i) => `<button data-row="${i + 1}">${i + 1}</button>`).join('');
  $('cols').onclick = e => { const v = (e.target as HTMLElement).dataset.col; if (v) { col = +v; render(); } };
  $('rows').onclick = e => { const v = (e.target as HTMLElement).dataset.row; if (v) { row = +v; render(); } };
  const chosen = () => !$('pad').hidden ? (col !== null && row !== null ? (N - row) * N + col : null) : pending;
  $('go').onclick = () => { const p = chosen(); if (p !== null) submit(p); };
  $('query').onclick = () => { const p = chosen(); if (p !== null) { query(p); col = row = pending = null; render(); } };
  $('voice').onclick = () => {
    if (voice.on) return voice.stop();
    say(''); voice.start();
    voice.speak('Voz activada');
  };
  $('pass').onclick = () => submit(PASS);
  let armed = 0;
  $('resign').onclick = () => {
    if (Date.now() - armed < 3000) { armed = 0; $('resign').textContent = 'Abandonar'; gameId++; end('Has abandonado', false); }
    else { armed = Date.now(); $('resign').textContent = '¿Seguro?'; setTimeout(() => $('resign').textContent = 'Abandonar', 3000); }
  };
  $('board').onclick = e => {
    if (!recall && (cfg.input !== 'tap' || over || cfg.view === 'none')) return;
    const svg = $('board').querySelector('svg')!.getBoundingClientRect(), k = 380 / svg.width;
    const x = Math.round(((e.clientX - svg.left) * k - 30) / 40), y = Math.round(((e.clientY - svg.top) * k - 30) / 40);
    if (x < 0 || x > 8 || y < 0 || y > 8) return;
    const p = y * N + x;
    if (recall) return recallAnswer(p);
    // Two taps on the same point play it, which avoids slips on a small screen.
    if (pending === p && st.turn === cfg.human && !busy) submit(p); else { pending = p; render(); }
  };
  const peek = $('peek');
  const stop = () => { if (peeking) { peeking = false; render(); } };
  const start = () => { if (!peeking) { peeking = true; stats.peeks++; persist(); render(); } };
  peek.onpointerdown = e => { peek.setPointerCapture(e.pointerId); start(); };
  peek.onpointerup = peek.onpointercancel = peek.onblur = stop;
  peek.onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') start(); };
  peek.onkeyup = stop;
  peek.oncontextmenu = e => e.preventDefault();
  $('prev').onclick = () => { reviewAt = Math.max(0, reviewAt! - 1); render(); };
  $('next').onclick = () => { reviewAt = Math.min(st.moves.length, reviewAt! + 1); render(); };
  $('again').onclick = newGame;
  $('recall').onclick = startRecall;
  // Stopping to recall is not a result, so it never changes the level.
  let armedEnd = 0;
  $('endRecall').onclick = () => {
    if (Date.now() - armedEnd < 3000) {
      armedEnd = 0; $('endRecall').textContent = 'Terminar y recordar';
      gameId++; over = 'Partida terminada'; reviewAt = st.moves.length; col = row = pending = asked = null;
      persist(); startRecall();
    } else { armedEnd = Date.now(); $('endRecall').textContent = 'Pulsa otra vez para terminar'; setTimeout(() => $('endRecall').textContent = 'Terminar y recordar', 3000); }
  };
  $('hint').onclick = () => {
    if (!recall) return;
    missMove(); const p = st.moves[recall.i];
    say(`Era ${name(p)}`); advance();
  };
  $('quitRecall').onclick = () => { recall = null; reviewAt = st.moves.length; say(''); render(); };
  $('openSet').onclick = () => { $('settings').hidden = !$('settings').hidden; };
  let armedNew = 0;
  $('restart').onclick = () => {
    if (!st.moves.length || over || Date.now() - armedNew < 3000) { armedNew = 0; $('restart').textContent = 'Nueva partida'; $('settings').hidden = true; newGame(); }
    else { armedNew = Date.now(); $('restart').textContent = 'Se perderá la actual. Pulsa otra vez'; }
  };
  const bind = (id: string, key: 'view' | 'lastN' | 'input' | 'level' | 'human', num = false) => {
    const el = $<HTMLSelectElement>(id); el.value = String(cfg[key]);
    el.onchange = () => { (cfg as any)[key] = num ? +el.value : el.value; pending = col = row = null; save('goc-cfg', cfg); $('lastRow').hidden = cfg.view !== 'last'; render(); };
  };
  $('level').innerHTML = LEVELS.map((_, i) => `<option value="${i}">${i + 1}${i === 0 ? ' (más fácil)' : i === LEVELS.length - 1 ? ' (más fuerte)' : ''}</option>`).join('');
  bind('view', 'view'); bind('lastN', 'lastN', true); bind('input', 'input'); bind('level', 'level', true);
  // A colour change applies from the next new game.
  const colour = $<HTMLSelectElement>('human'); colour.value = String(cfg.human);
  colour.onchange = () => { cfg.human = +colour.value; save('goc-cfg', cfg); if (!st.moves.length || over) newGame(); };
  for (const [id, key] of [['auto', 'auto'], ['labels', 'labels'], ['confirm', 'confirm'], ['words', 'words']] as const) {
    const el = $<HTMLInputElement>(id); el.checked = cfg[key];
    el.onchange = () => { cfg[key] = el.checked; save('goc-cfg', cfg); render(); };
  }
  $('lastRow').hidden = cfg.view !== 'last';
}

const saved = load('goc-game');
if (saved?.moves) { st = replay(saved.moves); over = saved.over; stats = saved.stats ?? stats; if (over) reviewAt = st.moves.length; }
const show = (drill: boolean) => {
  if (!drill) stopDrill(); else if (voice.on) voice.stop();
  $('game').hidden = drill; $('drill').hidden = !drill; $('openSet').hidden = drill; $('settings').hidden = true;
  $('tabGame').setAttribute('aria-pressed', String(!drill)); $('tabDrill').setAttribute('aria-pressed', String(drill));
};
$('tabGame').onclick = () => show(false); $('tabDrill').onclick = () => show(true);
setupDrills(); setup(); render(); $('msg').textContent = message; boot();
