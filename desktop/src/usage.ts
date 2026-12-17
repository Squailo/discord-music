import { cmd, rpc, type ServerStats } from './api';

export interface Sample { at: number; cpu: number; bot: number; tools: number; window: number; down: number; up: number }
interface Part { cpu: number; memory: number }
const samples: Sample[] = [];
export const history = () => samples.slice();

/** Measures every few seconds, only while the window exists and is visible. */
export function startSampling(): () => void {
  const take = async () => {
    if (document.hidden) return;
    try {
      const [u, s] = await Promise.all([cmd<{ bot: Part; tools: Part; window: Part }>('usage'), rpc<ServerStats>('stats')]);
      samples.push({ at: Date.now(), cpu: u.bot.cpu + u.tools.cpu + u.window.cpu, bot: u.bot.memory, tools: u.tools.memory, window: u.window.memory, down: s.speed.down, up: s.speed.up });
      if (samples.length > 220) samples.shift();
    } catch { /* the bot is restarting */ }
  };
  void take();
  const i = setInterval(() => void take(), 3000);
  return () => clearInterval(i);
}
