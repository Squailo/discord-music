import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const out = path.join(here, 'dist');
fs.rmSync(out, { recursive: true, force: true });
// Native and runtime-resolved modules stay outside the bundle and are copied next to it.
await build({
  entryPoints: [path.join(here, 'src/main.ts')],
  outfile: path.join(out, 'bot.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24',
  external: ['opusscript', '@snazzah/davey', 'zlib-sync', 'bufferutil', 'utf-8-validate', 'ffmpeg-static'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;" },
  legalComments: 'linked', logLevel: 'info',
});
for (const m of ['opusscript', '@snazzah/davey', '@snazzah/davey-win32-x64-msvc']) {
  fs.cpSync(path.join(here, 'node_modules', m), path.join(out, 'node_modules', m), {
    recursive: true,
    filter: (src) => fs.statSync(src).isDirectory() || /\.(c?js|node|wasm)$|package\.json$|LICENSE/i.test(src),
  });
}
