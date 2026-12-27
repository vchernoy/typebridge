import { expect, it } from 'vitest';
import { eagerChunkAssets } from './offline-chunks';

it('precaches a renderer-shared runtime required by a non-entry account module', () => {
  const graph = [
    { fileName: 'main', imports: [] },
    { fileName: 'account-settings', imports: ['account'] },
    { fileName: 'account', imports: ['runtime'] },
    { fileName: 'renderer', imports: ['runtime', 'parser'] },
    { fileName: 'runtime', imports: [] },
    { fileName: 'parser', imports: [] },
    { fileName: 'clerk', imports: ['runtime'] },
  ];
  const deferred = new Set(['renderer', 'runtime', 'parser', 'clerk']);
  const eager = eagerChunkAssets(graph, deferred, ['main']);
  expect([...eager].sort()).toEqual(['account', 'account-settings', 'main', 'runtime']);
  expect([...deferred].filter(file => !eager.has(file))).toEqual(['renderer', 'parser', 'clerk']);
});

it('promotes static assets and dependencies of an explicit eager root even inside the deferred graph', () => {
  const eager = eagerChunkAssets([
    { fileName: 'entry', imports: ['shared'] },
    { fileName: 'shared', imports: [], assets: ['shared.css', 'shared.wasm'] },
    { fileName: 'renderer', imports: ['renderer-only'], assets: ['renderer.css'] },
    { fileName: 'renderer-only', imports: [] },
  ], new Set(['entry', 'shared', 'renderer', 'renderer-only', 'shared.wasm']), ['entry', 'icon.png']);
  expect([...eager].sort()).toEqual(['entry', 'icon.png', 'shared', 'shared.css', 'shared.wasm']);
});

it('handles static import cycles without promoting unrelated deferred modules', () => {
  const eager = eagerChunkAssets([
    { fileName: 'account', imports: ['shared'] },
    { fileName: 'shared', imports: ['account'] },
    { fileName: 'renderer', imports: ['renderer'] },
  ], new Set(['shared', 'renderer']), []);
  expect([...eager].sort()).toEqual(['account', 'shared']);
});
