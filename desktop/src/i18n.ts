import { ES } from './es';

export type Lang = 'en' | 'es';
let lang: Lang = navigator.language.startsWith('es') ? 'es' : 'en';
export const getLang = () => lang;
export const setLang = (l: Lang) => { lang = l; document.documentElement.lang = l; };

/** English text is the key; {0}, {1}… are filled in after translating. */
export const t = (text: string, ...args: (string | number)[]) =>
  ((lang === 'es' && ES[text]) || text).replace(/\{(\d)\}/g, (_, i) => String(args[Number(i)] ?? ''));

const NOUNS: Record<string, [string, string]> = {
  track: ['canción', 'canciones'], server: ['servidor', 'servidores'], duplicate: ['repetida', 'repetidas'],
  'unavailable track': ['no disponible', 'no disponibles'], play: ['vez', 'veces'], song: ['canción', 'canciones'],
};
export const plural = (n: number, w = 'track') => (lang === 'es' && NOUNS[w] ? `${n} ${NOUNS[w][n === 1 ? 0 : 1]}` : `${n} ${w}${n === 1 ? '' : 's'}`);
