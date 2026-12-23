import { N, PASS, LETTERS } from './rules';

export const WORDS = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Eco', 'Foxtrot', 'Golf', 'Hotel', 'Julieta'];
const ALIASES = [
  'alfa|alpha|ana|a|ah', 'bravo|be|ve|b|barcelona', 'charlie|charly|chárli|carlos|ce|c', 'delta|de|d|david', 'eco|echo|e|españa|es|eh|he',
  'foxtrot|fox|efe|f|francia', 'golf|gol|ge|g|granada', 'hotel|hache|h', 'julieta|juliet|juliett|julia|jota|j|juan',
];
const NUMBERS = ['uno|1|una', 'dos|2', 'tres|3', 'cuatro|4', 'cinco|5', 'seis|6', 'siete|7', 'ocho|8', 'nueve|9'];
const index = (list: string[], w: string) => list.findIndex(a => a.split('|').includes(w));

export type Command = { type: 'move' | 'query'; p: number } | { type: 'pass' | 'yes' | 'no' | 'repeat' | 'new' };

export function parse(text: string): Command | null {
  const t = text.toLowerCase().replace(/[.,;:¿?¡!]/g, ' ').replace(/-/g, ' ').trim();
  const words = t.replace(/(\p{L})(\d)/gu, '$1 $2').split(/\s+/);
  // The last letter followed by a number wins: "qué hay en delta cuatro".
  for (let i = words.length - 2; i >= 0; i--) {
    const l = index(ALIASES, words[i]), n = index(NUMBERS, words[i + 1]);
    if (l >= 0 && n >= 0) {
      const p = (N - 1 - n) * N + l;
      return { type: /qu[eé] hay|consulta/.test(t) ? 'query' : 'move', p };
    }
  }
  if (/^(paso|pasar|pasa)$/.test(t)) return { type: 'pass' };
  if (/^((s[ií]|vale|confirmo|confirmar|confirmado|correcto|correcta|ok|okey|juega|claro|adelante|afirmativo)( |$))+$/.test(t)) return { type: 'yes' };
  if (/^(no|cancela|cancelar)$/.test(t)) return { type: 'no' };
  if (/^(repite|repetir|repíteme)$/.test(t)) return { type: 'repeat' };
  if (/^nueva partida$/.test(t)) return { type: 'new' };
  return null;
}

/** Spanish letter names, spelled out so the synthesiser does not guess. */
const PLAIN = ['a', 'be', 'ce', 'de', 'e', 'efe', 'ge', 'hache', 'jota'];
export const spoken = (text: string, words = false) =>
  text.replace(/\b([A-HJ])([1-9])\b/g, (_, l, n) => `${(words ? WORDS : PLAIN)[LETTERS.indexOf(l)]} ${n}`);

interface Hooks { useWords: () => boolean; listening: (open: boolean) => void; problem: (code: string) => void; canListen: () => boolean; heard: (text: string, cmd: Command | null) => void; changed: (on: boolean, error?: string) => void; }

export function createVoice(hooks: Hooks) {
  const w = window as any, Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
  let on = false, rec: any = null, since = 0, timer = 0, speaking = 0, quietAt = 0, silent = 0, lock: any = null;

  const busy = () => speaking > 0 || Date.now() < quietAt;
  const drop = () => { const r = rec; rec = null; if (r) { hooks.listening(false); try { r.abort(); } catch {} } };
  function speak(text: string) {
    if (!on || !text || !w.speechSynthesis) return;
    drop(); // never let the microphone hear the app itself
    const u = new SpeechSynthesisUtterance(spoken(text, hooks.useWords()));
    u.lang = 'es-ES'; speaking++;
    let done = false;
    const finish = () => { if (!done) { done = true; speaking = Math.max(0, speaking - 1); quietAt = Date.now() + 80; setTimeout(listen, 100); } };
    u.onend = u.onerror = finish;
    setTimeout(finish, 2000 + u.text.length * 120); // some browsers drop the end event
    w.speechSynthesis.speak(u);
  }
  function listen() {
    if (rec && Date.now() - since > 15000) drop();
    if (!on || rec || busy() || document.hidden || !hooks.canListen()) return;
    const r = new Recognition();
    r.lang = 'es-ES'; r.maxAlternatives = 5; r.interimResults = false; r.continuous = false;
    r.onresult = (e: any) => {
      if (busy() || rec !== r) return;
      const alts = Array.from(e.results[e.results.length - 1] as ArrayLike<any>, a => a.transcript as string);
      const best = alts.find(a => parse(a)) ?? alts[0];
      silent = 0; hooks.heard(best, parse(best));
    };
    r.onerror = (e: any) => {
      if (rec !== r) return;
      if (e.error !== 'no-speech' && e.error !== 'aborted') hooks.problem(e.error);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') stop('Sin permiso de micrófono. Abre la app en Chrome, no dentro de la app de Claude, y acepta el permiso.');
      else if (e.error === 'audio-capture') stop('No se encuentra el micrófono.');
      else if (e.error === 'network') stop('El reconocimiento de voz necesita conexión.');
      else if (e.error === 'language-not-supported') stop('Este navegador no reconoce voz en español.');
    };
    r.onaudiostart = () => hooks.listening(true);
    r.onend = () => { if (rec === r) { hooks.listening(false); rec = null; setTimeout(listen, 50); } };
    try { r.start(); rec = r; since = Date.now(); } catch (e: any) { rec = null; hooks.problem(e?.name ?? 'start'); }
  }
  function stop(error?: string) {
    on = false; clearInterval(timer); drop(); speaking = 0;
    w.speechSynthesis?.cancel(); lock?.release().catch(() => {}); lock = null;
    hooks.changed(false, error);
  }
  async function wake() { try { lock = await (navigator as any).wakeLock?.request('screen'); } catch {} }
  document.addEventListener('visibilitychange', () => { if (!on) return; if (document.hidden) drop(); else wake(); });

  return {
    get on() { return on; },
    speak, stop,
    /** Must be called from a click, so the browser can ask for the microphone. */
    start() {
      if (!Recognition) return hooks.changed(false, 'Este navegador no permite reconocer la voz. Prueba con Chrome.');
      on = true; silent = 0; hooks.changed(true); listen(); wake();
      timer = window.setInterval(listen, 300);
    },
  };
}
