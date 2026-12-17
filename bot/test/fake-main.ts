// Development entry: the real backend connected to a simulated Discord, for trying the desktop app without a token.
import fs from 'node:fs';
import { serve } from '../src/ipc.ts';
import { FakeDiscord, IDS } from './fake-discord.ts';

const d = await new FakeDiscord().listen();
setInterval(() => { // lets a test type in "Discord": each line of the file is a chat message
  const f = process.env.DM_FAKE_CHAT;
  if (!f || !fs.existsSync(f)) return;
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(f);
  d.setVoice(IDS.user, IDS.voice);
  for (const l of lines) d.say(l);
}, 300);
await serve({ client: d.options, connectVoice: async () => null });
