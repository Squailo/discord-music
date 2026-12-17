import { ES } from './es.ts';

export type Lang = 'en' | 'es';
let lang: Lang = 'en';
export const setLang = (l: unknown) => { lang = l === 'es' ? 'es' : 'en'; };
export const getLang = () => lang;

/** English text is the key; {0}, {1}… are filled in after translating. */
export function tr(text: string, ...args: (string | number)[]): string {
  return ((lang === 'es' && ES[text]) || text).replace(/\{(\d)\}/g, (_, i) => String(args[Number(i)] ?? ''));
}
/** Counted nouns: plural(3, 'track') is "3 tracks" or "3 canciones". */
const NOUNS: Record<string, [string, string]> = {
  track: ['canción', 'canciones'], playlist: ['playlist', 'playlists'], server: ['servidor', 'servidores'],
  duplicate: ['repetida', 'repetidas'], 'unavailable track': ['canción no disponible', 'canciones no disponibles'], play: ['vez', 'veces'],
};
export function plural(n: number, w = 'track'): string {
  if (lang === 'es' && NOUNS[w]) return `${n} ${NOUNS[w][n === 1 ? 0 : 1]}`;
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}
