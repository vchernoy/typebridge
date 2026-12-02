/**
 * dist/migration/source.js (#426): the script the old address (vchernoy/typebridge-redirect)
 * loads with a plain <script src>, so it must be one classic script at a fixed path, not a
 * hashed module. Built after `vite build` so the service worker does not precache it: only the
 * old address uses it.
 */
import { build } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import process from 'node:process';

const result = await build({
  configFile: false, publicDir: false, logLevel: 'warn',
  build: {
    write: false, sourcemap: false, minify: true,
    lib: { entry: 'src/migration/source.ts', name: 'TypeBridgeMigration', formats: ['iife'] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const output = (Array.isArray(result) ? result.flatMap(item => item.output) : result.output).filter(item => item.type === 'chunk');
if (output.length !== 1 || output[0].imports.length || /\bimport\s*\(/.test(output[0].code)) throw new Error('Migration source must be one self-contained script');
await mkdir('dist/migration', { recursive: true });
await writeFile('dist/migration/source.js', output[0].code);
process.stdout.write(`dist/migration/source.js ${(output[0].code.length / 1024).toFixed(1)} kB\n`);
