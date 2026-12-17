import fs from 'node:fs';

/** Write to a temp file, flush, then rename: a crash can never leave a half-written file. */
export function writeAtomic(file: string, data: string) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
