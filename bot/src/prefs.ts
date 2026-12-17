import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ACCESS, parseAccess, type Access } from './access.ts';
import { writeAtomic } from './files.ts';
import type { Lang } from './i18n.ts';

export interface Prefs { language: Lang; access: Access; cache: { enabled: boolean; limitMb: number } }

const systemLang = (): Lang => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith('es') ? 'es' : 'en');

export class PrefStore {
  private readonly file: string;
  value: Prefs;
  constructor(dir: string) {
    this.file = path.join(dir, 'preferences.json');
    let j: any = {};
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    this.value = PrefStore.clean(j, { language: systemLang(), access: DEFAULT_ACCESS, cache: { enabled: false, limitMb: 5120 } });
  }
  private static clean(j: any, base: Prefs): Prefs {
    return {
      language: j?.language === 'es' || j?.language === 'en' ? j.language : base.language,
      access: j?.access ? parseAccess(j.access) : base.access,
      cache: { enabled: typeof j?.cache?.enabled === 'boolean' ? j.cache.enabled : base.cache.enabled, limitMb: Number.isFinite(j?.cache?.limitMb) ? Math.min(1_000_000, Math.max(100, Math.round(j.cache.limitMb))) : base.cache.limitMb },
    };
  }
  set(change: unknown): Prefs {
    const next = PrefStore.clean(change, this.value);
    writeAtomic(this.file, JSON.stringify(next, null, 1));
    return (this.value = next);
  }
}
