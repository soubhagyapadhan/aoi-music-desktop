import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(root, '..', 'node_modules', '@ffmpeg', 'core', 'dist', 'esm');
const target = process.argv.includes('--dev')
  ? path.join(root, '..', 'web', 'ffmpeg')
  : path.join(root, '..', 'web', 'dist', 'ffmpeg');

await mkdir(target, { recursive: true });
for (const name of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  await cp(path.join(source, name), path.join(target, name));
}
