// Writes .gz copies of the built assets; the server sends them to gzip-capable clients.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = new URL('../dist/', import.meta.url).pathname;
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
let saved = 0;
for (const file of walk(root)) {
  if (!/\.(js|css|html|wasm|svg|json)$/.test(file) || statSync(file).size < 1024) continue;
  const src = readFileSync(file);
  const gz = gzipSync(src, { level: 9 });
  if (gz.length < src.length * 0.9) {
    writeFileSync(`${file}.gz`, gz);
    saved += src.length - gz.length;
  }
}
console.log(`gzip: saved ${(saved / 1e6).toFixed(1)} MB`);
