type Level = 'info' | 'warn' | 'error';
let sink: (level: Level, message: string) => void = (l, m) => process.stderr.write(`[${l}] ${m}\n`);
const secrets = new Set<string>();

export const setLogSink = (fn: typeof sink) => { sink = fn; };
export const addSecret = (s?: string | null) => { if (s && s.length >= 6) secrets.add(s); };
export function redact(text: string): string {
  for (const s of secrets) text = text.replaceAll(s, '[redacted]');
  // Anything that looks like a Discord token, even one we were never told about.
  return text.replace(/[\w-]{23,28}\.[\w-]{6,7}\.[\w-]{27,}/g, '[redacted]');
}
const emit = (level: Level) => (message: string) => sink(level, redact(message).slice(0, 2000));
export const log = { info: emit('info'), warn: emit('warn'), error: emit('error') };
