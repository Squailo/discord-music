/** Who may use playlists from Discord. The desktop app sets this; it is not limited by it. */
export type Rule = { who: 'everyone' | 'admins' | 'owner' | 'chosen'; ids: string[] };
export type Action = 'play' | 'edit' | 'remove';
export type Access = Record<Action, Rule>;

export const DEFAULT_ACCESS: Access = {
  play: { who: 'everyone', ids: [] },
  edit: { who: 'everyone', ids: [] },
  remove: { who: 'owner', ids: [] },
};

export function parseAccess(v: unknown): Access {
  const out = structuredClone(DEFAULT_ACCESS);
  for (const k of Object.keys(out) as Action[]) {
    const r = (v as Partial<Access> | null)?.[k];
    if (!r || !['everyone', 'admins', 'owner', 'chosen'].includes(r.who)) continue;
    out[k] = { who: r.who, ids: Array.isArray(r.ids) ? r.ids.filter((x) => /^\d{15,22}$/.test(x)).slice(0, 500) : [] };
  }
  return out;
}

export interface Person { id: string; roles: string[]; admin: boolean }

/** Administrators always pass. "owner" also lets whoever created the playlist through. */
export function allowed(rule: Rule, p: Person, createdBy?: string | null): boolean {
  if (p.admin || rule.who === 'everyone') return true;
  if (rule.who === 'owner') return !!createdBy && createdBy === p.id;
  if (rule.who === 'chosen') return rule.ids.includes(p.id) || p.roles.some((r) => rule.ids.includes(r));
  return false;
}
